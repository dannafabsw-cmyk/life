/* Buybacks: every $RESET buyback the owner logged in the admin panel, each read from its transactions on Solana
   (api/_lib/buyback.js), newest first, with the burn bar on top. The design preview shows examples, and says so. */
import { $, PREVIEW, initPage, el, api, ago, short, links, stillHere, quietly } from './common.js';
import { renderBurn } from './burn.js';

initPage();
const here = stillHere();
const TOTAL = 1_000_000_000;

function example() {
  const d = 86400e3, now = Date.now();
  const list = [[1.2, 6.872, 394280], [3.4, 7.02, 445869], [5.1, 2.292, 81512], [5.6, 8.803, 314810]].map(([days, solSpent, burned], i) => ({
    id: 'ex' + i, at: now - days * d, spent: String(Math.round(solSpent * 1e9)), burned: String(burned * 1e6), decimals: 6, sigs: ['Example' + i],
  }));
  return { list, burned: list.reduce((a, x) => a + Number(x.burned) / 1e6, 0), total: TOTAL, example: true };
}

function render(d) {
  if (!here() || !$('#bbList')) return;
  const burned = Math.min(TOTAL, d.burned || 0);
  renderBurn($('#burn'), { symbol: 'RESET', burned, left: TOTAL - burned, burnedPct: burned / TOTAL * 100 }, { link: false, example: !!d.example });
  $('#bbEmpty').hidden = d.list.length > 0;
  $('#bbList').replaceChildren(...d.list.map(x => el('tr', {},
    el('td', { text: ago(x.at) }),
    el('td', { class: 'r', text: `${(Number(x.spent) / 1e9).toLocaleString('en-US', { maximumFractionDigits: 3 })} SOL` }),
    el('td', { class: 'r' }, el('b', { text: (Number(x.burned) / 10 ** (x.decimals ?? 6)).toLocaleString('en-US', { maximumFractionDigits: 0 }) })),
    el('td', { class: 'r mono' }, ...x.sigs.map((s, i) => d.example
      ? el('span', { text: (i ? ' · ' : '') + 'example' })
      : el('a', { href: links.tx(s), target: '_blank', rel: 'noopener', text: (i ? ' · ' : '') + short(s) }))),
  )));
}

quietly(async () => { if (here()) render(PREVIEW ? example() : await api('/api/stats?part=buybacks')); }, { here });
