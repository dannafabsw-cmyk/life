/* How it works: the whole explanation in one page. The fee graph comes from split.js. The "Filling the curve" table
   compares a reset coin's curve with pump.fun's, from /api/config (pump.fun's numbers are read from pump.fun). */
import { $, PREVIEW, initPage, el, siteConfig, stillHere } from './common.js';
import { mountSplits } from './split.js';

initPage();
mountSplits();
const here = stillHere();

const sol = n => `${Math.round(n).toLocaleString('en-US')} SOL`;
const usd = n => n >= 1e6 ? `$${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${+(n / 1e3).toFixed(1)}K` : `$${Math.round(n)}`;
function fill(f, solUsd, example) {
  if (!here() || !$('#fill') || !f || !f.reset || !f.pump || f.reset.fillSol == null) return;
  const r = f.reset, p = f.pump;
  const cell = (mc, cls = 'r') => el('td', { class: cls }, el('b', { text: solUsd ? usd(mc * solUsd) : sol(mc) }), solUsd ? el('span', { class: 'sub', text: sol(mc) }) : null);
  $('#fillLede').textContent = `Every reset coin starts at a $5K market cap, higher than pump.fun’s, and graduates at the same market cap as pump.fun’s. Starting higher means each buy moves the price less, so the curve takes more SOL to fill: about ${sol(r.fillSol)} on reset against ${sol(p.fillSol)} on pump.fun.`;
  $('#fillRows').replaceChildren(
    el('tr', {}, el('td', { text: 'pump.fun' }), cell(p.startSol), cell(p.endSol), el('td', { class: 'r' }, el('b', { text: sol(p.fillSol) }))),
    el('tr', { class: 'us' }, el('td', { text: 'reset' }), cell(r.startSol), cell(r.endSol), el('td', { class: 'r' }, el('b', { text: sol(r.fillSol) }))),
  );
  $('#fillNote').textContent = example ? 'Example numbers, at a $80 SOL.' : 'Market caps at today’s SOL price. pump.fun’s are read from pump.fun’s own settings on Solana.';
  $('#fill').hidden = false;
}

if (PREVIEW) {
  // the design preview has no server: the same sums, at the preview's $80 SOL
  const price = 80, start = Math.round(5000 / price), end = 410.88;
  const reset = Math.sqrt(start) * end / (Math.sqrt(start) + Math.sqrt(end));
  fill({ reset: { startSol: start, endSol: end, fillSol: reset }, pump: { startSol: 27.96, endSol: end, fillSol: 85.01 } }, price, true);
} else siteConfig().then(c => fill(c.fill, c.solUsd, false)).catch(() => {});
