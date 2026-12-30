import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../js/trip.js';
import { ZipWriter, openZip, crc32 } from '../js/zip.js';
import { planImport, noteOf } from '../js/pack.js';
import * as M from '../js/mymap.js';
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

test('Yahoo：每一串電車只取頭尾，單獨一站不猜', () => {
  const { blocks } = T.buildBlocks(trip().days[0]);
  const rides = (b) => T.trainRides(b).map((r) => `${r.from.id}>${r.to.id}`);
  assert.deepEqual(rides(blocks[0]), ['a1>a2']); // 後面接的巴士不算
  assert.deepEqual(rides(blocks[3]), []); // 纜車
  const n = (id, kind = 'train') => ({ id, kind, name: id });
  assert.deepEqual(rides({ nodes: [n('x'), n('y'), n('z'), n('b', 'bus'), n('p'), n('q')] }), ['x>z', 'p>q']);
  assert.deepEqual(rides({ nodes: [n('x')] }), []);
  assert.deepEqual(rides({ nodes: [n('x')], to: n('y') }), ['x>y']);
  assert.deepEqual(rides({ nodes: [n('y')], from: n('x') }), ['x>y']);
  assert.equal(new URL(T.yahooLink('甲', '乙(丙県)')).searchParams.get('to'), '乙(丙県)');
  assert.deepEqual([...new URL(T.yahooLink('甲', '乙')).searchParams.keys()], ['from', 'to']);
});

test('連結只收安全的網址，也能從分享文字取出', () => {
  assert.equal(T.cleanUrl('example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.equal(T.cleanUrl('看這個 https://example.com/x 很好'), 'https://example.com/x');
  assert.equal(T.cleanUrl('tel:+81312345678'), 'tel:+81312345678');
  for (const bad of ['', '沒有網址', 'javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'abc']) assert.equal(T.cleanUrl(bad), null, bad);
  assert.equal(noteOf({ id: 1, placeId: 'a', type: 'link', url: 'javascript:alert(1)' }), null);
  assert.equal(noteOf({ id: 1, placeId: 'a', type: 'text', text: 'hi', extra: 1 }).text, 'hi');
});

const mark = (name, icon, lat = 10, lng = 20) => ({ name, style: `#icon-${icon}-nodesc`, at: `\n ${lng},${lat},0 ` });
const folders = (extra = []) => [
  { name: '1/6', marks: [mark('庚', '1899-0288D1', 11)] },
  { name: '1/5', marks: [mark('甲站 (8:05)', '1718-000000', 10), mark('丁食堂（12:00前）', '1577-F9A825', 10.01), mark('戊社（備註）', '1899-BDBDBD', 10.02), ...extra] },
  { name: '雜記', marks: [] },
];

test('讀地圖：圖標、時間、備案、略過不是日期的圖層', () => {
  const { days, skipped } = M.buildDays(folders([mark('渡船', '9999-000000', 10.03)]), 2001);
  assert.deepEqual(days.map((d) => d.date), ['2001-01-05', '2001-01-06']);
  assert.deepEqual(days[0].items, [
    { name: '甲站', kind: 'train', lat: 10, lng: 20, time: '08:05' },
    { name: '丁食堂', kind: 'food', lat: 10.01, lng: 20, time: '12:00', timeNote: '前' },
    { name: '戊社（備註）', kind: 'place', lat: 10.02, lng: 20, backup: true },
    { name: '渡船', kind: 'ride', lat: 10.03, lng: 20 },
  ]);
  assert.deepEqual(skipped, ['雜記']);
  assert.throws(() => M.buildDays([{ name: '雜記', marks: [] }], 2001), /沒有以日期命名/);
  assert.throws(() => M.buildDays([...folders(), folders()[0]], 2001), /兩個圖層/);
});

test('更新行程：改名、改時間、移動、換日都認得出是同一個地點', async () => {
  const old = await M.assignIds(M.buildDays(folders(), 2001).days, []);
  const id = Object.fromEntries(old.flatMap((d) => d.items.map((i) => [i.name, i.id])));
  assert.equal(new Set(Object.values(id)).size, 4);
  const next = [
    { name: '1/5', marks: [mark('新店', '1899-0288D1', 10.5), mark('丁食堂 本店(12:30)', '1577-F9A825', 10.01), mark('甲站(8:05)', '1718-000000', 10.001)] },
    { name: '1/6', marks: [mark('戊社（備註）', '1899-0288D1', 10.02), mark('庚', '1899-0288D1', 11)] },
  ];
  const now = await M.assignIds(M.buildDays(next, 2001).days, old);
  const got = Object.fromEntries(now.flatMap((d) => d.items.map((i) => [i.name, i.id])));
  assert.equal(got['丁食堂 本店'], id['丁食堂']);
  assert.equal(got['甲站'], id['甲站']);
  assert.equal(got['戊社（備註）'], id['戊社（備註）']);
  assert.ok(!Object.values(id).includes(got['新店']));

  const diff = M.diffDays(old, now, (i) => (i.backup ? '備案' : i.kind));
  assert.deepEqual(diff[0].added.map((i) => i.name), ['新店']);
  const what = Object.fromEntries(diff.flatMap((d) => d.changed.map((c) => [c.item.name, c.what.join('|')])));
  assert.match(what['丁食堂 本店'], /原名「丁食堂」\|時間 12:00前 → 12:30/);
  assert.match(what['戊社（備註）'], /備案 → place\|從 1\/5 移過來/);
  assert.match(Object.values(what).join(), /順序調整/);
  assert.deepEqual(M.diffDays(old, structuredClone(old), () => ''), []);
});

test('目前位置的地點被刪掉時，往後找下一個', () => {
  const day = (...ids) => [{ date: 'd', items: ids.map((id) => ({ id })) }];
  assert.deepEqual(M.remapProgress({ d: 'b' }, day('a', 'b', 'c'), day('a', 'c')), { d: 'c' });
  assert.deepEqual(M.remapProgress({ d: 'c' }, day('a', 'b', 'c'), day('a')), {});
  assert.deepEqual(M.remapProgress({ d: 'end' }, day('a'), day('b')), { d: 'end' });
});

test('兩台裝置各自更新後，編號可以對齊', async () => {
  const base = await M.assignIds(M.buildDays(folders(), 2001).days, []);
  const mid = await M.assignIds(M.buildDays(folders([mark('新點', '1899-0288D1', 12)]), 2001).days, base);
  const renamed = folders([mark('新點 改名', '1899-0288D1', 12)]);
  const phone = await M.assignIds(M.buildDays(renamed, 2001).days, mid); // 更新兩次
  const mac = await M.assignIds(M.buildDays(renamed, 2001).days, base); // 只更新一次
  const last = (d) => d[0].items[3].id;
  assert.notEqual(last(phone), last(mac));
  assert.deepEqual([...M.alignIds(mac, phone)], [[last(mac), last(phone)]]);
});
