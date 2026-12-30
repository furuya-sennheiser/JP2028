// 建立元素的小工具。文字一律走 textContent，行程包內容不會被當成 HTML。

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'style') for (const [n, x] of Object.entries(v)) el.style.setProperty(n, x);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}

export function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === undefined || c === null || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

const PATHS = {
  train: 'M7 4h10a2 2 0 0 1 2 2v8a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V6a2 2 0 0 1 2-2ZM5 11h14M12 4v7M8.5 14h.01M15.5 14h.01M8 17l-2 4M16 17l2 4',
  bus: 'M6 4h12a2 2 0 0 1 2 2v11H4V6a2 2 0 0 1 2-2ZM4 12h16M7.5 14.6h.01M16.5 14.6h.01M7 17v3M17 17v3',
  cable: 'M3 6l18-3M12 4.5V9M7 9h10a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM5 14.5h14M12 9v5.5',
  food: 'M7 3v7M4.5 3v4.5A2.5 2.5 0 0 0 7 10a2.5 2.5 0 0 0 2.5-2.5V3M7 10v11M17 3c-2 1-3 3.5-3 6.5V13h3m0-10v18',
  hotel: 'M3 19V6M3 16h18M21 19v-5a3 3 0 0 0-3-3h-7v5M7 12.5h.01',
  bar: 'M9 3h6M10 3v4.5L7.5 11v8A2 2 0 0 0 9.5 21h5a2 2 0 0 0 2-2v-8L14 7.5V3M7.5 14h9',
  place: 'M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21ZM12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z',
  nav: 'M20.5 3.5 3.5 10.8l7.2 2.5 2.5 7.2 7.3-17Z',
  map: 'M9 4 3.5 6.5v13.5L9 17.5l6 2.5 5.5-2.5V4L15 6.5 9 4ZM9 4v13.5M15 6.5V20',
  add: 'M4 8h3l1.5-2.5h7L17 8h3v11H4V8ZM12 10.5v5M9.5 13h5',
  check: 'M5 12.5 10 17.5 19.5 7',
  rotate: 'M4 9.5A8.5 8.5 0 0 1 19.5 8M20 4v4.5h-4.5M20 14.5A8.5 8.5 0 0 1 4.5 16M4 20v-4.5h4.5',
  more: 'M5.5 12h.01M12 12h.01M18.5 12h.01',
  close: 'M6 6l12 12M18 6 6 18',
  back: 'M14.5 5.5 8 12l6.5 6.5',
  next: 'M9.5 5.5 16 12l-6.5 6.5',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4',
  now: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3.5 2',
  plan: 'M8.5 6H20M8.5 12H20M8.5 18H20M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  photos: 'M4 5h16v14H4V5ZM4 16l5-5 4 4 2.5-2.5L20 17M15.5 9h.01',
  gear: 'M4 7h9M17 7h3M15 9.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4ZM4 17h3M11 17h9M9 19.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4Z',
  share: 'M12 15V3.5M8 7l4-4 4 4M7 11H5v10h14V11h-2',
  open: 'M4 7h6l2 2.5h8V19H4V7ZM12 12v4.5M9.8 14.5 12 16.7l2.2-2.2',
  ride: 'M4 12h14M13 6.5l5.5 5.5-5.5 5.5',
  ticket: 'M3.5 7h17v3.2a1.8 1.8 0 0 0 0 3.6V17h-17v-3.2a1.8 1.8 0 0 0 0-3.6V7ZM14 7.5v1.5M14 11.25v1.5M14 15v1.5',
  link: 'M10 14a4 4 0 0 0 5.7 0l3.1-3.1a4 4 0 0 0-5.7-5.7L12 6.3M14 10a4 4 0 0 0-5.7 0l-3.1 3.1a4 4 0 0 0 5.7 5.7l1.1-1.1',
  note: 'M5 4.5h14v10.5l-4.5 4.5H5v-15ZM19 15h-4.5v4.5M8.5 9h7M8.5 12.5h4',
  plus: 'M12 5.5v13M5.5 12h13',
  edit: 'M5 19l.8-3.7L15.9 5.2a1.7 1.7 0 0 1 2.4 0l.5.5a1.7 1.7 0 0 1 0 2.4L8.7 18.2 5 19Z',
  refresh: 'M19 12a7 7 0 1 1-2-4.9M19.5 4v4h-4',
  trash: 'M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5',
};

export function icon(name, cls = '') {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', `icon ${cls}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', PATHS[name]);
  svg.append(p);
  return svg;
}

/** 地名：含假名的用日文字形，其餘用繁中字形。 */
export function placeName(text, tag = 'span', cls = '') {
  const ja = /[\u3040-\u30ff]/.test(text);
  return h(tag, { class: cls, lang: ja ? 'ja' : null }, text);
}

let toastTimer;
export function toast(message, { action, onAction, ms = 3200 } = {}) {
  const box = document.getElementById('toast');
  box.replaceChildren(h('span', null, message));
  if (action) box.append(h('button', { onClick: () => { box.hidden = true; onAction(); } }, action));
  // 對話框在最上層時，提示要跟著進去才看得到
  const top = [...document.querySelectorAll('dialog[open]')].pop();
  (top || document.body).append(box);
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, ms);
}

function lockScroll() {
  document.documentElement.classList.toggle('locked', Boolean(document.querySelector('dialog[open]')));
}

export function openDialog(cls, build, { onClose, dismissable = true } = {}) {
  const dlg = h('dialog', { class: cls });
  const close = () => dlg.close();
  append(dlg, [build(close, dlg)]);
  dlg.addEventListener('close', () => {
    const t = document.getElementById('toast');
    if (dlg.contains(t)) document.body.append(t);
    dlg.remove();
    lockScroll();
    onClose?.();
  });
  if (dismissable) dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
  else dlg.addEventListener('cancel', (e) => e.preventDefault());
  document.body.append(dlg);
  dlg.showModal();
  lockScroll();
  return { dlg, close };
}

/** 回傳選到的值；取消或點外面回傳 null。 */
export function choose({ title, message, options }) {
  return new Promise((resolve) => {
    let picked = null;
    openDialog('ask', (close) => [
      h('h2', null, title),
      message && h('p', null, message),
      h('div', { class: 'ask-options' }, options.map((o) => h('button', {
        class: `btn ${o.style || ''}`, onClick: () => { picked = o.value; close(); },
      }, o.label))),
    ], { onClose: () => resolve(picked) });
  });
}

export function progressDialog(title) {
  const bar = h('progress', { max: 1, value: 0 });
  const label = h('p', { 'aria-live': 'polite' }, '準備中…');
  const { close } = openDialog('ask', () => [h('h2', null, title), bar, label], { dismissable: false });
  return {
    close,
    update: (n, total) => { bar.max = total || 1; bar.value = n; label.textContent = `${n} / ${total} 張`; },
    say: (text) => { bar.removeAttribute('value'); label.textContent = text; },
  };
}
