#!/usr/bin/env python3
"""把 Google 自建地圖匯出的 KML 做成 App 用的行程包（ZIP）。

  python3 tools/build_pack.py --title 名稱 --year 2000 --kml a.kml b.kml \
      --maps 地圖一的mid 地圖二的mid --stations 站名對照.json \
      --previous 上次的/trip.json --cache 照片暫存資料夾 --out 行程包.zip --trip-out trip.json

--maps 讓 App 能自己檢查地圖更新；--stations 是 {地圖上的站名: Yahoo 認得的日文站名}。
地點編號的算法要和 js/mymap.js 一致。

這個儲存庫是公開的：KML、行程包、trip.json 都不要放進來。

圖標規則（來自地圖擁有者）：黑色＝交通節點（圖示分電車、巴士、纜車），黃色＝用餐，
灰色＝備案，其餘都是正式地點，順序就是實際順序。名稱裡括弧內的時間是固定時間。
"""
import argparse, hashlib, html, io, json, math, os, re, sys, time, unicodedata, urllib.request, zipfile
import xml.etree.ElementTree as ET

import numpy as np
from PIL import Image

NS = {'k': 'http://www.opengis.net/kml/2.2'}
TRANSIT = {'1718': 'train', '1532': 'bus', '1586': 'cable'}
TIME = re.compile(r'\s*[(（]\s*(\d{1,2})[:：](\d{2})\s*([^)）]{0,4})[)）]\s*$')


def kind_of(style):
    m = re.match(r'#icon-(\d+)-([0-9A-F]{6})', style or '')
    if not m:
        raise SystemExit(f'看不懂的圖標：{style}')
    code, color = m.groups()
    if color == '000000':
        if code not in TRANSIT:
            print(f'注意：沒看過的黑色圖標 {code}，先當成一般「交通」')
        return TRANSIT.get(code, 'ride'), False
    kind = {'F9A825': 'food', 'A52714': 'hotel', 'FF5252': 'bar'}.get(color, 'place')
    return kind, color == 'BDBDBD'


def parse(paths, year):
    days = []
    for path in paths:
        for folder in ET.parse(path).getroot().find('k:Document', NS).findall('k:Folder', NS):
            label = folder.findtext('k:name', '', NS).strip()
            m = re.fullmatch(r'(\d{1,2})/(\d{1,2})', label)
            if not m:
                raise SystemExit(f'圖層名稱不是日期：{label}')
            items = []
            for pm in folder.findall('k:Placemark', NS):
                raw = ' '.join(pm.findtext('k:name', '', NS).split())
                t = TIME.search(raw)
                kind, backup = kind_of(pm.findtext('k:styleUrl', '', NS))
                lng, lat = pm.findtext('.//k:Point/k:coordinates', '', NS).strip().split(',')[:2]
                desc = pm.findtext('k:description', '', NS) or ''
                item = {'name': raw[:t.start()] if t else raw, 'kind': kind, 'lat': float(lat), 'lng': float(lng)}
                if t:
                    item['time'] = f'{int(t[1]):02d}:{t[2]}'
                    if t[3].strip():
                        item['timeNote'] = t[3].strip()
                if backup:
                    item['backup'] = True
                item['_images'] = [html.unescape(u) for u in re.findall(r'<img[^>]+src="([^"]+)"', desc)]
                items.append(item)
            days.append({'date': f'{year}-{int(m[1]):02d}-{int(m[2]):02d}', 'items': items})
    days.sort(key=lambda d: d['date'])
    if len({d['date'] for d in days}) != len(days):
        raise SystemExit('同一天出現在兩個圖層')
    return days


def metres(a, b):
    k = math.cos(math.radians(a['lat']))
    return math.hypot((a['lng'] - b['lng']) * k, a['lat'] - b['lat']) * 111_320


def norm(name):
    return re.sub(r'\s+', '', unicodedata.normalize('NFKC', name))


def assign_ids(days, previous):
    """沿用上一版的地點編號，App 裡的照片才會留在原本的地點。"""
    old = [(d['date'], i, it) for d in (previous or {'days': []})['days'] for i, it in enumerate(d['items'])]
    new = [(d['date'], i, it) for d in days for i, it in enumerate(d['items'])]
    free = list(old)
    order = {id(o): i for i, o in enumerate(old)}
    transit = {*TRANSIT.values(), 'ride'}
    rules = [
        lambda o, n, m: o[0] == n[0] and norm(o[2]['name']) == norm(n[2]['name']) and m < 15,
        lambda o, n, m: norm(o[2]['name']) == norm(n[2]['name']) and m < 15,
        lambda o, n, m: o[0] == n[0] and norm(o[2]['name']) == norm(n[2]['name']) and m < 2000,
        lambda o, n, m: o[0] == n[0] and m < 5,
    ]
    for rule in rules:
        for n in new:
            if 'id' in n[2]:
                continue
            hits = []
            for o in free:
                same_class = (o[2]['kind'] in transit) == (n[2]['kind'] in transit)
                m = metres(o[2], n[2])
                if same_class and rule(o, n, m):
                    hits.append((o[0] != n[0], math.floor(m + 0.5), abs(o[1] - n[1]), order[id(o)], o))
            if hits:
                best = min(hits)[-1]
                n[2]['id'] = best[2]['id']
                free.remove(best)
    used = {o[2]['id'] for o in old} | {n[2].get('id') for n in new}
    for date, _, it in new:
        if 'id' in it:
            continue
        seed, k = f"{date}|{norm(it['name'])}|{it['lat']:.5f},{it['lng']:.5f}|{it['kind']}", 0
        while (pid := 'p' + hashlib.sha256(f'{seed}|{k}'.encode()).hexdigest()[:10]) in used:
            k += 1
        used.add(pid)
        it['id'] = pid
    return [o[2]['name'] for o in free]


def find_bars(img):
    """和 js/image.js 的 findBars 同一套規則。"""
    dark = (np.asarray(img) <= 16).all(axis=2)
    h, w = dark.shape
    cols, rows = (~dark).mean(axis=0) <= 0.01, (~dark).mean(axis=1) <= 0.01

    def run(flags, limit):
        n = 0
        while n < limit and flags[n]:
            n += 1
        return n

    def pair(a, b, size):
        if abs(a - b) > size * 0.02:
            a = b = min(a, b)
        return [n + 2 if n >= size * 0.01 else 0 for n in (a, b)]

    left, right = pair(run(cols, int(w * .35)), run(cols[::-1], int(w * .35)), w)
    top, bottom = pair(run(rows, int(h * .35)), run(rows[::-1], int(h * .35)), h)
    return left, top, w - right, h - bottom


def jpeg(img, quality):
    out = io.BytesIO()
    img.save(out, 'JPEG', quality=quality, optimize=True, progressive=False)
    return out.getvalue()


def fetch(url, cache, attempt=0):
    path = os.path.join(cache, hashlib.sha256(url.encode()).hexdigest()[:24])
    if not os.path.exists(path):
        with urllib.request.urlopen(url, timeout=60) as r:
            data = r.read()
        with open(path, 'wb') as f:
            f.write(data)
    with open(path, 'rb') as f:
        return f.read()


def safe(name):
    return re.sub(r'[\\/:*?"<>|\x00-\x1f]+', '_', name).strip()[:60]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--title', required=True)
    ap.add_argument('--year', type=int, required=True)
    ap.add_argument('--kml', nargs='+', required=True)
    ap.add_argument('--maps', nargs='+', required=True)
    ap.add_argument('--stations', required=True)
    ap.add_argument('--previous')
    ap.add_argument('--cache', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--trip-out', required=True)
    a = ap.parse_args()

    os.makedirs(a.cache, exist_ok=True)
    previous = json.load(open(a.previous, encoding='utf-8')) if a.previous else None
    days = parse(a.kml, a.year)
    dropped = assign_ids(days, previous)
    now = int(time.time() * 1000)

    photos, files = [], {}
    for day in days:
        for pos, it in enumerate(day['items'], 1):
            for order, url in enumerate(it.pop('_images')):
                raw = fetch(url, a.cache)
                src = hashlib.sha256(raw).hexdigest()
                img = Image.open(io.BytesIO(raw)).convert('RGB')
                img = img.crop(find_bars(img))
                img.thumbnail((2048, 2048), Image.LANCZOS)
                small = img.copy()
                small.thumbnail((480, 4096), Image.LANCZOS)
                pid = 'm-' + hashlib.sha256(f"{it['id']}|{src}".encode()).hexdigest()[:16]
                row = {'id': pid, 'placeId': it['id'], 'order': order, 'w': img.width, 'h': img.height, 'src': src,
                       'note': '', 'shot': False, 'addedAt': now, 'updatedAt': 0,
                       'file': f"照片/{day['date'][5:]}/{pos:02d} {safe(it['name'])}/{order + 1}.jpg", 'thumb': f'thumbs/{pid}.jpg'}
                files[row['file']], files[row['thumb']] = jpeg(img, 85), jpeg(small, 75)
                photos.append(row)

    trip = {'format': 'trip-pack', 'schema': 1, 'title': a.title, 'generatedAt': now, 'days': days,
            'sources': {'year': a.year, 'maps': a.maps},
            'stations': {norm(k): v for k, v in json.load(open(a.stations, encoding='utf-8')).items()}}
    missing = sorted({i['name'] for d in days for i in d['items'] if i['kind'] == 'train' and norm(i['name']) not in trip['stations']})
    if missing:
        print('還沒有 Yahoo 站名：', '、'.join(missing))
    with open(a.trip_out, 'w', encoding='utf-8') as f:
        json.dump(trip, f, ensure_ascii=False, indent=1)
    with zipfile.ZipFile(a.out, 'w', zipfile.ZIP_STORED) as z:
        z.writestr('trip.json', json.dumps(trip, ensure_ascii=False))
        z.writestr('photos.json', json.dumps({'kind': 'trip', 'photos': photos}, ensure_ascii=False))
        for name, data in files.items():
            z.writestr(name, data)

    print(f"{len(days)} 天，{sum(len(d['items']) for d in days)} 個地點，{len(photos)} 張照片，{os.path.getsize(a.out) / 1e6:.1f} MB")
    if previous:
        before = {i['id'] for d in previous['days'] for i in d['items']}
        added = [i['name'] for d in days for i in d['items'] if i['id'] not in before]
        print('新增：', '、'.join(added) or '無')
        print('移除：', '、'.join(dropped) or '無')


if __name__ == '__main__':
    main()
