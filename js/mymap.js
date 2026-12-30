// 讀取 Google 自建地圖，和目前的行程比對。
// 地點編號要和 tools/build_pack.py 的算法一致，照片和註釋才會留在原本的地點。

import { TRANSIT, shortDate } from './trip.js';

const BLACK = { 1718: 'train', 1532: 'bus', 1586: 'cable' };
const COLOR = { F9A825: 'food', A52714: 'hotel', FF5252: 'bar' };
const TIME = /\s*[(（]\s*(\d{1,2})[:：](\d{2})\s*([^)）]{0,4})[)）]\s*$/;

export const norm = (name) => name.normalize('NFKC').replace(/\s+/g, '');
export const mapUrl = (mid) => `https://www.google.com/maps/d/kml?mid=${encodeURIComponent(mid)}&forcekml=1`;

async function fetchKml(mid) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 25000);
  try {
    const res = await fetch(mapUrl(mid), { cache: 'no-store', credentials: 'omit', signal: ctl.signal });
    if (!res.ok) throw new Error(String(res.status));
    return await res.text();
  } catch (err) {
    console.error(err);
    throw new Error('讀不到地圖。請確認有網路，而且地圖仍然是知道連結就能檢視');
  } finally { clearTimeout(timer); }
}

export function readKml(text) {
  const doc = new DOMParser().parseFromString(text, 'text/xml');
  if (doc.querySelector('parsererror') || !doc.getElementsByTagName('Document').length) throw new Error('地圖的內容讀不懂，沒有做任何更動');
  const child = (el, tag) => [...el.children].find((c) => c.localName === tag)?.textContent ?? '';
  return [...doc.getElementsByTagName('Folder')].map((f) => ({
    name: child(f, 'name').trim(),
    marks: [...f.children].filter((c) => c.localName === 'Placemark').map((p) => ({
      name: child(p, 'name'),
      style: child(p, 'styleUrl'),
      at: p.getElementsByTagName('Point')[0]?.getElementsByTagName('coordinates')[0]?.textContent ?? '',
    })),
  }));
}

/** 圖標規則見 tools/build_pack.py。沒看過的黑色圖標一律當成「交通」。 */
export function kindOf(style) {
  const [, code, color] = /icon-(\d+)-([0-9A-F]{6})/.exec(style) || [];
  if (!code) return { kind: 'place' };
  if (color === '000000') return { kind: BLACK[code] || 'ride' };
  return { kind: COLOR[color] || 'place', backup: color === 'BDBDBD' };
}

export function buildDays(folders, year) {
  const days = [];
  const skipped = [];
  const two = (n) => String(n).padStart(2, '0');
  for (const f of folders) {
    const m = /^(\d{1,2})\/(\d{1,2})$/.exec(f.name);
    if (!m) { skipped.push(f.name); continue; }
    const items = f.marks.filter((p) => p.at.trim()).map((p) => {
      const raw = p.name.trim().split(/\s+/).join(' ');
      const t = TIME.exec(raw);
      const [lng, lat] = p.at.trim().split(',').map(Number);
      const { kind, backup } = kindOf(p.style);
      const item = { name: t ? raw.slice(0, t.index) : raw, kind, lat, lng };
      if (t) {
        item.time = `${two(Number(t[1]))}:${t[2]}`;
        if (t[3].trim()) item.timeNote = t[3].trim();
      }
      if (backup) item.backup = true;
      return item;
    });
    days.push({ date: `${year}-${two(Number(m[1]))}-${two(Number(m[2]))}`, items });
  }
  days.sort((a, b) => (a.date < b.date ? -1 : 1));
  const twice = days.find((d, i) => days[i - 1]?.date === d.date);
  if (twice) throw new Error(`${shortDate(twice.date)} 同時出現在兩個圖層，請先在地圖上合併`);
  if (!days.length) throw new Error('地圖裡沒有以日期命名的圖層，沒有做任何更動');
  return { days, skipped };
}

export function metres(a, b) {
  const k = Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot((a.lng - b.lng) * k, a.lat - b.lat) * 111320;
}

const rowsOf = (days) => days.flatMap((d) => d.items.map((item, index) => ({ date: d.date, index, item })));

/** 由嚴到鬆比對新舊地點，回傳 Map(新 → 舊)。 */
export function matchPlaces(oldRows, newRows) {
  const free = new Set(oldRows);
  const found = new Map();
  const same = (o, n) => norm(o.item.name) === norm(n.item.name);
  const rules = [
    (o, n, m) => o.date === n.date && same(o, n) && m < 15,
    (o, n, m) => same(o, n) && m < 15,
    (o, n, m) => o.date === n.date && same(o, n) && m < 2000,
    (o, n, m) => o.date === n.date && m < 5,
  ];
  const order = new Map(oldRows.map((o, i) => [o, i]));
  for (const rule of rules) {
    for (const n of newRows) {
      if (found.has(n)) continue;
      let best = null;
      for (const o of free) {
        if (TRANSIT.has(o.item.kind) !== TRANSIT.has(n.item.kind)) continue;
        const m = metres(o.item, n.item);
        if (!rule(o, n, m)) continue;
        const key = [Number(o.date !== n.date), Math.floor(m + 0.5), Math.abs(o.index - n.index), order.get(o)];
        const d = best ? key.map((k, i) => k - best.key[i]).find((x) => x) : -1;
        if (d < 0) best = { key, o };
      }
      if (best) { found.set(n, best.o); free.delete(best.o); }
    }
  }
  return found;
}

async function hashId(seed) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed)));
  return `p${[...d.slice(0, 5)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export async function assignIds(days, oldDays) {
  const oldRows = rowsOf(oldDays);
  const rows = rowsOf(days);
  const found = matchPlaces(oldRows, rows);
  const used = new Set(oldRows.map((o) => o.item.id));
  for (const [n, o] of found) n.item.id = o.item.id;
  for (const { date, item } of rows) {
    if (item.id) continue;
    const seed = `${date}|${norm(item.name)}|${item.lat.toFixed(5)},${item.lng.toFixed(5)}|${item.kind}`;
    let id;
    let k = 0;
    do { id = await hashId(`${seed}|${k++}`); } while (used.has(id));
    used.add(id);
    item.id = id;
  }
  return days;
}

/**
 * 兩台裝置（或行程包）各自從地圖更新過時，同一個新地點可能拿到不同編號。
 * 回傳 Map(對方的編號 → 這台的編號)，只含需要改的。
 */
export function alignIds(theirDays, myDays) {
  const mine = rowsOf(myDays);
  const theirs = rowsOf(theirDays);
  const myIds = new Set(mine.map((r) => r.item.id));
  const theirIds = new Set(theirs.map((r) => r.item.id));
  const found = matchPlaces(mine.filter((r) => !theirIds.has(r.item.id)), theirs.filter((r) => !myIds.has(r.item.id)));
  return new Map([...found].map(([n, o]) => [n.item.id, o.item.id]));
}

/** 相對順序有變的項目：不在最長遞增子序列裡的那些。 */
function movedIds(before, after) {
  const pos = new Map(before.map((id, i) => [id, i]));
  const seq = after.filter((id) => pos.has(id));
  const len = seq.map(() => 1);
  const prev = seq.map(() => -1);
  let end = -1;
  seq.forEach((id, i) => {
    for (let j = 0; j < i; j++) if (pos.get(seq[j]) < pos.get(id) && len[j] + 1 > len[i]) { len[i] = len[j] + 1; prev[i] = j; }
    if (end < 0 || len[i] > len[end]) end = i;
  });
  const keep = new Set();
  for (let i = end; i >= 0; i = prev[i]) keep.add(seq[i]);
  return seq.filter((id) => !keep.has(id));
}

const timeOf = (it) => (it.time ? `${it.time}${it.timeNote || ''}` : '沒有時間');

/** 逐日列出差異：[{ date, added, removed, changed: [{ item, what: [] }] }]，沒有差異就是空陣列。 */
export function diffDays(oldDays, newDays, label) {
  const old = new Map(rowsOf(oldDays).map((r) => [r.item.id, r]));
  const now = new Map(rowsOf(newDays).map((r) => [r.item.id, r]));
  const out = new Map();
  const at = (date) => {
    if (!out.has(date)) out.set(date, { date, added: [], removed: [], changed: [] });
    return out.get(date);
  };
  for (const [id, r] of now) {
    const o = old.get(id);
    if (!o) { at(r.date).added.push(r.item); continue; }
    const what = [];
    if (o.item.name !== r.item.name) what.push(`原名「${o.item.name}」`);
    if (timeOf(o.item) !== timeOf(r.item)) what.push(`時間 ${timeOf(o.item)} → ${timeOf(r.item)}`);
    if (o.item.kind !== r.item.kind || Boolean(o.item.backup) !== Boolean(r.item.backup)) what.push(`${label(o.item)} → ${label(r.item)}`);
    const m = metres(o.item, r.item);
    if (m >= 1) what.push(`位置移動約 ${m < 1000 ? `${Math.round(m)} 公尺` : `${(m / 1000).toFixed(1)} 公里`}`);
    if (o.date !== r.date) what.push(`從 ${shortDate(o.date)} 移過來`);
    if (what.length) at(r.date).changed.push({ item: r.item, what });
  }
  for (const [id, r] of old) if (!now.has(id)) at(r.date).removed.push(r.item);
  for (const d of newDays) {
    const before = oldDays.find((x) => x.date === d.date);
    if (!before) continue;
    for (const id of movedIds(before.items.map((i) => i.id), d.items.map((i) => i.id))) {
      const day = at(d.date);
      const item = now.get(id).item;
      const hit = day.changed.find((c) => c.item === item);
      if (hit) hit.what.push('順序調整'); else day.changed.push({ item, what: ['順序調整'] });
    }
  }
  return [...out.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

/** 目前走到的地點被刪掉時，改停在它後面第一個還在的地點。 */
export function remapProgress(progress, oldDays, newDays) {
  const out = { ...progress };
  for (const [date, at] of Object.entries(progress)) {
    if (at === 'end') continue;
    const ids = oldDays.find((d) => d.date === date)?.items.map((i) => i.id) || [];
    const now = new Set(newDays.find((d) => d.date === date)?.items.filter((i) => !i.backup).map((i) => i.id));
    const from = ids.indexOf(at);
    if (now.has(at) || from < 0) continue;
    const next = ids.slice(from).find((id) => now.has(id));
    if (next) out[date] = next; else delete out[date];
  }
  return out;
}

export async function checkMaps(trip) {
  const texts = await Promise.all(trip.sources.maps.map(fetchKml));
  const { days, skipped } = buildDays(texts.flatMap(readKml), trip.sources.year);
  await assignIds(days, trip.days);
  return { days, skipped };
}
