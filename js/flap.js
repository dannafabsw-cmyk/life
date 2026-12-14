/* The split-flap board. setFlap(el, 'ABC') shows ABC on flaps; when a letter changes, that flap runs through the
   letters in between, the way a real departure board does. Respects "reduce motion". */
const CHARS = ' ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const STEP_MS = 42, MAX_STEPS = 7;
const still = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

export function clean(text) {
  return String(text || '').toUpperCase().replace(/[^A-Z0-9 ]/g, '');
}

function tile() {
  const t = document.createElement('span');
  t.className = 't';
  const s = document.createElement('span');
  s.textContent = ' ';
  t.append(s);
  return t;
}

function show(t, ch, anim = true) {
  const s = t.firstChild;
  s.textContent = ch === ' ' ? ' ' : ch;
  t.classList.toggle('blank', ch === ' ');
  t.classList.remove('go');
  if (!anim) return;
  void t.offsetWidth;                                     // restart the flip animation
  t.classList.add('go');
}

function roll(t, from, to) {
  clearTimeout(t._timer);
  if (still() || from === to) { show(t, to); return; }
  let i = CHARS.indexOf(from), j = CHARS.indexOf(to);
  if (i < 0) i = 0;
  if (j < 0) { show(t, to); return; }
  const steps = (j - i + CHARS.length) % CHARS.length;
  const n = Math.min(steps, MAX_STEPS);
  let k = 0;
  const next = () => {
    k++;
    const ch = k >= n ? to : CHARS[(j - (n - k) + CHARS.length) % CHARS.length];
    show(t, ch);
    if (k < n) t._timer = setTimeout(next, STEP_MS);
  };
  next();
}

export function setFlap(el, text, { min, animate = true } = {}) {
  const want = Math.max(min ?? Number(el.dataset.min || 0), clean(text).length);
  const s = clean(text).padEnd(want, ' ');
  while (el.children.length < s.length) el.append(tile());
  while (el.children.length > s.length) el.lastChild.remove();
  const cur = el._text || '';
  [...el.children].forEach((t, i) => {
    const from = cur[i] || ' ', to = s[i];
    if (!animate) show(t, to, false);
    else if (from !== to || !el._text) roll(t, from, to);
  });
  el._text = s;
  el.setAttribute('aria-label', clean(text).trim() || 'blank');
}

/* fills every [data-flap] under root. { animate: false } shows the letters without flipping (the menu's RESET, which
   the pages already draw, so moving between pages doesn't flip it again) */
export function mountFlaps(root = document, { animate = true } = {}) {
  for (const el of root.querySelectorAll('[data-flap]')) setFlap(el, el.dataset.flap, { animate });
}
