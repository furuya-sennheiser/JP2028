// 用模擬的 iPhone 15 Pro 走一遍主要流程。需要 Playwright：node tests/e2e.mjs [截圖資料夾]
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { trip, kml } from './fixture.mjs';

const { chromium, devices } = createRequire(import.meta.url)('playwright');
const root = fileURLToPath(new URL('..', import.meta.url));
const shots = process.argv[2];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

let swSuffix = '';
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname.replace(/^\/app\//, '/');
  try {
    let body = await readFile(join(root, path === '/' ? 'index.html' : path));
    if (path === '/sw.js' && swSuffix) body = body.toString().replace(/VERSION = '/, `VERSION = '${swSuffix}`);
    res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'text/html' }).end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, r));
const URL_ = `http://localhost:${server.address().port}/app/`;

const browser = await chromium.launch();
const { defaultBrowserType, ...iphone } = devices['iPhone 15 Pro'];
const errors = [];
async function open(now = '2001-01-05T08:20:00+09:00', before) {
  const ctx = await browser.newContext({ ...iphone, viewport: { width: 393, height: 852 }, locale: 'zh-TW', timezoneId: 'Asia/Taipei', acceptDownloads: true });
  ctx.setDefaultTimeout(5000);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.clock.setSystemTime(new Date(now));
  if (before) await before(page);
  await page.goto(URL_);
  await page.waitForSelector('#view > *');
  return page;
}
const snap = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };
/** 取景模式的畫面有沒有偏掉 */
const stageAt = (page) => page.evaluate(() => { const r = document.querySelector('.v-stage').getBoundingClientRect(); return [r.x, r.y]; });
const step = (name) => console.log('✓', name);
const tab = (page, n) => page.click(`#tabs button:nth-child(${n})`);
const text = (page, sel) => page.locator(sel).first().innerText();
/** 等到文字符合為止；逾時就用最後看到的內容報錯。 */
const see = async (page, sel, re) => {
  for (let i = 0; i < 40; i++) {
    if (re.test(await page.locator(sel).first().innerText({ timeout: 100 }).catch(() => ''))) return;
    await page.waitForTimeout(50);
  }
  assert.match(await text(page, sel).catch(() => `找不到 ${sel}`), re);
};
const importFile = async (page, file) => {
  await page.setInputFiles('#packfile', file);
  await page.waitForSelector('dialog.ask .ask-options');
  const msg = await text(page, 'dialog.ask');
  return msg;
};
const pickOption = (page, label) => page.locator('dialog[open]').last().getByRole('button', { name: label, exact: true }).click();
const dismiss = (page) => page.click('dialog.ask .ask-options button:first-child');

try {
  let page = await open();

  // 在頁面裡做出測試用的圖和行程包
  const made = await page.evaluate(async (t) => {
    const { ZipWriter } = await import('./js/zip.js');
    const draw = async (color, bars, type = 'image/jpeg') => {
      const c = document.createElement('canvas'); c.width = 1000; c.height = 460;
      const x = c.getContext('2d');
      x.fillRect(0, 0, 1000, 460); x.fillStyle = color; x.fillRect(bars, 0, 1000 - bars * 2, 460);
      return new Uint8Array(await (await new Promise((r) => c.toBlob(r, type, 0.8))).arrayBuffer());
    };
    const b64 = (u) => { let s = ''; for (const b of u) s += String.fromCharCode(b); return btoa(s); };
    const pack = async (tr, photos) => {
      const z = new ZipWriter(); z.add('trip.json', JSON.stringify(tr)); z.add('photos.json', JSON.stringify({ kind: 'trip', photos }));
      for (const p of photos) { const j = await draw(p.color, 0); z.add(p.file, j); z.add(p.thumb, j); }
      return b64(new Uint8Array(await z.finish().arrayBuffer()));
    };
    const ph = (id, placeId, order, color) => ({ id, placeId, order, color, w: 1000, h: 460, src: id, note: '', shot: false, addedAt: 1, updatedAt: 0, file: `照片/${id}.jpg`, thumb: `thumbs/${id}.jpg` });
    const photos = [ph('m-1', 'a4', 0, '#c33'), ph('m-2', 'a4', 1, '#3c3'), ph('m-3', 'a9', 0, '#33c')];
    const t2 = structuredClone(t); t2.generatedAt = 2000; t2.days[0].items = t2.days[0].items.filter((i) => i.id !== 'a9');
    return { v1: await pack(t, photos), v2: await pack(t2, photos), up1: b64(await draw('#aa7', 90, 'image/png')), up2: b64(await draw('#7aa', 0, 'image/png')) };
  }, trip());
  const file = (name, b64, mimeType) => ({ name, mimeType, buffer: Buffer.from(b64, 'base64') });
  const pack = (b64) => file('pack.zip', b64, 'application/zip');

  await see(page, '#view', /先加入主畫面/);
  assert.match(await importFile(page, file('x.zip', 'AAAA', 'application/zip')), /沒有完成/);
  await dismiss(page);
  assert.match(await importFile(page, pack(made.v1)), /照片新增 3 張/);
  await dismiss(page);
  step('壞檔會被拒絕，正常行程包可匯入');

  await see(page, '#top', /1\/5/);
  await see(page, '#next-timed', /08:30[\s\S]*還有 10 分/);
  await snap(page, 'now-transit');
  await page.click('.dock .solid');
  await see(page, '.now-card', /丙湖/);
  assert.equal(await page.locator('.now-card figure').count(), 2);
  await snap(page, 'now-stop');
  step('現在頁：固定時間倒數、完成後換下一站');

  await page.setInputFiles('#picker', []);
  await page.locator('.now-card .btn', { hasText: '加照片' }).click();
  await page.setInputFiles('#picker', [file('1.png', made.up1, 'image/png'), file('2.png', made.up2, 'image/png'), file('1b.png', made.up1, 'image/png')]);
  await page.waitForFunction(() => document.querySelectorAll('.now-card figure').length === 4);
  const sizes = await page.evaluate(async () => (await (await import('./js/store.js')).listPhotos()).filter((p) => !p.id.startsWith('m-')).map((p) => p.w));
  assert.deepEqual(sizes.sort((a, b) => a - b), [816, 1000]);
  await see(page, '#toast', /已加入 2 張，1 張重複/);
  step('一次上傳多張、自動裁黑邊、略過重複');

  // 取景模式：滑到最後一張後接到下一個地點
  await page.locator('.now-card .full').nth(0).click();
  await page.waitForSelector('.viewer');
  await see(page, '.v-title', /丙湖[\s\S]*1 \/ 4/);
  assert.deepEqual(await stageAt(page), [0, 0]);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  const swipe = async (from, to) => {
    await touch('touchStart', [from]);
    for (let i = 1; i <= 5; i++) await touch('touchMove', [[from[0] + ((to[0] - from[0]) * i) / 5, from[1] + ((to[1] - from[1]) * i) / 5]]);
    await touch('touchEnd', []);
    await page.waitForTimeout(320);
  };
  await swipe([330, 420], [60, 420]);
  await see(page, '.v-title', /2 \/ 4/);
  await page.click('.v-shot');
  await see(page, '.v-shot', /已拍/);
  assert.deepEqual(await stageAt(page), [0, 0]);
  await snap(page, 'viewer');
  await page.keyboard.press('ArrowRight'); await page.waitForTimeout(300);
  await page.keyboard.press('ArrowRight'); await page.waitForTimeout(300);
  await swipe([330, 420], [60, 420]);
  await see(page, '.v-title', /山頂[\s\S]*1 \/ 1/);
  assert.ok(await page.locator('.v-flash').isVisible());
  step('取景模式：左右滑、標記已拍、接到下一個地點');

  // 雙指放大、轉成橫向後的滑動方向、下滑關閉
  await touch('touchStart', [[180, 400], [210, 430]]);
  await touch('touchMove', [[120, 340], [270, 490]]);
  await touch('touchEnd', []);
  assert.ok(await page.locator('.v-inner.zoomed').count());
  for (let i = 0; i < 2; i++) { await touch('touchStart', [[200, 420]]); await touch('touchEnd', []); await page.waitForTimeout(60); }
  assert.equal(await page.locator('.v-inner.zoomed').count(), 0);
  await page.click('.v-btn[aria-label^="旋轉"]');
  await snap(page, 'viewer-rotated');
  await swipe([200, 250], [200, 600]); // 轉橫後，畫面內的「往右滑」是螢幕上的往下
  await see(page, '.v-title', /丙湖[\s\S]*4 \/ 4/);
  await page.click('.v-btn[aria-label^="旋轉"]');
  await swipe([200, 300], [200, 650]);
  await page.waitForSelector('.viewer', { state: 'detached' });
  step('雙指放大、點兩下還原、橫向模式、下滑關閉');

  // 備註、排序、刪除
  await tab(page, 3);
  await page.locator('.album .thumb').nth(0).click();
  await page.click('.v-btn[aria-label="更多"]');
  await pickOption(page, '加上備註');
  await page.fill('dialog.ask textarea', '從橋頭往北');
  await pickOption(page, '儲存備註');
  await see(page, '.v-note', /從橋頭往北/);
  await page.click('.v-btn[aria-label="更多"]'); await pickOption(page, '往後移');
  await see(page, '.v-title', /2 \/ 4/);
  await page.click('.v-close');
  await page.locator('.album .thumb').nth(0).click(); // 現在第一張是 m-2
  await page.click('.v-btn[aria-label="更多"]'); await pickOption(page, '刪除');
  await page.waitForSelector('text=刪除這張參考圖');
  await pickOption(page, '刪除');
  await page.waitForTimeout(100);
  await see(page, '.v-title', /1 \/ 3/);
  await page.click('.v-close');
  await snap(page, 'photos');
  step('備註、排序、刪除');

  // 更新行程：地點被移除時照片進未分類，刪掉的照片不會自己回來
  await tab(page, 4);
  const msg = await importFile(page, pack(made.v2));
  assert.match(msg, /移除 1 個/); assert.match(msg, /1 項內容的地點已不在行程/); assert.match(msg, /1 項是你之前刪掉的/);
  await dismiss(page);
  await tab(page, 3);
  await see(page, '.album', /未分類[\s\S]*參考圖（1 張）/);
  await page.locator('.album .thumb').nth(0).click();
  await page.click('.v-btn[aria-label="更多"]'); await pickOption(page, '移到其他地點');
  await page.fill('input[type=search]', '橋'); await page.click('.pick');
  await page.waitForSelector('.viewer', { state: 'detached' });
  assert.equal(await page.locator('.album-name', { hasText: '未分類' }).count(), 0);
  step('更新行程後照片保留、可重新歸類');

  // 註釋、連結、票證
  await tab(page, 2);
  const sheetBtn = (name) => page.locator('dialog.sheet').getByRole('button', { name, exact: true });
  await page.locator('.sign .node', { hasText: '甲站' }).click();
  await sheetBtn('加註釋').click();
  await pickOption(page, '儲存');
  await see(page, '.problem', /還沒有輸入/);
  await page.fill('dialog.ask textarea', '3 號月台\n時刻表 https://example.com/t');
  await pickOption(page, '儲存');
  await sheetBtn('加連結').click();
  await page.fill('dialog.ask input[aria-label=網址]', 'javascript:alert(1)');
  await pickOption(page, '儲存');
  await see(page, '.problem', /不是可以開啟的網址/);
  await page.fill('dialog.ask input[aria-label=網址]', '訂位 https://example.com/booking?id=1');
  await page.fill('dialog.ask input[aria-label=顯示名稱]', '訂位紀錄');
  await pickOption(page, '儲存');
  await sheetBtn('加票證截圖').click();
  await page.setInputFiles('#picker', [file('t.png', made.up1, 'image/png')]);
  await page.waitForSelector('dialog.sheet .thumb img[src]');
  await snap(page, 'sheet-transit');
  await page.click('dialog.sheet .sheet-head .icon-btn');
  assert.equal(await page.locator('.sign .inline-link').getAttribute('href'), 'https://example.com/t');
  assert.equal(await page.locator('.sign a.chip', { hasText: '訂位紀錄' }).getAttribute('href'), 'https://example.com/booking?id=1');
  await snap(page, 'plan-extras');
  await page.locator('.sign .chip', { hasText: '票證' }).click();
  await see(page, '.v-title', /甲站/);
  assert.deepEqual(await stageAt(page), [0, 0]);
  assert.equal(await page.locator('.v-shot').isVisible(), false);
  assert.equal(await page.evaluate(async () => (await (await import('./js/store.js')).listPhotos()).find((p) => p.kind === 'ticket').w), 1000); // 沒有裁切
  await snap(page, 'ticket');
  await page.click('.v-close');
  await page.locator('.stop-main', { hasText: '丁食堂' }).click();
  assert.equal(await sheetBtn('加票證截圖').count(), 0);
  await sheetBtn('加註釋').click();
  await page.fill('dialog.ask textarea', '要訂位'); await pickOption(page, '儲存');
  await page.click('dialog.sheet .sheet-head .icon-btn');
  await see(page, '.stop .memo', /要訂位/);
  step('交通節點可加註釋、連結、票證；其他地點可加註釋、連結');

  // Yahoo 乗換案内
  const yahoo = new URL(await page.locator('.sign a.foot', { hasText: 'Yahoo' }).first().getAttribute('href'));
  assert.deepEqual([yahoo.host, yahoo.searchParams.get('from'), yahoo.searchParams.get('to')], ['transit.yahoo.co.jp', '甲', '乙(丙県)']);
  step('Yahoo 乗換案内帶入頭尾的日文站名');

  // 檢查地圖更新
  let onMap = trip().days;
  onMap[0].items = onMap[0].items.filter((i) => i.id !== 'a9'); // 和 v2 行程包一致
  await page.route('https://www.google.com/maps/d/kml**', (r) => (onMap
    ? r.fulfill({ contentType: 'text/xml', headers: { 'access-control-allow-origin': '*' }, body: kml(onMap) }) : r.abort()));
  const check = async () => { await tab(page, 4); await page.getByRole('button', { name: '檢查地圖更新' }).click(); };
  await check();
  await see(page, 'dialog.ask', /地圖沒有更動/);
  await pickOption(page, '知道了');
  onMap[0].items = onMap[0].items.filter((i) => i.id !== 'a1');
  onMap[0].items[0].time = '08:35';
  onMap[0].items.unshift({ name: '新起站', kind: 'train', lat: 30, lng: 40 });
  await check();
  await see(page, 'dialog.sheet', /新增[\s\S]*新起站[\s\S]*移除[\s\S]*甲站[\s\S]*更動[\s\S]*乙站[\s\S]*08:30 → 08:35/);
  await see(page, 'dialog.sheet .notice', /3 項/);
  await snap(page, 'map-diff');
  await pickOption(page, '套用到行程');
  await tab(page, 2);
  await page.locator('.sign .foot', { hasText: '缺站名' }).click(); // 新車站沒有日文站名，不會直接帶錯站
  await page.fill('dialog.ask .field input', '新(甲県)'); await pickOption(page, '儲存');
  assert.equal(new URL(await page.locator('.sign a.foot', { hasText: 'Yahoo' }).first().getAttribute('href')).searchParams.get('from'), '新(甲県)');
  await tab(page, 3);
  await see(page, '.lost', /票證（1 張）[\s\S]*原本在 1\/5 甲站/);
  await snap(page, 'lost');
  await page.locator('.lost .thumb').click();
  await page.click('.v-btn[aria-label="更多"]'); await pickOption(page, '移到其他交通節點');
  assert.equal(await page.locator('.pick', { hasText: '丁食堂' }).count(), 0);
  await page.locator('.pick', { hasText: '乙站' }).click();
  await page.waitForSelector('.viewer', { state: 'detached' });
  onMap = null;
  await check();
  await see(page, 'dialog.ask', /沒有檢查完成[\s\S]*行程沒有更動/);
  await pickOption(page, '知道了');
  errors.splice(0, errors.length, ...errors.filter((e) => !/ERR_FAILED|Failed to fetch|讀不到地圖/.test(e)));
  step('檢查地圖更新：列出差異、套用、內容保留、斷線時不動行程');

  // 備份 → 在另一台裝置還原
  await tab(page, 4);
  await page.evaluate(() => { navigator.canShare = undefined; });
  await page.click('text=匯出備份');
  await page.waitForSelector('text=下載備份');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('text=下載備份')]);
  const backup = await readFile(await dl.path());
  await snap(page, 'settings');
  const other = await open('2001-01-06T09:00:00+09:00');
  assert.match(await importFile(other, { name: dl.suggestedFilename(), mimeType: 'application/zip', buffer: backup }), /照片新增 5 張[\s\S]*註釋與連結新增 3 則/);
  await dismiss(other);
  const dump = (p) => p.evaluate(async () => {
    const s = await import('./js/store.js');
    const list = await s.listPhotos();
    const photos = await Promise.all(list.map(async (x) => ({ ...x, bytes: (await s.getFull(x.id)).byteLength, small: (await s.getThumb(x.id)).byteLength })));
    return { photos, notes: await s.listNotes(), names: await s.getKV('names'), stations: await s.getKV('stations'), trip: await s.getKV('trip') };
  });
  assert.deepEqual(await dump(other), await dump(page));
  await see(other, '#top', /1\/6/);
  await other.context().close();
  step('備份在另一台裝置還原後內容完全相同');

  // 從第一版升級：舊資料庫裡的行程和照片要還在
  const legacy = await open('2001-01-05T08:20:00+09:00', async (p) => {
    await p.goto(`${URL_}icons/icon-180.png`);
    await p.evaluate((t) => new Promise((ok, no) => {
      const req = indexedDB.open('trip-shell', 1);
      req.onupgradeneeded = () => {
        for (const n of ['kv', 'full', 'thumb', 'deleted']) req.result.createObjectStore(n);
        req.result.createObjectStore('photos', { keyPath: 'id' });
      };
      req.onsuccess = () => {
        const w = req.result.transaction(['kv', 'photos', 'full', 'thumb'], 'readwrite');
        w.objectStore('kv').put(t, 'trip');
        w.objectStore('photos').put({ id: 'old', placeId: 'a4', order: 0, w: 10, h: 5, src: 's', note: '', shot: true, addedAt: 1, updatedAt: 2 });
        w.objectStore('full').put(new ArrayBuffer(4), 'old'); w.objectStore('thumb').put(new ArrayBuffer(4), 'old');
        w.oncomplete = () => { req.result.close(); ok(); }; w.onerror = no;
      };
    }), { ...trip(), sources: undefined, stations: undefined });
  });
  await tab(legacy, 2);
  await see(legacy, '.stop', /丙湖[\s\S]*已拍 1／1/);
  await legacy.locator('.sign .node').first().click();
  await legacy.locator('dialog.sheet').getByRole('button', { name: '加註釋' }).click();
  await legacy.fill('dialog.ask textarea', '升級後'); await pickOption(legacy, '儲存');
  await see(legacy, 'dialog.sheet .memo', /升級後/);
  await legacy.context().close();
  step('從第一版升級，舊資料保留');

  // 離線：關掉伺服器後重開
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  // 有新版本時顯示更新
  swSuffix = 'next-';
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await page.click('text=有新版本');
  await page.waitForLoadState('load');
  await page.waitForSelector('.now-card, .sign');
  const keys = await page.evaluate(() => caches.keys());
  assert.equal(keys.length, 1); assert.match(keys[0], /next-/);
  step('有新版本時可更新，舊快取會清掉');
  server.closeAllConnections(); await new Promise((r) => server.close(r));
  await page.reload();
  await page.waitForSelector('#next-timed');
  await tab(page, 3);
  await page.waitForFunction(() => [...document.querySelectorAll('.album img')].filter((i) => i.naturalWidth > 0).length === 3);
  await page.locator('.album .thumb').nth(0).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.v-slide img')].some((i) => i.naturalWidth > 0));
  await snap(page, 'offline');
  step('伺服器關閉後仍能開啟、看行程與照片');

  assert.deepEqual(errors.filter((e) => !/檔案不完整|不是行程包/.test(e)), []);
  step('沒有錯誤訊息');
} finally {
  await browser.close();
  server.close();
}
