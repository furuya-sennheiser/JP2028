// 取景模式：全螢幕看參考圖。左右滑換張、雙指或點兩下放大、下滑關閉、可轉成橫向滿版。

import { h, icon, placeName, openDialog } from './dom.js';

const MAX_ZOOM = 5;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * photos：依觀看順序排好的照片；群組（地點）會自動接續。
 * api.ticket：看票證，沒有「已拍」。
 * api：{ full(id), thumb(id), place(photo), setShot(photo, bool), menu(photo) , rotated(), setRotated(bool) }
 */
export function openViewer(photos, startIndex, api, onClose) {
  let list = photos.slice();
  let index = clamp(startIndex, 0, list.length - 1);
  let rotated = api.rotated();
  let wide = false;
  let W = 0;
  let H = 0;
  const zoom = { s: 1, x: 0, y: 0 };

  const slides = [0, 1, 2].map(() => {
    const img = h('img', { alt: '', draggable: false });
    return { el: h('div', { class: 'v-slide' }, img), img, id: null };
  });
  const track = h('div', { class: 'v-track' }, slides.map((s) => s.el));
  const stage = h('div', { class: 'v-stage' }, track);
  const title = h('div', { class: 'v-title' });
  const strip = h('div', { class: 'v-strip' });
  const note = h('p', { class: 'v-note' });
  const flash = h('div', { class: 'v-flash', hidden: true });
  const shotBtn = h('button', { class: 'v-shot', onClick: toggleShot });
  const rotateBtn = h('button', { class: 'v-btn', 'aria-label': '旋轉成橫向', onClick: toggleRotate }, icon('rotate'), h('span', null, '橫看'));
  const menuBtn = h('button', { class: 'v-btn', 'aria-label': '更多', onClick: openMenu }, icon('more'), h('span', null, '更多'));
  const closeBtn = h('button', { class: 'v-btn v-close', 'aria-label': '關閉', onClick: () => dialog.close() }, icon('close'));
  shotBtn.hidden = Boolean(api.ticket);
  const inner = h('div', { class: `v-inner ${api.ticket ? 'ticket' : ''}` },
    stage,
    h('div', { class: 'v-top' }, title, closeBtn),
    h('div', { class: 'v-bottom' }, note, strip, h('div', { class: 'v-actions' }, rotateBtn, shotBtn, menuBtn)),
    flash);

  let wakeLock = null;
  const keepAwake = async () => {
    try { if (document.visibilityState === 'visible') wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* 不支援就算了 */ }
  };
  const onResize = () => layout();

  const dialog = openDialog('viewer', () => inner, {
    dismissable: false,
    onClose: () => {
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', keepAwake);
      wakeLock?.release?.().catch(() => {});
      onClose?.();
    },
  });
  dialog.dlg.addEventListener('cancel', () => dialog.close());
  dialog.dlg.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') go(1);
    else if (e.key === 'ArrowLeft') go(-1);
    else if (e.key === 'Escape') dialog.close();
  });
  window.addEventListener('resize', onResize);
  document.addEventListener('visibilitychange', keepAwake);
  keepAwake();

  /* ---------- 版面 ---------- */

  function layout() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const css = rotated && vh > vw; // 手機已經橫放時不必再轉
    [W, H] = css ? [vh, vw] : [vw, vh];
    wide = W > H;
    inner.classList.toggle('rot', css);
    inner.classList.toggle('wide', wide);
    inner.classList.toggle('native', vw > vh);
    inner.style.width = `${W}px`;
    inner.style.height = `${H}px`;
    inner.style.transform = css ? `translateX(${vw}px) rotate(90deg)` : '';
    rotateBtn.classList.toggle('on', rotated);
    resetZoom();
    place(0, false);
  }

  function toggleRotate() {
    rotated = !rotated;
    api.setRotated(rotated);
    layout();
  }

  /* ---------- 內容 ---------- */

  const current = () => list[index];

  function setSlide(slot, photo) {
    if (slot.id === (photo?.id ?? null)) return;
    slot.id = photo?.id ?? null;
    slot.img.removeAttribute('src');
    slot.img.style.transform = '';
    if (!photo) return;
    const id = photo.id;
    let hasFull = false;
    api.thumb(id).then((u) => { if (slot.id === id && !hasFull) slot.img.src = u; });
    api.full(id).then(async (u) => {
      const probe = new Image();
      probe.src = u;
      await probe.decode().catch(() => {});
      if (slot.id === id) { hasFull = true; slot.img.src = u; }
    });
  }

  function show(prevPlace) {
    const p = current();
    // 讓已載入的投影片換位置重用，滑動後不會閃一下
    const want = [list[index - 1], p, list[index + 1]];
    const pool = slides.slice();
    const next = want.map((ph) => {
      const i = ph ? pool.findIndex((s) => s.id === ph.id) : -1;
      return i >= 0 ? pool.splice(i, 1)[0] : null;
    });
    want.forEach((ph, i) => {
      next[i] ||= pool.shift();
      setSlide(next[i], ph);
      next[i].el.style.transform = `translateX(${(i - 1) * 100}%)`;
      next[i].img.alt = ph && i === 1 ? `${api.place(ph).name} ${api.ticket ? '票證' : '參考圖'}` : '';
    });
    slides.splice(0, 3, ...next);
    resetZoom();

    const where = api.place(p);
    const siblings = list.filter((x) => x.placeId === p.placeId);
    title.replaceChildren(
      placeName(where.name, 'strong'),
      h('span', null, `${siblings.indexOf(p) + 1} / ${siblings.length}`),
    );
    note.textContent = p.note || '';
    note.hidden = !p.note;
    drawShot();
    strip.hidden = siblings.length < 2;
    strip.replaceChildren(...siblings.map((s) => {
      const img = h('img', { alt: '' });
      api.thumb(s.id).then((u) => { img.src = u; });
      return h('button', {
        class: `${s.id === p.id ? 'on' : ''} ${s.shot ? 'shot' : ''}`, 'aria-label': `第 ${siblings.indexOf(s) + 1} 張`,
        onClick: () => { index = list.indexOf(s); show(p.placeId); },
      }, img);
    }));
    // 只捲縮圖列；scrollIntoView 會連外層一起捲，整個畫面就偏掉了
    const on = strip.querySelector('.on');
    if (on) strip.scrollLeft = on.offsetLeft - (strip.clientWidth - on.offsetWidth) / 2;

    if (prevPlace && prevPlace !== p.placeId) {
      flash.replaceChildren(h('small', null, '換到'), placeName(where.name, 'b'));
      flash.hidden = false;
      flash.getAnimations().forEach((a) => a.cancel());
      flash.animate([{ opacity: 0 }, { opacity: 1, offset: 0.12 }, { opacity: 1, offset: 0.75 }, { opacity: 0 }], 1500)
        .finished.then(() => { flash.hidden = true; }).catch(() => {});
    }
  }

  function drawShot() {
    const on = current().shot;
    shotBtn.classList.toggle('on', on);
    shotBtn.setAttribute('aria-pressed', String(on));
    shotBtn.replaceChildren(icon('check'), h('span', null, on ? '已拍' : '標記已拍'));
  }

  async function toggleShot() {
    const p = current();
    await api.setShot(p, !p.shot);
    drawShot();
    strip.querySelector('.on')?.classList.toggle('shot', p.shot);
  }

  async function openMenu() {
    const p = current();
    const res = await api.menu(p);
    if (!res) return;
    if (res === 'removed') {
      list = list.filter((x) => x !== p);
      if (!list.length) { dialog.close(); return; }
      index = Math.min(index, list.length - 1);
    } else if (res === 'reordered') {
      list = api.resort(list);
      index = list.indexOf(p);
    }
    slides.forEach((s) => { s.id = null; });
    show();
  }

  function go(step) {
    const to = index + step;
    const ok = to >= 0 && to < list.length;
    if (!ok) { place(0, true); return; }
    const from = current().placeId;
    place(-step * W, true).then(() => { index = to; place(0, false); show(from); });
  }

  /* ---------- 位移與縮放 ---------- */

  let moving = Promise.resolve();
  function place(x, animate) {
    track.getAnimations().forEach((a) => a.cancel());
    const from = track.style.transform || 'translate3d(0,0,0)';
    const to = `translate3d(${x}px,0,0)`;
    track.style.transform = to;
    if (!animate || from === to) return Promise.resolve();
    const quick = matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : 220;
    moving = track.animate([{ transform: from }, { transform: to }], { duration: quick, easing: 'cubic-bezier(.2,.8,.2,1)' })
      .finished.catch(() => {});
    return moving;
  }

  function fitted() {
    const { w, h: ph } = current();
    const r = Math.min(W / w, H / ph);
    return [w * r, ph * r];
  }

  function applyZoom() {
    const [fw, fh] = fitted();
    const mx = Math.max(0, (fw * zoom.s - W) / 2);
    const my = Math.max(0, (fh * zoom.s - H) / 2);
    zoom.x = clamp(zoom.x, -mx, mx);
    zoom.y = clamp(zoom.y, -my, my);
    slides[1].img.style.transform = zoom.s === 1 ? '' : `translate3d(${zoom.x}px,${zoom.y}px,0) scale(${zoom.s})`;
    inner.classList.toggle('zoomed', zoom.s > 1);
  }

  function resetZoom() { zoom.s = 1; zoom.x = 0; zoom.y = 0; if (slides[1].id) applyZoom(); }

  function zoomAt(s, px, py) {
    s = clamp(s, 1, MAX_ZOOM);
    const cx = px - W / 2;
    const cy = py - H / 2;
    zoom.x = cx - ((cx - zoom.x) * s) / zoom.s;
    zoom.y = cy - ((cy - zoom.y) * s) / zoom.s;
    zoom.s = s;
    applyZoom();
  }

  /* ---------- 手勢 ---------- */

  const pts = new Map();
  let g = null; // 目前的手勢
  let lastTap = 0;
  let tapTimer;

  // 轉成橫向時，螢幕座標要換算成畫面內的座標
  const local = (e) => (inner.classList.contains('rot')
    ? { x: e.clientY, y: window.innerWidth - e.clientX } : { x: e.clientX, y: e.clientY });

  function begin() {
    const p = [...pts.values()];
    if (p.length === 2) {
      g = {
        type: 'pinch', d: Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1, s: zoom.s,
        mx: (p[0].x + p[1].x) / 2, my: (p[0].y + p[1].y) / 2,
      };
      place(0, false);
    } else if (p.length === 1) {
      g = { type: 'wait', x0: p[0].x, y0: p[0].y, zx: zoom.x, zy: zoom.y, t: performance.now(), pinched: g?.type === 'pinch' };
    }
  }

  stage.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button) return;
    stage.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, local(e));
    begin();
  });

  stage.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId) || !g) return;
    pts.set(e.pointerId, local(e));
    const p = [...pts.values()];
    if (g.type === 'pinch' && p.length === 2) {
      const mx = (p[0].x + p[1].x) / 2;
      const my = (p[0].y + p[1].y) / 2;
      zoom.x += mx - g.mx;
      zoom.y += my - g.my;
      g.mx = mx;
      g.my = my;
      zoomAt((g.s * Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y)) / g.d, mx, my);
      return;
    }
    const dx = p[0].x - g.x0;
    const dy = p[0].y - g.y0;
    if (g.type === 'wait' && Math.hypot(dx, dy) > 8) {
      if (zoom.s > 1) g.type = 'pan';
      else g.type = Math.abs(dx) >= Math.abs(dy) ? 'swipe' : 'pull';
    }
    if (g.type === 'pan') { zoom.x = g.zx + dx; zoom.y = g.zy + dy; applyZoom(); }
    else if (g.type === 'swipe') {
      const edge = (dx > 0 && index === 0) || (dx < 0 && index === list.length - 1);
      place(edge ? dx / 3 : dx, false);
    } else if (g.type === 'pull' && dy > 0) {
      stage.style.transform = `translateY(${dy}px)`;
      stage.style.opacity = String(clamp(1 - dy / (H * 0.8), 0.2, 1));
    }
  });

  const end = (e) => {
    if (!pts.has(e.pointerId)) return;
    const p = local(e);
    pts.delete(e.pointerId);
    if (pts.size) { begin(); return; }
    const was = g;
    g = null;
    if (!was) return;
    const dx = p.x - was.x0;
    const dy = p.y - was.y0;
    const dt = Math.max(1, performance.now() - was.t);
    if (e.type === 'pointercancel') { place(0, true); stage.style.cssText = ''; return; }
    if (was.type === 'swipe') {
      const far = Math.abs(dx) > W * 0.28 || Math.abs(dx) / dt > 0.35;
      if (far) go(dx < 0 ? 1 : -1); else place(0, true);
    } else if (was.type === 'pull') {
      if (dy > H * 0.18 || (dy > 40 && dy / dt > 0.6)) dialog.close();
      else stage.style.cssText = '';
    } else if (was.type === 'wait' && !was.pinched) tap(p);
  };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);

  function tap(p) {
    const now = performance.now();
    clearTimeout(tapTimer);
    if (now - lastTap < 300) {
      lastTap = 0;
      if (zoom.s > 1) resetZoom(); else zoomAt(2.5, p.x, p.y);
    } else {
      lastTap = now;
      tapTimer = setTimeout(() => inner.classList.toggle('bare'), 300);
    }
  }

  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const p = local(e);
    zoomAt(zoom.s * Math.exp(-e.deltaY / 300), p.x, p.y);
  }, { passive: false });

  layout();
  show();
}
