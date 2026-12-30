// 行程的純資料邏輯：不碰 DOM、不碰儲存，方便測試。

export const TRANSIT = new Set(['train', 'bus', 'cable', 'ride']);
export const KIND_LABEL = {
  train: '電車', bus: '巴士', cable: '纜車', ride: '交通',
  food: '用餐', hotel: '住宿', bar: '酒', place: '景點',
};
export const TZ = 'Asia/Tokyo';

export const isTransit = (item) => TRANSIT.has(item.kind);

export function validateTrip(trip) {
  if (!trip || trip.format !== 'trip-pack' || !Array.isArray(trip.days) || !trip.days.length) {
    throw new Error('這個檔案不是行程包');
  }
  if (trip.schema > 1) throw new Error('行程包的版本比 App 新，請先更新 App');
  const seen = new Set();
  for (const day of trip.days) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day.date) || !Array.isArray(day.items)) {
      throw new Error('行程包內容不完整');
    }
    for (const it of day.items) {
      if (!it.id || seen.has(it.id)) throw new Error('行程包內的地點編號重複或缺漏');
      seen.add(it.id);
    }
  }
  return trip;
}

export function toMinutes(time) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time || '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export function formatDuration(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (!h) return `${m} 分`;
  return m ? `${h} 小時 ${m} 分` : `${h} 小時`;
}

const squash = (s) => s.replace(/\s+/g, '');

/**
 * 把一天的地點整理成區塊：
 * - 連續的交通節點合併成一段（起站、轉車、迄站）。
 * - 其他地點各自一塊。
 * - 備案（灰色圖標）抽出來另外列。
 * 單一交通節點後面若是同名地點、再接另一個單一節點，代表中途下來拍照，
 * 兩段會互相標示起訖（to / from），但順序不變。
 */
export function buildBlocks(day) {
  const blocks = [];
  const backups = [];
  for (const item of day.items) {
    if (item.backup) { backups.push(item); continue; }
    const last = blocks[blocks.length - 1];
    if (isTransit(item)) {
      if (last?.type === 'transit') last.nodes.push(item);
      else blocks.push({ type: 'transit', id: item.id, nodes: [item] });
    } else {
      blocks.push({ type: 'stop', id: item.id, item });
    }
  }
  for (let i = 0; i + 2 < blocks.length; i++) {
    const [a, mid, b] = [blocks[i], blocks[i + 1], blocks[i + 2]];
    if (a.type === 'transit' && a.nodes.length === 1 && mid.type === 'stop'
      && b.type === 'transit' && b.nodes.length === 1
      && squash(a.nodes[0].name) === squash(mid.item.name)
      && squash(b.nodes[0].name) !== squash(a.nodes[0].name)) {
      a.to = b.nodes[0];
      b.from = a.nodes[0];
    }
  }
  return { blocks, backups };
}

/**
 * 一段交通裡要查 Yahoo 乗換案内的電車區間，只取每一串電車站的頭尾。
 * 單獨一個電車站沒有起訖可查，除非和中途停留的另一段互相標示了起訖。
 */
export function trainRides(block) {
  const runs = [];
  for (const n of block.nodes) {
    if (n.kind !== 'train') runs.push(null);
    else if (runs[runs.length - 1]) runs[runs.length - 1].push(n);
    else runs.push([n]);
  }
  return runs.filter(Boolean).map((run) => {
    let from = run[0];
    let to = run[run.length - 1];
    if (from === to && block.to?.kind === 'train') to = block.to;
    else if (from === to && block.from?.kind === 'train') from = block.from;
    return { from, to };
  }).filter((r) => r.from !== r.to);
}

/** 不帶時間，Yahoo 就會用點開當下的時間當出發時間。 */
export const yahooLink = (from, to) => `https://transit.yahoo.co.jp/search/result?${new URLSearchParams({ from, to })}`;

export const blockItems = (b) => (b.type === 'transit' ? b.nodes : [b.item]);

export function blockTitle(b) {
  if (b.type === 'stop') return b.item.name;
  const first = b.from || b.nodes[0];
  const last = b.to || b.nodes[b.nodes.length - 1];
  return first === last ? first.name : `${first.name} → ${last.name}`;
}

/** 一段交通第一個與最後一個有註記的時間；只有一個時間就不算車程。 */
export function transitSpan(b) {
  const t = b.nodes.map((n) => toMinutes(n.time)).filter((x) => x !== null);
  if (t.length < 2) return null;
  const first = toMinutes(b.nodes[0].time);
  const last = toMinutes(b.nodes[b.nodes.length - 1].time);
  if (first === null || last === null || last <= first) return null;
  return { start: b.nodes[0].time, end: b.nodes[b.nodes.length - 1].time, minutes: last - first };
}

/** 日本時間的日期與分鐘數，不受手機時區影響。 */
export function tokyoNow(date = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map((p) => [p.type, p.value]));
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

export function dayIndexFor(trip, date) {
  const exact = trip.days.findIndex((d) => d.date === date);
  if (exact >= 0) return exact;
  if (date < trip.days[0].date) return 0;
  // 行程中沒有的日期：停在前一個有行程的日子
  let idx = 0;
  trip.days.forEach((d, i) => { if (d.date < date) idx = i; });
  return idx;
}

export function daysUntil(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}

export function weekday(date) {
  return '日一二三四五六'[new Date(`${date}T00:00:00Z`).getUTCDay()];
}

export function shortDate(date) {
  const [, m, d] = date.split('-').map(Number);
  return `${m}/${d}`;
}

/** 從目前位置往後，第一個還沒到的固定時間。 */
export function nextTimed(blocks, pointer, nowMin) {
  for (let i = pointer; i < blocks.length; i++) {
    for (const item of blockItems(blocks[i])) {
      const t = toMinutes(item.time);
      if (t !== null && t >= nowMin) return { item, block: i, minutes: t - nowMin };
    }
  }
  return null;
}

/** 忘了按「下一站」時，依固定時間推測現在應該在哪一塊；沒有把握就回傳 null。 */
export function suggestPointer(blocks, pointer, nowMin) {
  let hit = null;
  for (let i = pointer; i < blocks.length - 1; i++) {
    const items = blockItems(blocks[i]);
    const t = toMinutes(items[items.length - 1].time);
    if (t !== null && t < nowMin) hit = i + 1;
  }
  return hit !== null && hit > pointer ? hit : null;
}

const ll = (p) => `${p.lat},${p.lng}`;

/** 地圖連結。mode：'web' 用 https（沒裝 App 也能開）；'app' 直接開 Google 地圖 App。 */
export function mapLink(item, mode = 'web') {
  return mode === 'app'
    ? `comgooglemaps://?q=${ll(item)}&center=${ll(item)}&zoom=17`
    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(ll(item))}`;
}

export function routeLink(to, { from = null, travel = '', mode = 'web' } = {}) {
  if (mode === 'app') {
    return `comgooglemaps://?${from ? `saddr=${ll(from)}&` : ''}daddr=${ll(to)}${travel ? `&directionsmode=${travel}` : ''}`;
  }
  const q = new URLSearchParams({ api: '1' });
  if (from) q.set('origin', ll(from));
  q.set('destination', ll(to));
  if (travel) q.set('travelmode', travel);
  return `https://www.google.com/maps/dir/?${q}`;
}


/** 使用者貼上的連結：只收網頁、電話、郵件。貼整段分享文字時，取出裡面的網址。 */
export function cleanUrl(input) {
  const raw = String(input || '').trim();
  const text = /https?:\/\/[^\s<>"'」）]+/i.exec(raw)?.[0] || raw;
  if (!text || /\s/.test(text)) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
    if (!['http:', 'https:', 'tel:', 'mailto:'].includes(url.protocol)) return null;
    if (url.protocol.startsWith('http') && !url.hostname.includes('.')) return null;
    return url.href;
  } catch { return null; }
}
