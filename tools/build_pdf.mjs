// 從行程包做出手機尺寸的 PDF，當作 App 打不開時的最後備援。
//   node tools/build_pdf.mjs 行程包.zip 輸出.pdf
// 需要 Playwright 和中日文字型（例如 fonts-noto-cjk）。
import { createRequire } from 'node:module';
import { openAsBlob } from 'node:fs';
import { openZip } from '../js/zip.js';
import {
  validateTrip, buildBlocks, isTransit, transitSpan, formatDuration, KIND_LABEL, shortDate, weekday, mapLink, routeLink,
} from '../js/trip.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const [, , packPath, outPath] = process.argv;
if (!packPath || !outPath) { console.error('用法：node tools/build_pdf.mjs 行程包.zip 輸出.pdf'); process.exit(1); }

const zip = await openZip(await openAsBlob(packPath));
const trip = validateTrip(await zip.json('trip.json'));
const { photos } = zip.has('photos.json') ? await zip.json('photos.json') : { photos: [] };
const byPlace = Map.groupBy(photos.sort((a, b) => a.order - b.order), (p) => p.placeId);

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const name = (s) => (/[\u3040-\u30ff]/.test(s) ? `<span lang="ja">${esc(s)}</span>` : esc(s));
const time = (i) => (i.time ? `<b class="t">${esc(i.time)}${i.timeNote ? `<small>${esc(i.timeNote)}</small>` : ''}</b>` : '');
const link = (url, label) => `<a href="${esc(url)}">${label}</a>`;
const pics = async (id) => (await Promise.all((byPlace.get(id) || []).map(async (p) => {
  const data = Buffer.from(await zip.read(p.file)).toString('base64');
  return `<figure><img src="data:image/jpeg;base64,${data}">${p.note ? `<figcaption>${esc(p.note)}</figcaption>` : ''}</figure>`;
}))).join('');

const stop = async (i) => `<div class="stop k-${i.kind}"><p><i></i><span>${time(i)} ${link(mapLink(i), name(i.name))}
  ${i.kind === 'place' ? '' : `<small>${KIND_LABEL[i.kind]}</small>`}</span></p>${await pics(i.id)}</div>`;

async function transit(b) {
  const span = transitSpan(b);
  const modes = [...new Set(b.nodes.map((n) => KIND_LABEL[n.kind]))].join('、');
  const rows = await Promise.all(b.nodes.map(async (n) => `<li><span>${time(n)}</span><span>${link(mapLink(n), name(n.name))}<small>${KIND_LABEL[n.kind]}</small></span></li>${await pics(n.id)}`));
  const last = b.nodes[b.nodes.length - 1];
  const route = b.nodes.length > 1 ? link(routeLink(last, { from: b.nodes[0], travel: 'transit' }), '路線') : '';
  return `<div class="ride"><header>${modes}${span ? `，${formatDuration(span.minutes)}` : ''} ${route}</header>
    <ul>${b.from ? `<li class="g"><span></span><span>從 ${name(b.from.name)}</span></li>` : ''}${rows.join('')}${b.to ? `<li class="g"><span></span><span>往 ${name(b.to.name)}</span></li>` : ''}</ul></div>`;
}

const days = await Promise.all(trip.days.map(async (d, n) => {
  const { blocks, backups } = buildBlocks(d);
  const body = await Promise.all(blocks.map((b) => (b.type === 'transit' ? transit(b) : stop(b.item))));
  const extra = backups.length ? `<h3>備案</h3>${(await Promise.all(backups.map(stop))).join('')}` : '';
  return `<section id="d${n}"><h2>${shortDate(d.date)}（${weekday(d.date)}）</h2>${body.join('')}${extra}</section>`;
}));
const index = trip.days.map((d, n) => {
  const count = d.items.filter((i) => !isTransit(i) && !i.backup).length;
  return `<li><a href="#d${n}"><b>${shortDate(d.date)}（${weekday(d.date)}）</b><span>${count ? `${count} 個地點` : '只有交通'}</span></a></li>`;
}).join('');

const html = `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>${esc(trip.title)}</title><style>
@page { size: 393px 852px; margin: 26px 18px; }
* { box-sizing: border-box; margin: 0; }
body { font: 16px/1.45 "Noto Sans CJK TC", "PingFang TC", sans-serif; color: #000; }
:lang(ja) { font-family: "Noto Sans CJK JP", "Hiragino Sans", sans-serif; }
a { color: inherit; text-decoration: none; }
small { font-size: 12px; color: #555; font-weight: 400; margin-left: 5px; }
h1 { font-size: 38px; margin: 24px 0 4px; } h2 { font-size: 28px; margin-bottom: 12px; } h3 { margin: 18px 0 8px; color: #555; }
section { break-before: page; }
.index { list-style: none; padding: 0; margin-top: 18px; }
.index a { display: flex; justify-content: space-between; padding: 11px 0; border-top: 1px solid #ccc; }
.ride { border: 1.5px solid #000; border-radius: 5px; margin: 0 0 10px; break-inside: avoid; }
.ride header { background: #000; color: #fff; padding: 4px 10px; font-size: 14px; font-weight: 700; }
.ride header a { float: right; text-decoration: underline; }
.ride ul { list-style: none; padding: 5px 10px; }
.ride li { display: grid; grid-template-columns: 52px 1fr; padding: 3px 0; font-weight: 700; }
.ride .g { font-weight: 400; color: #555; }
.t { font-variant-numeric: tabular-nums; }
.stop { margin-bottom: 10px; }
.stop p { display: flex; gap: 9px; font-weight: 600; break-inside: avoid; break-after: avoid; }
.stop i { flex: none; width: 11px; height: 11px; border-radius: 50%; margin-top: 6px; background: #0288d1; }
.k-food i { background: #f9a825; } .k-hotel i { background: #a52714; } .k-bar i { background: #ff5252; }
figure { margin: 7px 0; break-inside: avoid; } img { width: 100%; display: block; } figcaption { font-size: 13px; }
</style><h1>${esc(trip.title)}</h1><p>點地名可以開 Google 地圖（需要網路）。</p><ul class="index">${index}</ul>${days.join('')}</html>`;

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.setContent(html, { waitUntil: 'load' });
  await page.pdf({ path: outPath, preferCSSPageSize: true, printBackground: true, outline: true, tagged: true });
} finally { await browser.close(); }
