// 行程包／備份：同一種 ZIP。trip.json＝行程，photos.json＝照片清單，其餘是圖檔。
// 匯入只會增加或更新，不會刪除手機上的任何照片。

import { openZip, ZipWriter } from './zip.js';
import { validateTrip, diffTrips } from './trip.js';
import * as store from './store.js';

const safe = (s) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim().slice(0, 60);

/**
 * 決定每張照片要新增、更新資訊還是略過。
 * - 已經有的照片：備份裡的紀錄比較新才更新（備註、已拍、位置）。
 * - 以前刪掉的照片：預設不放回來，由使用者決定。
 */
export function planImport({ incoming, local, deleted, isBackup }) {
  const byId = new Map(local.map((p) => [p.id, p]));
  const bySrc = new Set(local.filter((p) => p.src).map((p) => `${p.placeId}|${p.src}`));
  const gone = new Set(deleted);
  const plan = { add: [], update: [], same: 0, skippedDeleted: [] };
  for (const p of incoming) {
    const mine = byId.get(p.id);
    if (mine) {
      if (isBackup && (p.updatedAt || 0) > (mine.updatedAt || 0)) plan.update.push({ ...mine, ...pick(p) });
      else plan.same++;
    } else if (p.src && bySrc.has(`${p.placeId}|${p.src}`)) {
      plan.same++;
    } else if (gone.has(p.id)) {
      plan.skippedDeleted.push(p);
    } else {
      plan.add.push(p);
    }
  }
  return plan;
}

const pick = ({ placeId, order, note, shot, updatedAt }) => ({ placeId, order, note, shot, updatedAt });

const metaOf = (p) => ({
  id: String(p.id), placeId: String(p.placeId), order: Number(p.order) || 0,
  w: Number(p.w), h: Number(p.h), src: p.src || '', note: p.note || '', shot: Boolean(p.shot),
  addedAt: Number(p.addedAt) || Date.now(), updatedAt: Number(p.updatedAt) || 0,
});

async function copyPhotos(zip, list, onProgress) {
  const BATCH = 6;
  for (let i = 0; i < list.length; i += BATCH) {
    const rows = await Promise.all(list.slice(i, i + BATCH).map(async (p) => ({
      meta: metaOf(p), full: await zip.read(p.file), thumb: await zip.read(p.thumb),
    })));
    await store.putPhotos(rows);
    onProgress?.(Math.min(i + BATCH, list.length), list.length);
  }
}

export async function importPack(file, onProgress) {
  const zip = await openZip(file);
  const trip = validateTrip(await zip.json('trip.json'));
  const index = zip.has('photos.json') ? await zip.json('photos.json') : { photos: [] };
  const isBackup = index.kind === 'backup';

  const oldTrip = await store.getKV('trip');
  // 舊備份不該把比較新的行程蓋掉
  const keepOwn = Boolean(oldTrip && oldTrip.generatedAt > trip.generatedAt);
  const plan = planImport({
    incoming: index.photos, local: await store.listPhotos(), deleted: await store.listDeleted(), isBackup,
  });

  if (!keepOwn) await store.setKV('trip', trip);
  if (index.progress && !(await store.getKV('progress'))) await store.setKV('progress', index.progress);
  if (plan.update.length) await store.putMetas(plan.update);
  await copyPhotos(zip, plan.add, onProgress);

  return {
    keptOwnTrip: keepOwn,
    trip: oldTrip && !keepOwn ? diffTrips(oldTrip, trip) : null,
    first: !oldTrip,
    added: plan.add.length,
    updated: plan.update.length,
    same: plan.same,
    skippedDeleted: plan.skippedDeleted.length,
    restoreDeleted: () => copyPhotos(zip, plan.skippedDeleted, onProgress),
  };
}

export async function exportPack({ trip, photos, progress }, onProgress) {
  const zip = new ZipWriter();
  zip.add('trip.json', JSON.stringify(trip));
  const where = new Map(trip.days.flatMap((d) => d.items.map((it, i) => [
    it.id, `照片/${d.date.slice(5)}/${String(i + 1).padStart(2, '0')} ${safe(it.name)}`,
  ])));
  const counters = new Map();
  const rows = [];
  let done = 0;
  for (const p of photos) {
    const dir = where.get(p.placeId) || '照片/未分類';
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
  zip.add('photos.json', JSON.stringify({ kind: 'backup', exportedAt: Date.now(), progress, photos: rows }));
  return zip.finish();
}
