/* The "Bought back & burned" card: how much of $RESET's billion is gone for good. Shown on the Stats page and on
   $RESET's own page. house: /api/stats' buyback.house ({ symbol, burned, left, burnedPct }). */
import { el } from './common.js';

/* 175290000 → "175.29M" */
export function fmtCount(n) {
  if (!(n >= 0)) return '—';
  if (n >= 999_995_000) return (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(2) + 'K';
  return String(Math.round(n));
}

export function renderBurn(box, house, { link = true, example = false } = {}) {
  if (!house || house.burned == null) { box.hidden = true; return; }
  const pct = Math.max(0, Math.min(100, house.burnedPct || 0));
  box.hidden = false;
  box.replaceChildren(...[
    el('div', { class: 'bn-h' }, el('h3', { id: 'bH', text: 'Bought back & burned' }), el('b', { class: 'bn-pct', text: `${pct.toFixed(2)}%` })),
    el('div', { class: 'bn-bar', role: 'img', 'aria-label': `${pct.toFixed(2)}% of $RESET burned` }, el('i', { style: `width:${house.burned >= 1 ? Math.max(pct, 1) : 0}%` })),
    el('p', { class: 'bn-txt', text: house.burned >= 1 ? `${fmtCount(house.burned)} $RESET burned${example ? ' (example)' : ''}` : 'Nothing burned yet.' }),
    link ? el('a', { class: 'bn-link', href: 'buybacks.html' }, el('span', { text: 'Every buyback, with its transaction' }), el('span', { 'aria-hidden': 'true', text: '→' })) : null,
  ].filter(Boolean));
}
