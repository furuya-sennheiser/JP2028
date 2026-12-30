import { h, append, icon, placeName, toast, openDialog, choose, progressDialog } from './dom.js';
import {
  KIND_LABEL, isTransit, buildBlocks, blockItems, blockTitle, transitSpan, tokyoNow, dayIndexFor, daysUntil,
  weekday, shortDate, nextTimed, suggestPointer, mapLink, routeLink, formatDuration, trainRides, yahooLink, cleanUrl,
} from './trip.js';
import * as store from './store.js';
import { processImage } from './image.js';
import { importPack, exportPack, replaceTrip } from './pack.js';
import { checkMaps, diffDays, norm } from './mymap.js';
import { openViewer } from './viewer.js';

const $ = (id) => document.getElementById(id);
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const MAC_SAFARI = !IOS && /Macintosh/.test(navigator.userAgent) && /Safari/.test(navigator.userAgent) && !/Chrome|Chromium|Edg/.test(navigator.userAgent);
const INSTALLED = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

const S = {
  trip: null,
  items: new Map(), // 地點 id → { item, day }
  nth: new Map(), // 同一天有同名地點時的序號，例如 2／4
  plans: [], // 每天的 { blocks, backups }
  photos: [], // 參考圖和票證（kind 是 'ticket'）
  byPlace: new Map(), // 地點 id → 參考圖
  tickets: new Map(), // 地點 id → 票證
  notes: [],
  notesAt: new Map(), // 地點 id → 註釋與連結
  names: {}, // 已從行程移除的地點 id → 原本的名稱
  stations: {}, // 使用者自己填的 Yahoo 站名
  settings: { contrast: false, mapMode: null, autoCrop: true, rotated: false, lastBackup: null, lastCheck: null },
  progress: {}, // 日期 → 目前區塊的 id，走完是 'end'
  tab: 'plan',
  day: 0,
  allPhotos: false,
  onlyTodo: false,
  offline: null,
  update: null, // 已下載、等待啟用的新版本
  updating: false,
  sheet: null, // 開著的地點面板的重畫函式
};

/* ========== 資料 ========== */

function setTrip(trip) {
  S.trip = trip;
  S.items = new Map();
  S.nth = new Map();
  S.plans = trip.days.map((day) => {
    const same = new Map();
    for (const item of day.items) {
      S.items.set(item.id, { item, day });
      if (!isTransit(item)) same.set(item.name, [...(same.get(item.name) || []), item.id]);
    }
    for (const ids of same.values()) if (ids.length > 1) ids.forEach((id, i) => S.nth.set(id, `${i + 1}／${ids.length}`));
    return buildBlocks(day);
  });
  S.day = Math.min(S.day, trip.days.length - 1);
}

const byOrder = (a, b) => a.order - b.order || a.addedAt - b.addedAt;
const groupByPlace = (list) => {
  const map = Map.groupBy ? Map.groupBy(list, (x) => x.placeId) : new Map();
  if (!Map.groupBy) for (const x of list) map.set(x.placeId, [...(map.get(x.placeId) || []), x]);
  for (const group of map.values()) group.sort(byOrder);
  return map;
};

function setPhotos(list) {
  S.photos = list;
  S.byPlace = groupByPlace(list.filter((p) => p.kind !== 'ticket'));
  S.tickets = groupByPlace(list.filter((p) => p.kind === 'ticket'));
}

function setNotes(list) {
  S.notes = list;
  S.notesAt = groupByPlace(list);
}

const photosOf = (placeId) => S.byPlace.get(placeId) || [];
const ticketsOf = (placeId) => S.tickets.get(placeId) || [];
const notesOf = (placeId) => S.notesAt.get(placeId) || [];
const kindOfPhoto = (photo) => (photo.kind === 'ticket' ? ticketsOf : photosOf);
const loose = (list) => list.filter((x) => !S.items.has(x.placeId)).sort(byOrder);
const unassigned = () => loose(S.photos.filter((p) => p.kind !== 'ticket'));
const looseTickets = () => loose(S.photos.filter((p) => p.kind === 'ticket'));
const nextOrder = (list) => list.reduce((m, x) => Math.max(m, x.order + 1), 0);
const reloadPhotos = async () => setPhotos(await store.listPhotos());

const saveSettings = (patch) => { Object.assign(S.settings, patch); return store.setKV('settings', S.settings); };

function pointerOf(dayIdx) {
  const at = S.progress[S.trip.days[dayIdx].date];
  const { blocks } = S.plans[dayIdx];
  if (at === 'end') return blocks.length;
  return Math.max(0, blocks.findIndex((b) => b.id === at));
}

function setPointer(dayIdx, index) {
  const { blocks } = S.plans[dayIdx];
  S.progress[S.trip.days[dayIdx].date] = index >= blocks.length ? 'end' : blocks[Math.max(0, index)].id;
  store.setKV('progress', S.progress).catch(fail);
}

const isToday = () => S.trip.days[S.day].date === tokyoNow().date;
const todayIndex = () => S.trip.days.findIndex((d) => d.date === tokyoNow().date);

/* ========== 圖片網址 ========== */

function urlCache(load, limit) {
  const map = new Map();
  return (id) => {
    if (map.has(id)) {
      const hit = map.get(id);
      map.delete(id);
      map.set(id, hit);
      return hit;
    }
    const p = load(id).then((buf) => {
      if (!buf) throw new Error('照片讀不到');
      return URL.createObjectURL(new Blob([buf], { type: 'image/jpeg' }));
    });
    map.set(id, p);
    p.catch(() => map.delete(id));
    if (map.size > limit) {
      const [old, u] = map.entries().next().value;
      map.delete(old);
      u.then((x) => URL.revokeObjectURL(x)).catch(() => {});
    }
    return p;
  };
}
const thumbURL = urlCache(store.getThumb, 500);
const fullURL = urlCache(store.getFull, 10);

const lazy = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    lazy.unobserve(e.target);
    e.target.load().then((u) => { e.target.src = u; }).catch(() => e.target.classList.add('broken'));
  }
}, { rootMargin: '800px 600px' });

function lazyImg(photo, load) {
  const img = h('img', { alt: '', class: 'pic', draggable: false });
  img.style.aspectRatio = `${photo.w} / ${photo.h}`;
  img.load = () => load(photo.id);
  lazy.observe(img);
  return img;
}

/* ========== 共用元件 ========== */

const fail = (err) => { console.error(err); toast(err?.message || '發生錯誤，請再試一次', { ms: 6000 }); };

/** 地圖連結。iPhone 第一次按時詢問要用 App 還是網頁開，之後記住。 */
function mapAnchor(build, cls, ...content) {
  const mode = IOS ? S.settings.mapMode : 'web';
  const a = h('a', { class: cls, href: build(mode || 'web'), rel: 'noopener noreferrer' }, ...content);
  if (mode !== 'app') a.target = '_blank';
  if (!mode) {
    a.addEventListener('click', (e) => {
      e.preventDefault();
      const pick = (m) => () => { saveSettings({ mapMode: m }).then(render); };
      openDialog('ask', (close) => [
        h('h2', null, '用什麼開啟地圖？'),
        h('p', null, '選一次就會記住，之後可以在設定更改。'),
        h('div', { class: 'ask-options' },
          h('a', { class: 'btn solid', href: build('app'), onClick: () => { pick('app')(); close(); } }, 'Google 地圖 App'),
          h('a', { class: 'btn', href: build('web'), target: '_blank', rel: 'noopener noreferrer', onClick: () => { pick('web')(); close(); } }, '網頁版（沒裝 App 時選這個）')),
      ]);
    });
  }
  return a;
}

function kindTag(item) {
  return h('span', { class: `kind k-${item.kind}` }, icon(item.kind), item.backup ? '備案' : KIND_LABEL[item.kind]);
}

const timeText = (item) => (item.time ? h('span', { class: 'time' }, item.time, item.timeNote && h('small', null, item.timeNote)) : null);

/** 同名地點的序號，用來分辨連續幾個同名的拍攝點。 */
const nth = (item) => (S.nth.has(item.id) ? h('span', { class: 'nth', 'aria-label': `同名地點第 ${S.nth.get(item.id)} 個` }, S.nth.get(item.id)) : null);

function shotSummary(list) {
  if (!list.length) return null;
  const n = list.filter((p) => p.shot).length;
  return h('span', { class: `count ${n === list.length ? 'all' : ''}` }, n ? `已拍 ${n}／${list.length}` : `${list.length} 張參考圖`);
}

function thumb(photo, seq) {
  return h('button', {
    class: `thumb ${photo.shot ? 'shot' : ''}`,
    'aria-label': `${placeOf(photo).name} 參考圖${photo.shot ? '，已拍' : ''}`,
    onClick: () => view(seq(), photo),
  }, lazyImg(photo, thumbURL), photo.shot && icon('check', 'badge'));
}

const placeOf = (x) => S.items.get(x.placeId)?.item || { name: S.names[x.placeId] ? `原本在 ${S.names[x.placeId]}` : '未分類' };
const dayPhotos = (dayIdx) => S.trip.days[dayIdx].items.flatMap((it) => photosOf(it.id));
const seqFor = (placeId) => () => {
  const hit = S.items.get(placeId);
  return hit ? dayPhotos(S.trip.days.indexOf(hit.day)) : unassigned();
};

/* ========== 照片：上傳、檢視、管理 ========== */

let pickTarget = null;
function pickPhotos(placeId, kind = 'photo') {
  pickTarget = { placeId, kind };
  $('picker').value = '';
  $('picker').click();
}

async function addFiles(files, placeId, kind = 'photo') {
  const ticket = kind === 'ticket';
  const images = [...files].filter((f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif|gif|avif)$/i.test(f.name));
  if (!images.length) { toast('沒有可以加入的圖片'); return; }
  let added = 0;
  let dup = 0;
  const errors = [];
  for (const [i, file] of images.entries()) {
    toast(`處理${ticket ? '票證' : '照片'} ${i + 1}／${images.length}`, { ms: 60000 });
    try {
      const out = await processImage(file, { autoCrop: S.settings.autoCrop, ticket });
      const mine = (ticket ? ticketsOf : photosOf)(placeId);
      if (mine.some((p) => p.src === out.src)) { dup++; continue; }
      const now = Date.now();
      const meta = {
        id: crypto.randomUUID(), placeId, order: nextOrder(mine), ...(ticket && { kind }),
        w: out.w, h: out.h, src: out.src, note: '', shot: false, addedAt: now, updatedAt: now,
      };
      await store.putPhotos([{ meta, full: out.full, thumb: out.thumb }]);
      setPhotos([...S.photos, meta]);
      added++;
    } catch (err) { console.error(err); errors.push(err.message); }
  }
  render();
  const bits = [added && `已加入 ${added} 張`, dup && `${dup} 張重複已略過`, errors.length && `${errors.length} 張失敗：${errors[0]}`];
  toast(bits.filter(Boolean).join('，'), { ms: errors.length ? 8000 : 3000 });
}

/** 電腦上可以把圖片直接拖到地點上。 */
function droppable(el, placeId, kind) {
  el.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); el.classList.add('drop'); } });
  el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('drop'); });
  el.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); el.classList.remove('drop'); addFiles(e.dataTransfer.files, placeId, kind); });
  return el;
}

const touch = (photo, patch) => { Object.assign(photo, patch, { updatedAt: Date.now() }); return photo; };

async function setShot(photo, shot) {
  const old = { shot: photo.shot, updatedAt: photo.updatedAt };
  touch(photo, { shot });
  try { await store.putMetas([photo]); } catch (err) { Object.assign(photo, old); fail(err); }
}

function view(seq, photo) {
  const ticket = photo.kind === 'ticket';
  const at = seq.findIndex((p) => p.id === photo.id);
  openViewer(seq, at, {
    ticket,
    full: fullURL,
    thumb: thumbURL,
    place: placeOf,
    setShot,
    menu: photoMenu,
    resort: (list) => {
      const order = new Map([...(ticket ? S.tickets : S.byPlace).values()].flat().map((p, i) => [p.id, i]));
      const places = [...new Set(list.map((p) => p.placeId))];
      return places.flatMap((pl) => list.filter((p) => p.placeId === pl).sort((a, b) => order.get(a.id) - order.get(b.id)));
    },
    rotated: () => !ticket && S.settings.rotated,
    setRotated: (rotated) => { if (!ticket) saveSettings({ rotated }).catch(fail); },
  }, render);
}

async function photoMenu(photo) {
  const ticket = photo.kind === 'ticket';
  const group = kindOfPhoto(photo)(photo.placeId);
  const at = group.indexOf(photo);
  const known = S.items.has(photo.placeId);
  const act = await choose({
    title: ticket ? '這張票證' : '這張參考圖',
    options: [
      { label: photo.note ? '修改備註' : '加上備註', value: 'note' },
      known && at > 0 && { label: '往前移', value: -1 },
      known && at < group.length - 1 && { label: '往後移', value: 1 },
      { label: ticket ? '移到其他交通節點' : '移到其他地點', value: 'move' },
      { label: '刪除', value: 'delete', style: 'danger' },
    ].filter(Boolean),
  });
  try {
    if (act === 'note') {
      const note = await askNote(photo.note);
      if (note === null) return null;
      await store.putMetas([touch(photo, { note })]);
      return 'updated';
    }
    if (act === -1 || act === 1) {
      group.splice(at, 1);
      group.splice(at + act, 0, photo);
      await store.putMetas(group.map((p, i) => touch(p, { order: i })));
      return 'reordered';
    }
    if (act === 'move') {
      const to = await choosePlace(photo.placeId, ticket);
      if (!to) return null;
      const order = nextOrder(kindOfPhoto(photo)(to));
      await store.putMetas([touch(photo, { placeId: to, order })]);
      setPhotos(S.photos);
      toast(`已移到「${S.items.get(to).item.name}」`);
      return 'removed';
    }
    if (act === 'delete') {
      const sure = await choose({
        title: ticket ? '刪除這張票證？' : '刪除這張參考圖？', message: '只會從這個 App 刪除，不影響手機相簿裡的原圖。',
        options: [{ label: '刪除', value: true, style: 'danger' }, { label: '保留', value: false }],
      });
      if (!sure) return null;
      await store.deletePhoto(photo.id);
      setPhotos(S.photos.filter((p) => p !== photo));
      return 'removed';
    }
  } catch (err) { fail(err); await reloadPhotos(); }
  return null;
}

function askNote(value) {
  return new Promise((resolve) => {
    let out = null;
    openDialog('ask', (close) => {
      const input = h('textarea', { rows: 3, 'aria-label': '備註', placeholder: '例如：站在橋頭往北拍' });
      input.value = value;
      return [h('h2', null, '備註'), input, h('div', { class: 'ask-options' },
        h('button', { class: 'btn solid', onClick: () => { out = input.value.trim(); close(); } }, '儲存備註'),
        h('button', { class: 'btn', onClick: close }, '取消'))];
    }, { onClose: () => resolve(out) });
  });
}

function choosePlace(exclude, transitOnly = false) {
  return new Promise((resolve) => {
    let out = null;
    openDialog('sheet', (close) => {
      const results = h('div', { class: 'pick-list' });
      const draw = (q) => results.replaceChildren(...S.trip.days.map((day) => {
        const items = day.items.filter((it) => it.id !== exclude && (!transitOnly || isTransit(it)) && it.name.toLowerCase().includes(q));
        return items.length && h('section', null, h('h3', null, `${shortDate(day.date)}（${weekday(day.date)}）`),
          items.map((it) => h('button', { class: `pick k-${it.kind}`, onClick: () => { out = it.id; close(); } }, icon(it.kind), placeName(it.name))));
      }).filter(Boolean));
      draw('');
      return [
        h('div', { class: 'sheet-head' }, h('h2', null, transitOnly ? '移到哪個交通節點？' : '移到哪個地點？'), h('button', { class: 'icon-btn', 'aria-label': '關閉', onClick: close }, icon('close'))),
        h('input', { type: 'search', placeholder: '搜尋地點', 'aria-label': '搜尋地點', onInput: (e) => draw(e.target.value.trim().toLowerCase()) }),
        results,
      ];
    }, { onClose: () => resolve(out) });
  });
}

/* ========== 註釋、連結、票證 ========== */

const newTab = { target: '_blank', rel: 'noopener noreferrer' };
const linkLabel = (n) => n.label || (/^https?:/.test(n.url) ? new URL(n.url).hostname.replace(/^www\./, '') : n.url.replace(/^\w+:/, ''));
const linkChip = (n) => h('a', { class: 'chip', href: n.url, ...newTab }, icon('link'), h('span', null, linkLabel(n)));

/** 註釋文字裡的網址也可以點。 */
function richText(text) {
  return text.split(/(https?:\/\/[^\s<>"'」）]+)/).map((part, i) => {
    const url = i % 2 ? cleanUrl(part) : null;
    return url ? h('a', { href: url, class: 'inline-link', ...newTab }, part) : part;
  });
}

/** 行程上直接顯示的內容：票證一點就全螢幕，註釋直接看得到。 */
function extras(item, ticketSeq) {
  const tickets = ticketsOf(item.id);
  const notes = notesOf(item.id);
  if (!tickets.length && !notes.length) return null;
  const chips = [
    tickets.length > 0 && h('button', { class: 'chip strong', onClick: () => view((ticketSeq || (() => ticketsOf(item.id)))(), tickets[0]) },
      icon('ticket'), h('span', null, tickets.length > 1 ? `票證 ${tickets.length} 張` : '票證')),
    ...notes.filter((n) => n.type === 'link').map(linkChip),
  ].filter(Boolean);
  return h('div', { class: 'extras' },
    notes.filter((n) => n.type === 'text').map((n) => h('p', { class: 'memo' }, richText(n.text))),
    chips.length > 0 && h('div', { class: 'chips' }, chips));
}

/** note 是 null 時新增。 */
function editNote(note, type, placeId) {
  const isLink = type === 'link';
  openDialog('ask', (close) => {
    const text = h('textarea', { rows: 5, 'aria-label': '註釋', placeholder: '例如：3 號月台，靠窗座位 12A' });
    const url = h('input', { type: 'text', inputmode: 'url', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', 'aria-label': '網址', placeholder: '貼上網址' });
    const label = h('input', { type: 'text', 'aria-label': '顯示名稱', placeholder: '顯示名稱（可不填）' });
    const problem = h('p', { class: 'problem', role: 'alert' });
    text.value = note?.text || '';
    url.value = note?.url || '';
    label.value = note?.label || '';
    const save = async () => {
      const href = isLink ? cleanUrl(url.value) : null;
      if (isLink && !href) { problem.textContent = '這不是可以開啟的網址'; url.focus(); return; }
      if (!isLink && !text.value.trim()) { problem.textContent = '還沒有輸入文字'; text.focus(); return; }
      const now = Date.now();
      const base = note || { id: crypto.randomUUID(), placeId, type, order: nextOrder(notesOf(placeId)), addedAt: now };
      const next = { ...base, ...(isLink ? { url: href, label: label.value.trim() } : { text: text.value.trim() }), updatedAt: now };
      try { await store.putNotes([next]); } catch (err) { fail(err); return; }
      setNotes([...S.notes.filter((n) => n.id !== next.id), next]);
      close();
      render();
    };
    const move = async () => {
      const to = await choosePlace(note.placeId);
      if (!to) return;
      const next = { ...note, placeId: to, order: nextOrder(notesOf(to)), updatedAt: Date.now() };
      try { await store.putNotes([next]); } catch (err) { fail(err); return; }
      setNotes([...S.notes.filter((n) => n.id !== note.id), next]);
      close();
      render();
      toast(`已移到「${S.items.get(to).item.name}」`);
    };
    const remove = async () => {
      try { await store.deleteNote(note.id); } catch (err) { fail(err); return; }
      setNotes(S.notes.filter((n) => n.id !== note.id));
      close();
      render();
      toast('已刪除', { action: '復原', ms: 6000, onAction: () => store.putNotes([note]).then(() => { setNotes([...S.notes, note]); render(); }).catch(fail) });
    };
    return [
      h('h2', null, `${note ? '修改' : '新增'}${isLink ? '連結' : '註釋'}`),
      isLink ? [url, label] : text,
      problem,
      h('div', { class: 'ask-options' },
        h('button', { class: 'btn solid', onClick: save }, '儲存'),
        note && h('div', { class: 'actions' },
          h('button', { class: 'btn', onClick: move }, '移到其他地點'),
          h('button', { class: 'btn danger', onClick: remove }, '刪除')),
        h('button', { class: 'btn', onClick: close }, '取消')),
    ];
  });
}

function noteRow(n) {
  return h('div', { class: 'note-row' },
    n.type === 'link' ? linkChip(n) : h('p', { class: 'memo' }, richText(n.text)),
    h('button', { class: 'icon-btn', 'aria-label': n.type === 'link' ? '修改連結' : '修改註釋', onClick: () => editNote(n, n.type, n.placeId) }, icon('edit')));
}

function notesSection(item) {
  return h('section', { class: 'part' },
    h('header', null, h('h3', null, '註釋與連結')),
    notesOf(item.id).map(noteRow),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', onClick: () => editNote(null, 'text', item.id) }, icon('note'), '加註釋'),
      h('button', { class: 'btn', onClick: () => editNote(null, 'link', item.id) }, icon('link'), '加連結')));
}

function ticketSection(item) {
  const list = ticketsOf(item.id);
  return h('section', { class: 'part' },
    h('header', null, h('h3', null, '票證')),
    list.length > 0 && h('div', { class: 'grid small' }, list.map((p) => thumb(p, () => ticketsOf(item.id)))),
    h('button', { class: 'btn wide', onClick: () => pickPhotos(item.id, 'ticket') }, icon('ticket'), '加票證截圖'));
}

/* ---------- Yahoo 乗換案内 ---------- */

/** 地圖上的站名有中文寫法，Yahoo 認不得，甚至會配到別的地方，所以一定要有對照才開。 */
const stationOf = (name) => S.stations[norm(name)]?.name || S.trip.stations?.[norm(name)] || null;

function askStations(names) {
  openDialog('ask', (close) => {
    const inputs = names.map((name) => {
      const input = h('input', { type: 'text', lang: 'ja', 'aria-label': `${name} 的日文站名`, placeholder: '日文站名' });
      input.value = stationOf(name) || '';
      return [name, input];
    });
    return [
      h('h2', null, 'Yahoo 用的站名'),
      h('p', null, '請填 Yahoo 乗換案内認得的日文站名。只影響 Yahoo 查詢，行程上的名稱不變。'),
      inputs.map(([name, input]) => h('label', { class: 'field' }, placeName(name), input)),
      h('div', { class: 'ask-options' },
        h('button', {
          class: 'btn solid', onClick: async () => {
            const next = { ...S.stations };
            for (const [name, input] of inputs) {
              const value = input.value.trim();
              if (value && value !== stationOf(name)) next[norm(name)] = { name: value, updatedAt: Date.now() };
            }
            try { await store.setKV('stations', next); } catch (err) { fail(err); return; }
            S.stations = next;
            close();
            render();
          },
        }, '儲存'),
        h('button', { class: 'btn', onClick: close }, '取消')),
    ];
  });
}

/** 一段電車的查詢按鈕。整段都是同一趟電車時不必重複站名。 */
function rideButton({ from, to }, short) {
  const [a, b] = [stationOf(from.name), stationOf(to.name)];
  const missing = [from.name, to.name].filter((n) => !stationOf(n));
  const text = h('span', null, 'Yahoo 乗換案内', !short && h('small', null, placeName(from.name), ' → ', placeName(to.name)));
  if (missing.length) {
    return h('button', { class: 'foot', onClick: () => askStations([...new Set(missing)]) }, icon('train'), text, h('small', { class: 'warn' }, '缺站名'));
  }
  return h('a', { class: 'foot', href: yahooLink(a, b), ...newTab }, icon('train'), text);
}

/* ========== 地點面板 ========== */

function openPlace(item) {
  const { day } = S.items.get(item.id);
  const dayIdx = S.trip.days.indexOf(day);
  const transit = isTransit(item);
  const mainKind = transit ? 'ticket' : 'photo';
  const onPaste = (e) => {
    if (e.clipboardData?.files.length && !e.target.closest?.('input, textarea')) { e.preventDefault(); addFiles(e.clipboardData.files, item.id, mainKind); }
  };
  document.addEventListener('paste', onPaste);
  openDialog('sheet', (close, dlg) => {
    const body = h('div', { class: 'sheet-body' });
    S.sheet = () => {
      // 地圖更新後這個地點可能已經不在了
      if (S.items.get(item.id)?.item !== item) { close(); return; }
      const list = photosOf(item.id);
      const { blocks } = S.plans[dayIdx];
      const at = blocks.findIndex((b) => blockItems(b).includes(item));
      const addPhoto = h('button', { class: `btn ${transit ? 'wide' : ''}`, onClick: () => pickPhotos(item.id) }, icon('add'), transit ? '加參考圖' : '加照片');
      const grid = list.length > 0 && h('div', { class: 'grid' }, list.map((p) => thumb(p, seqFor(item.id))));
      const nav = h('div', { class: 'actions' },
        mapAnchor((m) => routeLink(item, { mode: m }), 'btn solid', icon('nav'), '導航'),
        mapAnchor((m) => mapLink(item, m), 'btn', icon('map'), '地圖'),
        !transit && addPhoto);
      const parts = transit
        ? [nav, ticketSection(item), notesSection(item),
          droppable(h('section', { class: 'part' }, h('header', null, h('h3', null, '參考圖')), grid, addPhoto), item.id, 'photo'),
          item.kind === 'train' && h('div', { class: 'row' }, h('span', null, 'Yahoo 用的站名', h('small', { lang: 'ja' }, stationOf(item.name) || '還沒有')),
            h('button', { class: 'btn', onClick: () => askStations([item.name]) }, '修改'))]
        : [nav,
          grid || h('p', { class: 'hint' }, '還沒有參考圖。', matchMedia('(pointer: fine)').matches && '可以把圖片拖到這裡，或直接貼上。'),
          notesSection(item)];
      body.replaceChildren();
      append(body, [parts,
        at >= 0 && at !== pointerOf(dayIdx) && h('button', {
          class: 'btn wide', onClick: () => { setPointer(dayIdx, at); S.day = dayIdx; S.tab = 'now'; close(); render(); window.scrollTo(0, 0); },
        }, icon('now'), '從這裡繼續行程')]);
    };
    S.sheet();
    droppable(dlg, item.id, mainKind);
    return [
      h('div', { class: 'sheet-head' },
        h('div', null,
          h('div', { class: 'meta' }, kindTag(item), `${shortDate(day.date)}（${weekday(day.date)}）`, timeText(item), nth(item)),
          placeName(item.name, 'h2')),
        h('button', { class: 'icon-btn', 'aria-label': '關閉', onClick: close }, icon('close'))),
      body,
    ];
  }, { onClose: () => { S.sheet = null; document.removeEventListener('paste', onPaste); } });
}

/* ========== 行程區塊 ========== */

function signCard(block, { state = '' } = {}) {
  const modes = [...new Set(block.nodes.map((n) => n.kind))];
  const span = transitSpan(block);
  const from = block.nodes[0];
  const to = block.to || block.nodes[block.nodes.length - 1];
  const rides = trainRides(block);
  const whole = rides.length === 1 && modes.length === 1;
  const tickets = () => block.nodes.flatMap((n) => ticketsOf(n.id));
  const route = from !== to && mapAnchor((m) => routeLink(to, { from, travel: 'transit', mode: m }), 'foot', icon('map'), 'Google 路線');
  return h('article', { class: `sign ${state}`, 'data-block': block.id },
    h('header', null,
      h('span', { class: 'modes' }, modes.map((m) => h('span', { class: `mode k-${m}` }, icon(m), KIND_LABEL[m]))),
      span && h('span', { class: 'span' }, formatDuration(span.minutes))),
    h('ol', null,
      block.from && h('li', { class: 'ghost' }, h('span', { class: 'time' }), h('i'), h('span', null, '從 ', placeName(block.from.name))),
      block.nodes.map((n) => h('li', { class: `k-${n.kind}` },
        h('span', { class: 'time' }, n.time || '', n.timeNote && h('small', null, n.timeNote)),
        h('i'),
        h('div', { class: 'node-col' },
          h('button', { class: 'node', onClick: () => openPlace(n) }, placeName(n.name), photosOf(n.id).length > 0 && shotSummary(photosOf(n.id)), icon('plus', 'hint-icon')),
          extras(n, tickets)))),
      block.to && h('li', { class: 'ghost' }, h('span', { class: 'time' }), h('i'), h('span', null, '往 ', placeName(block.to.name)))),
    whole ? h('footer', { class: 'pair' }, rideButton(rides[0], true), route)
      : h('footer', null, rides.map((r) => rideButton(r, false)), route));
}

function stopRow(item, { state = '' } = {}) {
  const list = photosOf(item.id);
  const row = h('article', { class: `stop k-${item.kind} ${item.backup ? 'backup' : ''} ${state}`, 'data-block': item.id },
    h('div', { class: 'stop-line' },
      h('button', { class: 'stop-main', onClick: () => openPlace(item) },
        h('span', { class: 'dot' }, icon(item.kind)),
        h('span', { class: 'stop-text' }, timeText(item), placeName(item.name, 'strong'), nth(item), shotSummary(list))),
      h('button', { class: 'icon-btn', 'aria-label': `加照片到 ${item.name}`, onClick: () => pickPhotos(item.id) }, icon('add')),
      mapAnchor((m) => mapLink(item, m), 'icon-btn', icon('map', ''), h('span', { class: 'sr' }, `在地圖開啟 ${item.name}`))),
    extras(item),
    list.length > 0 && h('div', { class: 'reel' }, list.map((p) => thumb(p, seqFor(item.id)))));
  return droppable(row, item.id);
}

const blockView = (b, opts) => (b.type === 'transit' ? signCard(b, opts) : stopRow(b.item, opts));

/* ========== 頁面：現在 ========== */

function nextTimedBox() {
  const { blocks } = S.plans[S.day];
  const pointer = pointerOf(S.day);
  const today = isToday();
  const now = tokyoNow().minutes;
  const hit = nextTimed(blocks, pointer, today ? now : 0);
  if (!hit) return h('div', { id: 'next-timed', class: 'timed none' }, today ? '今天接下來沒有固定時間' : '這天沒有固定時間');
  const soon = today && hit.minutes <= 15;
  return h('div', { id: 'next-timed', class: `timed ${soon ? 'soon' : ''}` },
    h('span', { class: 'big' }, hit.item.time, hit.item.timeNote && h('small', null, hit.item.timeNote)),
    h('span', { class: 'timed-text' },
      h('small', null, today ? (hit.minutes ? `下一個固定時間，還有 ${formatDuration(hit.minutes)}` : '就是現在') : '這天的下一個固定時間'),
      placeName(hit.item.name, 'strong')));
}

function currentStop(item) {
  const list = photosOf(item.id);
  return droppable(h('article', { class: `now-card k-${item.kind}` },
    h('div', { class: 'meta' }, kindTag(item), timeText(item), nth(item), shotSummary(list)),
    placeName(item.name, 'h2'),
    h('div', { class: 'actions' },
      mapAnchor((m) => routeLink(item, { mode: m }), 'btn solid', icon('nav'), '導航'),
      mapAnchor((m) => mapLink(item, m), 'btn', icon('map'), '地圖'),
      h('button', { class: 'btn', onClick: () => pickPhotos(item.id) }, icon('add'), '加照片')),
    extras(item),
    list.map((p) => h('figure', { class: p.shot ? 'shot' : '' },
      h('button', { class: 'full', 'aria-label': '全螢幕檢視', onClick: () => view(seqFor(item.id)(), p) }, lazyImg(p, fullURL)),
      h('figcaption', null,
        h('span', null, p.note),
        h('button', { class: 'shot-btn', 'aria-pressed': String(p.shot), onClick: async () => { await setShot(p, !p.shot); render(); } }, icon('check'), p.shot ? '已拍' : '標記已拍')))),
    h('button', { class: 'quiet', onClick: () => openPlace(item) }, icon('edit'), '註釋與連結')), item.id);
}

function renderNow() {
  const day = S.trip.days[S.day];
  const { blocks, backups } = S.plans[S.day];
  const pointer = pointerOf(S.day);
  const now = tokyoNow();
  const wait = daysUntil(now.date, S.trip.days[0].date);
  const t = todayIndex();
  const out = [];

  if (wait > 0) out.push(h('p', { class: 'notice' }, `還有 ${wait} 天出發，先預覽${shortDate(day.date)}的行程。`));
  else if (t >= 0 && t !== S.day) out.push(h('button', { class: 'btn wide', onClick: () => goDay(t) }, icon('now'), `回到今天（${shortDate(now.date)}）`));

  if (pointer >= blocks.length) {
    out.push(h('div', { class: 'empty' },
      h('h2', null, `${shortDate(day.date)} 的行程走完了`),
      S.day < S.trip.days.length - 1 && h('button', { class: 'btn solid', onClick: () => goDay(S.day + 1) }, `看 ${shortDate(S.trip.days[S.day + 1].date)} 的行程`)));
    return out;
  }

  out.push(nextTimedBox());
  const hint = isToday() ? suggestPointer(blocks, pointer, now.minutes) : null;
  if (hint !== null) {
    out.push(h('button', { class: 'suggest', onClick: () => { setPointer(S.day, hint); render(); window.scrollTo(0, 0); } },
      h('span', null, '依固定時間推算，你可能已經到'), placeName(blockTitle(blocks[hint]), 'strong'), h('span', { class: 'go' }, '跳到這裡')));
  }

  const block = blocks[pointer];
  out.push(block.type === 'transit' ? signCard(block, { state: 'hero' }) : currentStop(block.item));
  const later = blocks.slice(pointer + 1, pointer + 4);
  if (later.length) out.push(h('h3', { class: 'section' }, '接下來'), later.map((b) => blockView(b)));
  if (pointer === blocks.length - 1 && backups.length) out.push(h('p', { class: 'hint' }, `這天還有 ${backups.length} 個備案，在「行程」頁最下面。`));
  return out;
}

function step(by) {
  setPointer(S.day, Math.min(S.plans[S.day].blocks.length, Math.max(0, pointerOf(S.day) + by)));
  render();
  window.scrollTo(0, 0);
}

function nowDock() {
  const { blocks } = S.plans[S.day];
  const pointer = pointerOf(S.day);
  const next = blocks[pointer + 1];
  return h('div', { class: 'dock step' },
    h('button', { class: 'btn', disabled: pointer === 0, 'aria-label': '回到上一站', onClick: () => step(-1) }, icon('back')),
    h('button', { class: 'btn solid', disabled: pointer >= blocks.length, onClick: () => step(1) },
      h('span', { class: 'two' }, h('b', null, pointer >= blocks.length ? '這天已走完' : '這站完成'), next && h('small', null, '下一個：', placeName(blockTitle(next)), next.type === 'stop' && S.nth.has(next.id) && ` ${S.nth.get(next.id)}`)),
      icon('next')));
}

/* ========== 頁面：行程 ========== */

function renderPlan() {
  const { blocks, backups } = S.plans[S.day];
  const pointer = pointerOf(S.day);
  const started = S.progress[S.trip.days[S.day].date] !== undefined;
  const out = blocks.map((b, i) => {
    const state = !started ? '' : i < pointer ? 'done' : i === pointer ? 'current' : '';
    return blockView(b, { state });
  });
  if (backups.length) {
    out.push(h('details', { class: 'backups' }, h('summary', null, `備案（${backups.length} 個）`), backups.map((it) => stopRow(it))));
  }
  return out;
}

/* ========== 頁面：照片 ========== */

function renderPhotos() {
  const lost = { photos: unassigned(), tickets: looseTickets(), notes: loose(S.notes) };
  const hasLost = lost.photos.length + lost.tickets.length + lost.notes.length > 0;
  const keep = (p) => !S.onlyTodo || !p.shot;
  const seqAll = () => (S.allPhotos ? S.trip.days.flatMap((_, i) => dayPhotos(i)) : dayPhotos(S.day)).filter(keep);
  const group = (item) => {
    const all = photosOf(item.id);
    const list = all.filter(keep);
    if (!list.length && (S.allPhotos || S.onlyTodo || isTransit(item))) return null;
    return droppable(h('section', { class: `album k-${item.kind} ${list.length ? '' : 'bare'}` },
      h('header', null,
        h('button', { class: 'album-name', onClick: () => openPlace(item) }, icon(item.kind), placeName(item.name), nth(item), item.backup && h('small', { class: 'count' }, '備案'), all.length > 0 && shotSummary(all)),
        h('button', { class: 'icon-btn', 'aria-label': `加照片到 ${item.name}`, onClick: () => pickPhotos(item.id) }, icon('add'))),
      list.length > 0 && h('div', { class: 'grid' }, list.map((p) => thumb(p, seqAll)))), item.id);
  };
  const days = S.allPhotos ? S.trip.days : [S.trip.days[S.day]];
  const sections = days.flatMap((day) => {
    const g = day.items.map(group).filter(Boolean);
    return g.length ? [S.allPhotos && h('h3', { class: 'section' }, `${shortDate(day.date)}（${weekday(day.date)}）`), ...g] : [];
  });
  const seg = (label, on, set) => h('button', { 'aria-pressed': String(on), onClick: () => { set(); render(); window.scrollTo(0, 0); } }, label);
  return [
    h('div', { class: 'filters' },
      h('div', { class: 'seg' }, seg('這一天', !S.allPhotos, () => { S.allPhotos = false; }), seg('全部日期', S.allPhotos, () => { S.allPhotos = true; })),
      h('div', { class: 'seg' }, seg('只看未拍', S.onlyTodo, () => { S.onlyTodo = !S.onlyTodo; }))),
    hasLost && h('section', { class: 'album lost' },
      h('header', null, h('span', { class: 'album-name' }, '未分類')),
      h('p', { class: 'hint' }, '這些內容原本的地點已不在行程裡。點開圖片按「更多」，或按註釋旁的筆，就能移到其他地點。'),
      lost.photos.length > 0 && [h('h3', null, `參考圖（${lost.photos.length} 張）`), h('div', { class: 'grid' }, lost.photos.map((p) => thumb(p, unassigned)))],
      lost.tickets.length > 0 && [h('h3', null, `票證（${lost.tickets.length} 張）`), h('div', { class: 'grid small' }, lost.tickets.map((p) => thumb(p, looseTickets)))],
      lost.notes.length > 0 && [h('h3', null, '註釋與連結'), lost.notes.map((n) => [h('small', { class: 'hint' }, placeOf(n).name), noteRow(n)])]),
    ...sections,
    !sections.length && !hasLost && h('div', { class: 'empty' }, h('p', null, S.onlyTodo ? '這裡沒有還沒拍的參考圖。' : '還沒有參考圖。')),
  ];
}

/* ========== 頁面：設定 ========== */

const sizeText = (n) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
const stamp = (ms) => new Intl.DateTimeFormat('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms);

function toggleRow(label, detail, on, set) {
  return h('label', { class: 'row' }, h('span', null, label, detail && h('small', null, detail)),
    h('input', { type: 'checkbox', role: 'switch', checked: on, onChange: (e) => set(e.target.checked) }));
}

function renderSettings() {
  const { settings } = S;
  const own = changedSinceBackup();
  const refs = S.photos.filter((p) => p.kind !== 'ticket').length;
  const contents = [`${refs} 張參考圖`, refs < S.photos.length && `${S.photos.length - refs} 張票證`, S.notes.length > 0 && `${S.notes.length} 則註釋與連結`].filter(Boolean).join('、');
  const storage = h('div', { class: 'row' }, h('span', null, '讀取中…'));
  drawStorage(storage);
  return [
    S.update && h('button', { class: 'btn solid wide', onClick: () => { S.updating = true; S.update.postMessage('update'); } }, '有新版本，點這裡更新 App'),
    h('section', { class: 'panel' }, h('h3', null, '行程與備份'),
      S.trip && h('p', { class: 'row' }, h('span', null, S.trip.title, h('small', null, `行程版本 ${stamp(S.trip.generatedAt)}，${contents}`))),
      h('div', { class: 'actions' },
        h('button', { class: 'btn', onClick: () => $('packfile').click() }, icon('open'), '匯入'),
        S.trip && h('button', { class: 'btn solid', onClick: backup }, icon('share'), '匯出備份')),
      h('p', { class: 'hint' }, settings.lastBackup ? `上次備份 ${stamp(settings.lastBackup)}。` : '還沒有備份過。',
        own.photos.length + own.notes.length > 0 && `有 ${own.photos.length + own.notes.length} 項更動還沒備份。`, '匯入不會刪除這台裝置上的內容。')),
    S.trip && mapPanel(),
    h('section', { class: 'panel' }, h('h3', null, '離線與儲存'),
      h('div', { class: 'row' }, h('span', null, S.offline === true ? '可以離線使用' : S.offline === false ? '還不能離線使用' : '正在準備離線使用…',
        h('small', null, S.offline === true ? 'App 本身已存在這台裝置，沒有網路也能開。' : '請保持連線，稍後再開一次 App。'))),
      storage),
    h('section', { class: 'panel' }, h('h3', null, '顯示與操作'),
      toggleRow('戶外高對比', '白底黑字，強光下比較好讀', settings.contrast, (contrast) => setContrast(contrast)),
      toggleRow('上傳時裁掉黑邊', '左右或上下的純黑邊', settings.autoCrop, (autoCrop) => saveSettings({ autoCrop }).catch(fail)),
      IOS && h('div', { class: 'row' }, h('span', null, '開啟地圖'),
        h('div', { class: 'seg' }, [['app', 'App'], ['web', '網頁']].map(([m, label]) => h('button', {
          'aria-pressed': String(settings.mapMode === m), onClick: () => saveSettings({ mapMode: m }).then(render),
        }, label))))),
    IOS && !INSTALLED && installGuide(),
  ];
}

function mapPanel() {
  const ready = S.trip.sources?.maps?.length;
  return h('section', { class: 'panel' }, h('h3', null, '自建地圖'),
    ready ? h('button', { class: 'btn', onClick: checkMap }, icon('refresh'), '檢查地圖更新') : null,
    h('p', { class: 'hint' }, ready
      ? `${S.settings.lastCheck ? `上次檢查 ${stamp(S.settings.lastCheck)}。` : ''}需要網路。會先列出差異，你確認後才更新行程。`
      : '匯入新版的行程包後，就能在這裡檢查地圖有沒有更動。'));
}

async function drawStorage(row) {
  const [est, kept] = await Promise.all([navigator.storage?.estimate?.() ?? {}, navigator.storage?.persisted?.() ?? false]);
  row.replaceChildren(h('span', null, `已使用 ${sizeText(est.usage || 0)}`,
    h('small', null, kept ? '系統已同意永久保存。' : '系統還沒同意永久保存，手機空間很滿時資料可能被清掉，請記得備份。')));
  if (!kept) {
    row.append(h('button', {
      class: 'btn', onClick: async () => {
        const ok = await navigator.storage?.persist?.();
        toast(ok ? '已取得永久保存' : '系統沒有同意。請留幾 GB 空間並定期備份。', { ms: 5000 });
        drawStorage(row);
      },
    }, '申請'));
  }
}

function setContrast(contrast) {
  document.documentElement.classList.toggle('contrast', contrast);
  document.querySelector('meta[name=theme-color]').content = contrast ? '#ffffff' : '#0c0c0c';
  saveSettings({ contrast }).catch(fail);
  render();
}

/* ========== 檢查地圖更新 ========== */

const tell = (title, message) => choose({ title, message, options: [{ label: '知道了', value: true, style: 'solid' }] });

async function checkMap() {
  const busy = progressDialog('檢查地圖更新');
  busy.say('正在讀取 Google 地圖…');
  let res;
  try { res = await checkMaps(S.trip); } catch (err) {
    console.error(err);
    busy.close();
    await tell('沒有檢查完成', `${err.message}。行程沒有更動。`);
    return;
  }
  busy.close();
  await saveSettings({ lastCheck: Date.now() }).catch(fail);
  render();
  const diff = diffDays(S.trip.days, res.days, (i) => (i.backup ? '備案' : KIND_LABEL[i.kind]));
  const skipped = res.skipped.length ? `圖層「${res.skipped.join('」「')}」的名稱不是日期，沒有讀取。` : '';
  if (!diff.length) { await tell('地圖沒有更動', `App 裡的行程和地圖一致。${skipped}`); return; }
  showDiff(diff, res.days, skipped);
}

function showDiff(diff, days, skipped) {
  const removed = diff.flatMap((d) => d.removed.map((i) => i.id));
  const keep = removed.reduce((n, id) => n + photosOf(id).length + ticketsOf(id).length + notesOf(id).length, 0);
  const noStation = [...new Set(days.flatMap((d) => d.items).filter((i) => i.kind === 'train' && !stationOf(i.name)).map((i) => i.name))];
  const line = (cls, label, item, detail) => h('li', { class: cls }, h('b', null, label), h('span', null, placeName(item.name), detail && h('small', null, detail)));
  openDialog('sheet', (close) => {
    const go = h('button', {
      class: 'btn solid', onClick: async () => {
        go.disabled = true;
        try { await applyDays(days); } catch (err) { go.disabled = false; fail(err); return; }
        close();
        toast('行程已更新');
      },
    }, '套用到行程');
    return [
      h('div', { class: 'sheet-head' }, h('h2', null, '地圖有這些更動'), h('button', { class: 'icon-btn', 'aria-label': '關閉', onClick: close }, icon('close'))),
      h('div', { class: 'sheet-body' },
        diff.map((d) => h('section', { class: 'part' }, h('h3', null, `${shortDate(d.date)}（${weekday(d.date)}）`),
          h('ul', { class: 'diff' },
            d.added.map((i) => line('plus', '新增', i, [i.time, i.backup ? '備案' : KIND_LABEL[i.kind]].filter(Boolean).join('，'))),
            d.removed.map((i) => line('minus', '移除', i)),
            d.changed.map((c) => line('', '更動', c.item, c.what.join('，')))))),
        keep > 0 && h('p', { class: 'notice' }, `移除的地點裡有 ${keep} 項照片、票證或註釋，會移到「照片」頁的未分類。`),
        noStation.length > 0 && h('p', { class: 'hint' }, `這些車站還沒有 Yahoo 站名，要用乗換案内時再補：${noStation.join('、')}`),
        h('p', { class: 'hint' }, skipped, '地圖上新加的照片讀不到，請在 App 裡上傳。'),
        h('div', { class: 'ask-options' }, go, h('button', { class: 'btn', onClick: close }, '先不要'))),
    ];
  });
}

async function applyDays(days) {
  const { date } = S.trip.days[S.day];
  await replaceTrip(S.trip, { ...S.trip, generatedAt: Date.now(), days });
  await loadAll();
  S.day = dayIndexFor(S.trip, date);
  render();
}

/* ========== 匯入與匯出 ========== */

async function doImport(file) {
  const busy = progressDialog('匯入中');
  let res;
  try {
    res = await importPack(file, busy.update);
    navigator.storage?.persist?.().catch(() => {});
    await loadAll();
    if (res.first) startDay();
  } catch (err) {
    console.error(err);
    busy.close();
    await loadAll().catch(() => {});
    render();
    await tell('匯入沒有完成', `${err.message}。原本的資料都還在，可以再匯入一次。`);
    return;
  }
  busy.close();
  render();
  const lost = unassigned().length + looseTickets().length + loose(S.notes).length;
  const { photos, notes, trip } = res;
  const tripBits = trip && [trip.added && `新增 ${trip.added} 個地點`, trip.removed && `移除 ${trip.removed} 個`, trip.changed && `更動 ${trip.changed} 個`].filter(Boolean);
  const lines = [
    res.keptOwnTrip && '這個檔案的行程比較舊，所以保留目前的行程，只匯入其他內容。',
    trip && (tripBits.length ? `行程已更新：${tripBits.join('，')}。` : '行程已更新，地點沒有增減。'),
    `照片新增 ${photos.added} 張${photos.updated ? `，更新 ${photos.updated} 張` : ''}${photos.same ? `，${photos.same} 張已經有了` : ''}。`,
    notes.added + notes.updated > 0 && `註釋與連結新增 ${notes.added} 則${notes.updated ? `，更新 ${notes.updated} 則` : ''}。`,
    lost > 0 && `有 ${lost} 項內容的地點已不在行程裡，放在「照片」頁的未分類。`,
    res.skippedDeleted > 0 && `有 ${res.skippedDeleted} 項是你之前刪掉的，沒有放回來。`,
  ].filter(Boolean);
  const again = await choose({
    title: '匯入完成', message: lines.join('\n'),
    options: [{ label: '完成', value: false, style: 'solid' }, res.skippedDeleted > 0 && { label: '也放回刪掉的內容', value: true }].filter(Boolean),
  });
  if (again) {
    try { await res.restoreDeleted(); await loadAll(); render(); toast('已放回'); } catch (err) { fail(err); }
  }
}

function changedSinceBackup() {
  const after = (x) => x.updatedAt > (S.settings.lastBackup || 0);
  return { photos: S.photos.filter((p) => !p.id.startsWith('m-') && after(p)), notes: S.notes.filter(after) };
}

async function backup() {
  let only = null;
  const fresh = changedSinceBackup();
  if (S.settings.lastBackup && fresh.photos.length < S.photos.length && fresh.photos.length + fresh.notes.length) {
    const pick = await choose({
      title: '要備份哪些內容？',
      options: [
        { label: `全部（${S.photos.length} 張圖）`, value: 'all', style: 'solid' },
        { label: `只要更動的 ${fresh.photos.length} 張圖`, value: 'fresh' },
      ],
      message: '兩種都會包含行程和全部註釋、連結。',
    });
    if (!pick) return;
    if (pick === 'fresh') only = new Set(fresh.photos);
  }
  const busy = progressDialog('準備備份');
  let blob;
  const startedAt = Date.now();
  try {
    const order = [...S.trip.days.flatMap((_, i) => dayPhotos(i)), ...unassigned(), ...S.photos.filter((p) => p.kind === 'ticket')].filter((p) => !only || only.has(p));
    blob = await exportPack({ trip: S.trip, photos: order, notes: S.notes, progress: S.progress, names: S.names, stations: S.stations }, busy.update);
  } catch (err) { busy.close(); fail(err); return; }
  busy.close();
  const when = new Date(startedAt - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  // Mac 的 Safari 會自動解壓縮 .zip，換副檔名避開
  const name = `trip-backup-${when}.${MAC_SAFARI ? 'trippack' : 'zip'}`;
  const file = new File([blob], name, { type: 'application/zip' });
  const share = IOS && navigator.canShare?.({ files: [file] });
  const done = async () => { await saveSettings({ lastBackup: startedAt }); render(); };
  openDialog('ask', (close) => [
    h('h2', null, `備份好了（${sizeText(blob.size)}）`),
    h('p', null, share ? '按下面的按鈕，選「儲存到檔案」或用 AirDrop 傳到電腦。' : '存好後可以用 AirDrop 或 iCloud 雲碟傳到 iPhone，再從 App 匯入。'),
    S.photos.some((p) => p.kind === 'ticket') || S.notes.length ? h('p', null, '備份沒有加密，裡面有你的票證或註釋，請不要傳給別人。') : null,
    h('div', { class: 'ask-options' },
      h('button', {
        class: 'btn solid', onClick: async () => {
          if (share) {
            try { await navigator.share({ files: [file] }); } catch (err) { if (err.name !== 'AbortError') fail(err); return; }
          } else {
            const url = URL.createObjectURL(blob);
            h('a', { href: url, download: name }).click();
            setTimeout(() => URL.revokeObjectURL(url), 60000);
          }
          close();
          done().catch(fail);
        },
      }, share ? '儲存或分享' : '下載備份'),
      h('button', { class: 'btn', onClick: close }, '取消')),
  ]);
}

/* ========== 第一次開啟 ========== */

function installGuide() {
  return h('section', { class: 'panel' }, h('h3', null, '先加入主畫面'),
    h('ol', { class: 'steps' },
      h('li', null, '點 Safari 的分享按鈕（看不到時先點「⋯」）。'),
      h('li', null, '選「加入主畫面」。如果有「以網頁 App 打開」，保持開啟。'),
      h('li', null, '之後都從主畫面的圖示打開，再匯入行程包。')),
    h('p', { class: 'hint' }, 'Safari 和主畫面 App 的資料是分開的，在這裡匯入的內容不會出現在主畫面 App。'));
}

function renderWelcome() {
  const inSafari = IOS && !INSTALLED;
  return [
    h('div', { class: 'welcome' }, h('h1', null, '旅程'),
      h('p', null, '行程和參考圖只存在這台裝置，不會上傳。')),
    inSafari && installGuide(),
    h('section', { class: 'panel' }, h('h3', null, '匯入行程包'),
      h('p', { class: 'hint' }, IOS ? '先把行程包存到「檔案」，再按下面的按鈕，選「選擇檔案」。' : '選擇行程包，或之前匯出的備份。'),
      h('button', { class: `btn wide ${inSafari ? '' : 'solid'}`, onClick: () => $('packfile').click() }, icon('open'), inSafari ? '仍要在 Safari 匯入' : '選擇行程包')),
  ];
}

/* ========== 畫面骨架 ========== */

const TABS = [['now', '現在', 'now'], ['plan', '行程', 'plan'], ['photos', '照片', 'photos'], ['settings', '設定', 'gear']];

function renderTop() {
  if (!S.trip) return [];
  const contrast = h('button', {
    class: 'icon-btn', 'aria-label': '戶外高對比', 'aria-pressed': String(S.settings.contrast), onClick: () => setContrast(!S.settings.contrast),
  }, icon('sun'));
  if (S.tab === 'settings') return [h('h1', null, '設定'), contrast];
  if (S.tab === 'photos' && S.allPhotos) return [h('h1', null, '全部日期'), contrast];
  const day = S.trip.days[S.day];
  return [
    h('h1', null, shortDate(day.date), h('span', null, `週${weekday(day.date)}`), h('small', null, isToday() ? '今天' : `第 ${S.day + 1} 天`)),
    contrast,
  ];
}

function dayStrip() {
  const today = todayIndex();
  return h('div', { class: 'dock days', role: 'group', 'aria-label': '選擇日期' }, S.trip.days.map((d, i) => h('button', {
    'aria-pressed': String(i === S.day), class: i === today ? 'today' : '', onClick: () => goDay(i),
  }, h('b', null, shortDate(d.date)), h('small', null, weekday(d.date)))));
}

function goDay(i) {
  S.day = i;
  render();
  window.scrollTo(0, 0);
}

function goTab(tab) {
  const same = tab === S.tab;
  S.tab = tab;
  render();
  if (tab === 'plan' && isToday() && !same) document.querySelector('.current')?.scrollIntoView({ block: 'center' });
  else window.scrollTo(0, 0);
}

let stripScroll = null;
function render() {
  const old = document.querySelector('.days');
  if (old) stripScroll = old.scrollLeft;
  lazy.disconnect();
  const page = !S.trip ? renderWelcome
    : { now: renderNow, plan: renderPlan, photos: renderPhotos, settings: renderSettings }[S.tab];
  const put = (id, nodes) => { const el = $(id); el.replaceChildren(); append(el, [nodes]); };
  put('top', renderTop());
  put('view', page());
  document.body.className = `tab-${S.trip ? S.tab : 'welcome'}`;
  const strip = S.trip && (S.tab === 'plan' || (S.tab === 'photos' && !S.allPhotos));
  put('dock', S.trip ? (S.tab === 'now' ? nowDock() : strip ? dayStrip() : []) : []);
  document.body.classList.toggle('has-dock', Boolean($('dock').firstChild));
  put('tabs', S.trip ? TABS.map(([id, label, ic]) => h('button', {
    'aria-current': id === S.tab ? 'page' : null, onClick: () => goTab(id),
  }, icon(ic), label, id === 'settings' && S.update && h('i', { class: 'pip' }))) : []);
  const days = document.querySelector('.days');
  if (days) {
    if (stripScroll !== null) days.scrollLeft = stripScroll;
    const on = days.querySelector('[aria-pressed=true]');
    if (on.offsetLeft < days.scrollLeft || on.offsetLeft + on.offsetWidth > days.scrollLeft + days.clientWidth) {
      days.scrollLeft = on.offsetLeft - (days.clientWidth - on.offsetWidth) / 2;
    }
  }
  S.sheet?.();
}

/* ========== 啟動 ========== */

async function loadAll() {
  const [trip, settings, progress, names, stations, photos, notes] = await Promise.all([
    ...['trip', 'settings', 'progress', 'names', 'stations'].map(store.getKV), store.listPhotos(), store.listNotes(),
  ]);
  Object.assign(S.settings, settings);
  S.progress = progress || {};
  S.names = names || {};
  S.stations = stations || {};
  if (trip) setTrip(trip);
  setPhotos(photos);
  setNotes(notes);
}

let lastDate = null;
function startDay() {
  const { date } = tokyoNow();
  lastDate = date;
  S.day = dayIndexFor(S.trip, date);
  S.tab = todayIndex() >= 0 ? 'now' : 'plan';
}

function watchClock() {
  const tick = () => {
    if (!S.trip || document.visibilityState !== 'visible') return;
    if (tokyoNow().date !== lastDate) { startDay(); render(); return; }
    if (S.tab === 'now') document.getElementById('next-timed')?.replaceWith(nextTimedBox());
  };
  setInterval(tick, 15000);
  document.addEventListener('visibilitychange', tick);
}

async function setupOffline() {
  if (!('serviceWorker' in navigator)) { S.offline = false; return; }
  try {
    // 只有使用者按了更新才重新載入，不打斷正在做的事
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (S.updating) location.reload(); });
    const reg = await navigator.serviceWorker.register('sw.js');
    const offer = (w) => {
      if (w && w.state === 'installed' && navigator.serviceWorker.controller) {
        S.update = w;
        if (!document.querySelector('dialog[open]')) render();
      }
    };
    offer(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => offer(w));
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && navigator.onLine) reg.update().catch(() => {});
    });
    await navigator.serviceWorker.ready;
    S.offline = true;
  } catch (err) {
    console.error(err);
    S.offline = Boolean(navigator.serviceWorker.controller);
  }
  if (S.tab === 'settings') render();
}

$('picker').addEventListener('change', (e) => { if (e.target.files.length && pickTarget) addFiles(e.target.files, pickTarget.placeId, pickTarget.kind); });
$('packfile').addEventListener('change', async (e) => {
  const [file] = e.target.files;
  if (file) await doImport(file);
  e.target.value = '';
});
// 拖到空白處時不要讓瀏覽器直接打開圖片
for (const type of ['dragover', 'drop']) window.addEventListener(type, (e) => e.preventDefault());

try {
  await loadAll();
  document.documentElement.classList.toggle('contrast', S.settings.contrast);
  if (S.trip) startDay();
  render();
  watchClock();
} catch (err) {
  $('view').replaceChildren(h('div', { class: 'empty' }, h('h2', null, '資料打不開'),
    h('p', null, `${err?.message || err}`), h('button', { class: 'btn solid', onClick: () => location.reload() }, '重新載入')));
}
setupOffline();
