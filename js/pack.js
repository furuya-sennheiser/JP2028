// 行程包／備份：同一種 ZIP。trip.json＝行程，photos.json＝照片、票證、註釋的清單，其餘是圖檔。
// 匯入只會增加或更新，不會刪除手機上的任何內容。

import { openZip, ZipWriter } from './zip.js';
import { validateTrip, cleanUrl, shortDate } from './trip.js';
import { alignIds, diffDays, remapProgress } from './mymap.js';
import * as store from './store.js';

const safe = (s) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim().slice(0, 60);
const str = (s, max = 5000) => (typeof s === 'string' ? s.slice(0, max) : '');

/**
 * 決定每一筆（照片、票證、註釋）要新增、更新還是略過。
 * - 已經有的：備份裡的紀錄比較新才更新。
 * - 以前刪掉的：預設不放回來，由使用者決定。
 */
export function planImport({ incoming, local, deleted, isBackup }) {
  const dupKey = (p) => `${p.placeId}|${p.kind || ''}|${p.src}`;
  const byId = new Map(local.map((p) => [p.id, p]));
  const bySrc = new Set(local.filter((p) => p.src).map(dupKey));
  const gone = new Set(deleted);
  const plan = { add: [], update: [], same: 0, skippedDeleted: [] };
  for (const p of incoming) {
    const mine = byId.get(p.id);
    if (mine) {
      if (isBackup && (p.updatedAt || 0) > (mine.updatedAt || 0)) plan.update.push({ ...mine, ...editable(p) });
      else plan.same++;
    } else if (p.src && bySrc.has(dupKey(p))) plan.same++;
    else if (gone.has(p.id)) plan.skippedDeleted.push(p);
    else plan.add.push(p);
  }
  return plan;
}

const editable = (p) => Object.fromEntries(['placeId', 'order', 'note', 'shot', 'text', 'url', 'label', 'updatedAt']
  .filter((k) => p[k] !== undefined).map((k) => [k, p[k]]));

const photoOf = (p) => ({
  id: String(p.id), placeId: String(p.placeId), order: Number(p.order) || 0,
  w: Number(p.w), h: Number(p.h), src: str(p.src), note: str(p.note), shot: Boolean(p.shot),
  addedAt: Number(p.addedAt) || Date.now(), updatedAt: Number(p.updatedAt) || 0,
  ...(p.kind === 'ticket' && { kind: 'ticket' }),
});

/** 檔案可能被改過，連結要重新檢查；不合格的整筆略過。 */
export function noteOf(n) {
  const base = {
    id: String(n.id), placeId: String(n.placeId), type: n.type === 'link' ? 'link' : 'text', order: Number(n.order) || 0,
    addedAt: Number(n.addedAt) || Date.now(), updatedAt: Number(n.updatedAt) || 0,
  };
  if (base.type === 'text') return str(n.text).trim() ? { ...base, text: str(n.text) } : null;
  const url = cleanUrl(n.url);
  return url ? { ...base, url, label: str(n.label, 200) } : null;
}

async function copyPhotos(zip, list, onProgress) {
  const BATCH = 6;
  for (let i = 0; i < list.length; i += BATCH) {
    const rows = await Promise.all(list.slice(i, i + BATCH).map(async (p) => ({
      meta: photoOf(p), full: await zip.read(p.file), thumb: await zip.read(p.thumb),
    })));
    await store.putPhotos(rows);
    onProgress?.(Math.min(i + BATCH, list.length), list.length);
  }
}

/** 換上新行程：記下被移除的地點名稱，並修正目前走到的位置。 */
export async function replaceTrip(oldTrip, trip) {
  if (oldTrip) {
    const keep = new Set(trip.days.flatMap((d) => d.items.map((i) => i.id)));
    const names = (await store.getKV('names')) || {};
    for (const d of oldTrip.days) for (const i of d.items) if (!keep.has(i.id)) names[i.id] = `${shortDate(d.date)} ${i.name}`;
    await store.setKV('names', names);
    const progress = await store.getKV('progress');
    if (progress) await store.setKV('progress', remapProgress(progress, oldTrip.days, trip.days));
  }
  await store.setKV('trip', trip);
}

/** 兩邊都有的設定，逐項留較新的。 */
function newer(mine = {}, theirs = {}) {
  const out = { ...mine };
  for (const [k, v] of Object.entries(theirs)) {
    if (v && typeof v.name === 'string' && (v.updatedAt || 0) > (out[k]?.updatedAt || 0)) out[k] = { name: str(v.name, 60), updatedAt: Number(v.updatedAt) };
  }
  return out;
}

export async function importPack(file, onProgress) {
  const zip = await openZip(file);
  const trip = validateTrip(await zip.json('trip.json'));
  const index = { photos: [], notes: [], ...(zip.has('photos.json') ? await zip.json('photos.json') : {}) };
  const isBackup = index.kind === 'backup';

  const oldTrip = await store.getKV('trip');
  if (oldTrip) {
    const ids = alignIds(trip.days, oldTrip.days);
    const local = (id) => ids.get(id) || id;
    for (const d of trip.days) for (const i of d.items) i.id = local(i.id);
    for (const p of [...index.photos, ...index.notes]) p.placeId = local(p.placeId);
    for (const [date, id] of Object.entries(index.progress || {})) index.progress[date] = local(id);
  }
  // 舊備份不該把比較新的行程蓋掉
  const keepOwn = Boolean(oldTrip && oldTrip.generatedAt > trip.generatedAt);
  const deleted = await store.listDeleted();
  const photos = planImport({ incoming: index.photos, local: await store.listPhotos(), deleted, isBackup });
  const notes = planImport({ incoming: index.notes.map(noteOf).filter(Boolean), local: await store.listNotes(), deleted, isBackup });

  if (!keepOwn) await replaceTrip(oldTrip, trip);
  if (index.progress && !(await store.getKV('progress'))) await store.setKV('progress', index.progress);
  if (index.names) await store.setKV('names', { ...index.names, ...(await store.getKV('names')) });
  if (index.stations) await store.setKV('stations', newer(await store.getKV('stations'), index.stations));
  if (photos.update.length) await store.putMetas(photos.update);
  await store.putNotes([...notes.add, ...notes.update]);
  await copyPhotos(zip, photos.add, onProgress);

  const changes = oldTrip && !keepOwn ? diffDays(oldTrip.days, trip.days, (i) => i.kind) : null;
  const sum = (key) => changes.reduce((n, d) => n + d[key].length, 0);
  return {
    first: !oldTrip,
    keptOwnTrip: keepOwn,
    trip: changes && { added: sum('added'), removed: sum('removed'), changed: sum('changed') },
    photos: { added: photos.add.length, updated: photos.update.length, same: photos.same },
    notes: { added: notes.add.length, updated: notes.update.length },
    skippedDeleted: photos.skippedDeleted.length + notes.skippedDeleted.length,
    restoreDeleted: async () => {
      await store.putNotes(notes.skippedDeleted);
      await copyPhotos(zip, photos.skippedDeleted, onProgress);
    },
  };
}

export async function exportPack({ trip, photos, notes = [], ...extra }, onProgress) {
  const zip = new ZipWriter();
  zip.add('trip.json', JSON.stringify(trip));
  const where = new Map(trip.days.flatMap((d) => d.items.map((it, i) => [
    it.id, `${d.date.slice(5)}/${String(i + 1).padStart(2, '0')} ${safe(it.name)}`,
  ])));
  const counters = new Map();
  const rows = [];
  let done = 0;
  for (const p of photos) {
    const dir = `${p.kind === 'ticket' ? '票證' : '照片'}/${where.get(p.placeId) || '未分類'}`;
    const n = (counters.get(dir) || 0) + 1;
    counters.set(dir, n);
    const row = { ...p, file: `${dir}/${n}.jpg`, thumb: `thumbs/${p.id}.jpg` };
    const [full, thumb] = await Promise.all([store.getFull(p.id), store.getThumb(p.id)]);
    if (!full || !thumb) throw new Error('有照片讀不到，備份沒有完成');
    zip.add(row.file, full);
    zip.add(row.thumb, thumb);
    rows.push(row);
    onProgress?.(++done, photos.length);
  }
  // extra：progress、names、stations
  zip.add('photos.json', JSON.stringify({ kind: 'backup', exportedAt: Date.now(), ...extra, photos: rows, notes }));
  return zip.finish();
}
