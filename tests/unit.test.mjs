import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../js/trip.js';
import { ZipWriter, openZip, crc32 } from '../js/zip.js';
import { planImport } from '../js/pack.js';
import { findBars } from '../js/image.js';
import { trip } from './fixture.mjs';

test('連續的交通節點合併成一段，備案另外列', () => {
  const { blocks, backups } = T.buildBlocks(trip().days[0]);
  assert.deepEqual(blocks.map((b) => (b.type === 'transit' ? b.nodes.map((x) => x.id).join('>') : b.id)), ['a1>a2>a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9']);
  assert.deepEqual(backups.map((b) => b.id), ['a10']);
});

test('中途停留的單一節點互相標示起訖，順序不變', () => {
  const { blocks } = T.buildBlocks(trip().days[0]);
  assert.equal(blocks[3].to.id, 'a8');
  assert.equal(blocks[5].from.id, 'a6');
  assert.equal(T.blockTitle(blocks[3]), '山麓 → 山頂');
  assert.equal(T.blockTitle(blocks[0]), '甲站 → 乙巴士站');
});

test('只有頭尾都有時間才顯示車程', () => {
  const { blocks } = T.buildBlocks(trip().days[0]);
  assert.equal(T.transitSpan(blocks[0]).minutes, 70);
  assert.equal(T.transitSpan(blocks[3]), null);
  assert.equal(T.formatDuration(70), '1 小時 10 分');
});

test('下一個固定時間與推測位置', () => {
  const { blocks } = T.buildBlocks(trip().days[0]);
  assert.deepEqual([T.nextTimed(blocks, 0, 500).item.id, T.nextTimed(blocks, 0, 500).minutes], ['a2', 10]);
  assert.equal(T.nextTimed(blocks, 1, 500).item.id, 'a5');
  assert.equal(T.nextTimed(blocks, 0, 1400), null);
  assert.equal(T.suggestPointer(blocks, 0, 560), 1);
  assert.equal(T.suggestPointer(blocks, 0, 500), null);
});

test('日期用日本時間計算', () => {
  assert.deepEqual(T.tokyoNow(new Date('2001-01-04T15:30:00Z')), { date: '2001-01-05', minutes: 30 });
  const t = trip();
  assert.equal(T.dayIndexFor(t, '2001-01-06'), 1);
  assert.equal(T.dayIndexFor(t, '2000-12-01'), 0);
  assert.equal(T.dayIndexFor(t, '2001-02-01'), 1);
  assert.equal(T.weekday('2001-01-05'), '五');
  assert.equal(T.daysUntil('2000-12-30', '2001-01-05'), 6);
});

test('地圖連結', () => {
  const p = { lat: 1.5, lng: 2.5 };
  assert.equal(T.mapLink(p), 'https://www.google.com/maps/search/?api=1&query=1.5%2C2.5');
  assert.match(T.routeLink(p, { from: { lat: 3, lng: 4 }, travel: 'transit' }), /origin=3%2C4&destination=1\.5%2C2\.5&travelmode=transit$/);
  assert.equal(T.routeLink(p, { mode: 'app' }), 'comgooglemaps://?daddr=1.5,2.5');
});

test('壞掉或太新的行程包會被拒絕', () => {
  assert.throws(() => T.validateTrip({}), /不是行程包/);
  assert.throws(() => T.validateTrip(trip({ schema: 2 })), /更新 App/);
  const dup = trip(); dup.days[1].items[0].id = 'a1';
  assert.throws(() => T.validateTrip(dup), /重複/);
});

test('ZIP 寫出後可以讀回，含中文檔名', async () => {
  const w = new ZipWriter();
  w.add('trip.json', '{"x":1}');
  w.add('照片/ガ橋/1.jpg', new Uint8Array([1, 2, 3]));
  const z = await openZip(w.finish());
  assert.deepEqual(await z.json('trip.json'), { x: 1 });
  assert.deepEqual([...new Uint8Array(await z.read('照片/ガ橋/1.jpg'))], [1, 2, 3]);
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('被截斷或改壞的檔案會報錯', async () => {
  const w = new ZipWriter();
  w.add('trip.json', '{"x":1}');
  const blob = w.finish();
  await assert.rejects(openZip(blob.slice(0, blob.size - 30)), /不完整|不是行程包/);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  bytes[30 + 'trip.json'.length] ^= 1;
  await assert.rejects((await openZip(new Blob([bytes]))).read('trip.json'), /損壞/);
});

test('匯入計畫：不重複、不蓋掉較新的紀錄、不復活刪掉的照片', () => {
  const local = [{ id: 'x', placeId: 'a4', src: 's1', updatedAt: 50, shot: true }];
  const incoming = [
    { id: 'x', placeId: 'a4', src: 's1', updatedAt: 40, shot: false },
    { id: 'y', placeId: 'a4', src: 's1', updatedAt: 0 },
    { id: 'z', placeId: 'a4', src: 's2', updatedAt: 0 },
    { id: 'g', placeId: 'a4', src: 's3', updatedAt: 0 },
  ];
  const plan = planImport({ incoming, local, deleted: ['g'], isBackup: true });
  assert.deepEqual([plan.add.map((p) => p.id), plan.update.length, plan.same, plan.skippedDeleted.map((p) => p.id)], [['z'], 0, 2, ['g']]);
  incoming[0].updatedAt = 60;
  assert.equal(planImport({ incoming, local, deleted: [], isBackup: true }).update[0].shot, false);
  assert.equal(planImport({ incoming, local, deleted: [], isBackup: false }).update.length, 0);
});

test('黑邊偵測：對稱黑邊會裁，暗的畫面內容不裁', () => {
  const W = 200; const H = 100;
  const make = (paint) => {
    const d = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) d.set(paint(x, y), (y * W + x) * 4);
    return findBars(d, W, H);
  };
  assert.deepEqual(make((x) => (x < 20 || x >= 180 ? [0, 0, 0, 255] : [90, 90, 90, 255])), { left: 22, right: 22, top: 0, bottom: 0 });
  assert.deepEqual(make((x) => (x < 50 ? [5, 5, 5, 255] : [90, 90, 90, 255])), { left: 0, right: 0, top: 0, bottom: 0 });
  assert.deepEqual(make(() => [10, 12, 30, 255]), { left: 0, right: 0, top: 0, bottom: 0 });
});
