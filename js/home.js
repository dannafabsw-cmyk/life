/* Home: reset's own coin ($RESET) and the live table. */
import { $, PREVIEW, initPage, el, bg, siteConfig, loadCoins, enrichCoins, fmtUsd, fmtAmt, fmtFees, links, ago, navigate, stillHere, showImage, note, quietly } from './common.js';
import { mountFlaps } from './flap.js';
import { mountSplits } from './split.js';

initPage();
const here = stillHere();
mountFlaps($('main'));
mountSplits();

/* ---------- $RESET: its picture, ticker and a Copy CA button, once its CA is set in the admin panel ---------- */
const copy = $('#houseCopy');
copy.addEventListener('click', () => { if (copy.getAttribute('aria-disabled') === 'true') note('**$RESET isn’t live yet.** Its CA is copyable here the moment it launches.'); });
siteConfig().then(cfg => {
  const m = cfg.houseMint, card = cfg.houseCoin || {};
  if (!m) return;
  if (card.symbol) { $('#houseSym').textContent = card.symbol; $('#houseTk').setAttribute('aria-label', `$${card.symbol}`); }
  // the coin's own picture (the first of its pictures that loads), never reset's icon in its place
  const img = $('#houseImg');
  img.replaceChildren(); img.classList.add('has');
  showImage(img, card.images && card.images.length ? card.images : card.image);
  copy.removeAttribute('aria-disabled');
  copy.textContent = 'Copy CA';
  copy.title = m;
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(m); copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy CA'; }, 1500); } catch { note(m); }
  });
}).catch(() => {});

/* ---------- top coin ---------- */
function row(c) {
  const href = links.coin(c.mint);
  const pct = Math.max(0, Math.min(100, c.curvePct || 0));
  const grad = c.migrated || pct >= 100;
  const mcap = c.mcapUsd != null ? fmtUsd(c.mcapUsd) : c.mcapSol && !c.quote ? fmtAmt(c.mcapSol, 'SOL', 0) : '—';
  return el('tr', { class: 'row', onclick: e => { if (!e.target.closest('a')) navigate(href); } },
    el('td', {}, el('a', { class: 'tok', href },
      el('span', { class: 'img', style: bg(c.image) }),
      el('span', {}, el('b', { text: c.name || 'Unnamed' }), el('small', { text: `$${c.symbol || '?'}${PREVIEW ? ' · example' : ''}` })))),
    el('td', { class: 'hide-s' }, el('span', { class: 'st' }, grad ? 'Graduated' : 'Bonding')),
    el('td', {}, el('span', { class: 'num', text: mcap })),
    el('td', { class: 'hide-m' }, el('span', { class: 'mono13', text: c.feesSol != null ? fmtFees(c.feesSol) : '—' })),
    el('td', { class: 'hide-s' }, el('span', { class: 'line-bar' }, el('span', { class: 'track' }, el('i', { style: `width:${pct}%` })), el('span', { class: 'mono13', text: `${pct.toFixed(0)}%` }))),
    el('td', { class: 'hide-m' }, el('span', { class: 'mono13', text: c.feeBps ? `${c.feeBps / 100}%` : '—' })),
    el('td', {}, el('a', { class: 'view', href, text: 'View' })),
  );
}

function paint(list) {
  if (!here() || !$('#live')) return;
  // one coin: the launchpad's biggest by market cap
  const size = c => c.mcapUsd || 0;
  const top = list.slice().sort((a, b) => size(b) - size(a) || (b.createdAt || 0) - (a.createdAt || 0))[0];
  $('#live').replaceChildren(...(top ? [row(top)] : []));
  $('#liveEmpty').hidden = list.length > 0;
}

quietly(async () => {
  if (!here()) return;
  const list = await loadCoins();
  // the market caps are read live, so the top coin is picked once they're in
  paint(PREVIEW || !list.length ? list : await enrichCoins(list.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 60)));
}, { here });
