// 上傳照片的處理：裁黑邊、縮到適合手機的大小、另做縮圖。

const THUMB_WIDTH = 480;
const BLACK = 16; // 播放器黑邊接近純黑；夜景通常比這亮

/**
 * 找出上下左右的黑邊。真正的黑邊會左右（或上下）對稱，
 * 所以兩邊差很多時取較小的一邊，避免把暗的畫面內容也裁掉。
 */
export function findBars(data, width, height) {
  const dark = (x, y) => {
    const i = (y * width + x) * 4;
    return data[i] <= BLACK && data[i + 1] <= BLACK && data[i + 2] <= BLACK;
  };
  const lineDark = (len, at) => {
    const step = Math.max(1, Math.floor(len / 240));
    let bright = 0;
    let n = 0;
    for (let i = 0; i < len; i += step) { n++; if (!at(i)) bright++; }
    return bright / n <= 0.01;
  };
  const scan = (limit, test) => { let n = 0; while (n < limit && test(n)) n++; return n; };
  const pair = (a, b, size) => {
    if (Math.abs(a - b) > size * 0.02) a = b = Math.min(a, b);
    // 多裁 2px，去掉邊界的模糊線
    return [a, b].map((n) => (n >= size * 0.01 ? n + 2 : 0));
  };
  const maxX = Math.floor(width * 0.35);
  const maxY = Math.floor(height * 0.35);
  const [left, right] = pair(
    scan(maxX, (x) => lineDark(height, (y) => dark(x, y))),
    scan(maxX, (x) => lineDark(height, (y) => dark(width - 1 - x, y))),
    width,
  );
  const [top, bottom] = pair(
    scan(maxY, (y) => lineDark(width, (x) => dark(x, y))),
    scan(maxY, (y) => lineDark(width, (x) => dark(x, height - 1 - y))),
    height,
  );
  return { left, right, top, bottom };
}

const toJpeg = async (canvas, quality) => {
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', quality));
  if (!blob) throw new Error('照片轉檔失敗');
  return blob.arrayBuffer();
};

function canvasOf(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

export async function sha256(buffer) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 票證不裁切，也留較高的畫質，避免 QR code 讀不到。 */
export async function processImage(file, { autoCrop = true, ticket = false } = {}) {
  const maxSide = ticket ? 3000 : 2048;
  const src = await sha256(await file.arrayBuffer());
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    try { await img.decode(); } catch { throw new Error(`無法讀取「${file.name}」`); }

    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const base = canvasOf(img.naturalWidth * scale, img.naturalHeight * scale);
    const ctx = base.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, base.width, base.height);

    let bars = { left: 0, right: 0, top: 0, bottom: 0 };
    if (autoCrop && !ticket) bars = findBars(ctx.getImageData(0, 0, base.width, base.height).data, base.width, base.height);
    const w = base.width - bars.left - bars.right;
    const h = base.height - bars.top - bars.bottom;

    const full = canvasOf(w, h);
    full.getContext('2d').drawImage(base, bars.left, bars.top, w, h, 0, 0, w, h);
    const ts = Math.min(1, THUMB_WIDTH / w);
    const thumb = canvasOf(w * ts, h * ts);
    const tctx = thumb.getContext('2d');
    tctx.imageSmoothingQuality = 'high';
    tctx.drawImage(full, 0, 0, thumb.width, thumb.height);

    const out = { full: await toJpeg(full, ticket ? 0.93 : 0.85), thumb: await toJpeg(thumb, 0.72), w, h, src };
    // iOS 的 canvas 記憶體有上限，用完立刻釋放
    for (const c of [base, full, thumb]) { c.width = 0; c.height = 0; }
    return out;
  } finally {
    URL.revokeObjectURL(url);
  }
}
