/* The admin panel: log in with ADMIN_PASSWORD, then the setup checks (read live by the server), who can launch,
   $RESET's CA, and every coin with Hide / Show again for Explore. Everything goes through /api/admin. */
import CONFIG from './config.js';
import { $, el, short, links, note } from './common.js';

/* The log-in cookie only works on the server's own address (the Vercel one, which opens straight into this panel). */
if (CONFIG.api) {
  try { const there = new URL(CONFIG.api, location.href); if (there.origin !== location.origin) location.replace(there.origin + '/'); } catch { /* bad setting: stay */ }
}

const login = $('#login'), dash = $('#dash'), out = $('#logout');
const STATE = { ok: 'Done', warn: 'Check', bad: 'Fix' };
/* lamports (a string) → "0.0039 SOL"; small amounts keep more digits so they don't show as 0 */
const sol = l => { const n = Number(l || 0) / 1e9; return `${n === 0 ? '0' : n < 0.001 ? n.toFixed(7).replace(/0+$/, '') : n.toFixed(4)} SOL`; };
/* an amount in a coin's pairing token: SOL unless q (the coin's quote) says otherwise */
const amt = (raw, q) => {
  if (!q) return sol(raw);
  const n = Number(raw || 0) / 10 ** q.decimals;
  return `${n === 0 ? '0' : n.toLocaleString('en-US', { maximumFractionDigits: n < 1 ? 6 : 4 })} ${q.symbol}`;
};
const DOT = { ok: 'on', warn: 'amber', bad: 'red' };

async function call(body) {
  const opts = body === undefined ? { cache: 'no-store', credentials: 'same-origin' }
    : { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  const r = await fetch('/api/admin', opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || `The server said no (${r.status}).`); e.status = r.status; e.body = j; throw e; }
  return j;
}
const say = (p, text, bad = false) => { p.textContent = text || ''; p.classList.toggle('bad', bad); };

function showLogin(ready = true, msg = '') {
  dash.hidden = true; out.hidden = true; login.hidden = false;
  $('#pw').disabled = $('#go').disabled = !ready;
  say($('#loginMsg'), msg || (ready ? '' : 'Add ADMIN_PASSWORD in Vercel (Settings → Environment Variables), then redeploy.'), !ready || !!msg);
  if (ready) $('#pw').focus();
}

/* ---------- the dashboard ---------- */
function render(d) {
  login.hidden = true; dash.hidden = false; out.hidden = false;
  note('');

  $('#checks').replaceChildren(...d.checks.map(c => el('li', {},
    el('span', { class: `dot ${DOT[c.state] || ''}`, 'aria-hidden': 'true' }),
    el('b', { text: c.title }),
    el('div', { class: 'txt' }, c.text,
      c.address ? el('span', { class: 'rec-line' },
        el('a', { href: links.account(c.address), target: '_blank', rel: 'noopener', text: short(c.address) }),
        c.sol != null ? ` · ${c.sol.toFixed(c.sol < 1 ? 4 : 2)} SOL` : '') : null),
    el('span', { class: `lbl st ${c.state}`, text: STATE[c.state] || '' }))));
  const s = d.server || {};
  $('#server').textContent = [s.node && `Node ${s.node}`, s.commit && `build ${s.commit}`].filter(Boolean).join(' · ');

  const set = d.settings;
  for (const r of document.querySelectorAll('input[name=who]')) r.checked = (r.value === 'open') === set.open;
  $('#allowed').value = set.allowed.join('\n');
  say($('#launchFrom'), set.from.open === 'panel' || set.from.allowed === 'panel'
    ? 'Saved here. OPEN and ALLOWED_WALLETS in Vercel no longer apply.'
    : 'This is what OPEN and ALLOWED_WALLETS in Vercel say. Saving here replaces them.');
  $('#houseMint').value = set.houseMint || '';
  say($('#houseFrom'), set.from.houseMint === 'panel'
    ? 'Saved here. HOUSE_MINT in Vercel no longer applies.'
    : 'This is what HOUSE_MINT in Vercel says. Saving here replaces it. It shows on the home page with Copy CA and Chart.');

  renderWallets(d.wallets || []);
  renderRpcs(d.rpcs || []);
  if (document.activeElement !== $('#houseDev')) $('#houseDev').value = set.houseDev || '';
  if (document.activeElement !== $('#depSol')) $('#depSol').value = set.depositSol != null ? String(set.depositSol) : '';
  say($('#depSet'), `New proposals pay ${set.depositSol} SOL. Proposals already made keep what they paid.`);
  renderReset(d, set);
  renderHouse(d.house, set);

  renderFees(d.fees);
  renderPayouts(d.payouts);
  renderDeposits(d.deposits);
  renderBuybacks(d.buybacks);

  const coins = d.coins || [];
  $('#coinCount').textContent = coins.length ? `${coins.length} launched · ${coins.filter(c => c.hidden).length} hidden` : '';
  $('#noCoins').hidden = coins.length > 0;
  $('#coins').replaceChildren(...(coins.length ? [el('div', { class: 'adm-coin head-row lbl' },
    el('span', { text: 'Coin' }), el('span', { text: 'CA' }), el('span', { text: 'Launched' }), el('span', { text: 'Dev' }), el('span', {}))] : []),
    ...coins.map(c => {
      const b = el('button', { class: `btn sm ${c.hidden ? 'dark' : 'line'}`, type: 'button', text: c.hidden ? 'Show again' : 'Hide' });
      b.addEventListener('click', () => act(b, { action: 'hide', mint: c.mint, hidden: !c.hidden }));
      return el('div', { class: `adm-coin${c.hidden ? ' off' : ''}` },
        el('div', { class: 'nm' }, el('b', { text: `$${c.symbol || '?'}` }), el('span', { text: c.name || '' }), c.hidden ? el('span', { class: 'tag', text: 'Hidden' }) : null),
        el('a', { class: 'ca', href: links.coin(c.mint), target: '_blank', rel: 'noopener', text: short(c.mint) }),
        el('span', { class: 'when', text: c.createdAt ? new Date(c.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—' }),
        c.dev ? el('a', { class: 'dev', href: links.account(c.dev), target: '_blank', rel: 'noopener', text: short(c.dev) }) : el('span', { class: 'dev', text: '—' }),
        b);
    }));
}

/* ---------- wallets by job, and the RPC links ---------- */
const solStr = n => `${n.toFixed(n < 1 ? 4 : 2)} SOL`;
function renderWallets(list) {
  $('#wallets').replaceChildren(...list.map(w => {
    const state = w.address ? 'ok' : w.id === 'deployer' || w.id === 'holders' ? 'warn' : 'bad';
    return el('li', {},
      el('span', { class: `dot ${DOT[state]}`, 'aria-hidden': 'true' }),
      el('b', {}, w.title, el('span', { class: 'env', text: w.env ? `${w.env} · ${w.where}` : w.where })),
      el('div', { class: 'txt' }, w.text,
        w.address ? el('span', { class: 'rec-line' },
          el('a', { href: links.account(w.address), target: '_blank', rel: 'noopener', text: short(w.address) }),
          w.sol != null ? ` · ${solStr(w.sol)}` : ' · balance unavailable') : null),
      el('span', { class: `lbl st ${state}`, text: w.address ? 'Set' : 'Missing' }));
  }));
}
function renderRpcs(list) {
  const set = list.filter(x => x.state !== 'unset'), free = list.filter(x => x.state === 'unset').map(x => x.name);
  const ok = set.filter(x => x.state === 'ok').length;
  $('#rpcCount').textContent = set.length ? `${ok} of ${set.length} working` : 'None set';
  $('#rpcs').replaceChildren(...set.map(x => el('li', {},
    el('span', { class: `dot ${DOT[x.state] || ''}`, 'aria-hidden': 'true' }),
    el('b', { text: x.name }),
    el('div', { class: 'txt' }, x.text || '', x.link ? el('span', { class: 'rec-line', text: x.link }) : null),
    el('span', { class: `lbl st ${x.state}`, text: x.state === 'ok' ? 'Works' : x.state === 'warn' ? 'Check' : 'Fix' }))),
    ...(free.length ? [el('li', {},
      el('span', { class: 'dot', 'aria-hidden': 'true' }),
      el('b', { text: free.length === 1 ? free[0] : `${free[0]} … ${free[free.length - 1]}` }),
      el('div', { class: 'txt', text: `Not set. ${free.length === 1 ? 'A spare slot' : `${free.length} spare slots`} for more keys.` }),
      el('span', { class: 'lbl st unset', text: 'Empty' }))] : []));
}
$('#devForm').addEventListener('submit', ev => {
  ev.preventDefault();
  act(ev.submitter || $('#devForm .btn'), { action: 'houseDev', address: $('#houseDev').value.trim() }, $('#devMsg'));
});
$('#depForm').addEventListener('submit', ev => {
  ev.preventDefault();
  act(ev.submitter || $('#depForm .btn'), { action: 'deposit', sol: Number($('#depSol').value) }, $('#depSet'), 'Saved. New proposals pay this from now on.');
});

/* ---------- $RESET's creator fees, claimed by the deployer (RESET_DEPLOY_KEY) ---------- */
function renderHouse(h, set) {
  const box = $('#houseFees'), txt = $('#houseFeeTxt'), btn = $('#houseClaim');
  box.hidden = !(set.houseMint && h);
  btn.hidden = true;
  if (box.hidden) return;
  if (h.error) return say(txt, h.error, true);
  if (h.missing) return say(txt, 'Not on Meteora’s bonding curve, so there are no creator fees to claim here.');
  if (!h.sol) return say(txt, '$RESET isn’t paired with SOL. Claim its creator fees on Meteora.');
  const waiting = BigInt(h.creatorWaiting || 0);
  if (!h.deployer) return say(txt, `${sol(h.creatorWaiting)} waiting. Add RESET_DEPLOY_KEY in Vercel to claim it here.`);
  if (h.creator !== h.deployer) return say(txt, `${sol(h.creatorWaiting)} waiting, but $RESET’s creator is ${short(h.creator)}, not your deployer wallet, so it can’t be claimed here.`);
  say(txt, waiting > 0n ? `${sol(h.creatorWaiting)} waiting. It goes to your deployer wallet ${short(h.deployer)}.` : 'Nothing waiting right now.');
  btn.hidden = waiting <= 0n;
  btn.textContent = `Claim ${sol(h.creatorWaiting)}`;
}
$('#houseClaim').addEventListener('click', async ev => {
  const btn = ev.currentTarget, msg = $('#houseClaimMsg');
  btn.disabled = true; btn.textContent = 'Claiming…';
  try {
    const d = await call({ action: 'claimHouse' });
    render(d);
    say(msg, `Claimed ${sol(d.claimedHouse.lamports)} to your deployer wallet.`);
  } catch (e) {
    if (e.status === 401) return showLogin(true, e.message);
    say(msg, e.message, true);
  } finally { btn.disabled = false; }
});

/* ---------- start over: typed RESET, then a second click ---------- */
let resetArmed = false;
function renderReset(d, set) {
  $('#resetWhen').textContent = set.resetAt ? `Last reset ${new Date(set.resetAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : '';
  const todo = [];
  const f = d.fees;
  if (f && !f.error) {
    const yours = f.coins.reduce((a, r) => a + (r.quote ? 0n : BigInt(r.yours || 0)), 0n), holders = f.coins.reduce((a, r) => a + (r.quote ? 0n : BigInt(r.forHolders || 0)), 0n);
    if (yours > 0n) todo.push(`Claim your share (${sol(yours.toString())} in the pools) under Buyback & burn.`);
    if (holders > 0n) todo.push(`Claim the holders’ share (${sol(holders.toString())}) with Claim to me, or let the bot pay it.`);
  }
  const dp = d.deposits;
  if (dp && !dp.error && dp.count) todo.push(`Send back the ${sol(dp.held)} of proposal deposits still held (Proposal deposits).`);
  const rep = d.payouts && d.payouts.report;
  if (rep && BigInt(rep.books || 0) > 0n) todo.push(`The payout wallet still owes holders ${sol(rep.books)}. After the reset the bot forgets those coins and that SOL stays in the payout wallet.`);
  if (!todo.length) todo.push('Nothing is waiting in the pools or wallets right now.');
  $('#resetTodo').replaceChildren(...todo.map(t => el('li', { text: t })));
  resetArmed = false;
  $('#resetBtn').textContent = 'Reset everything';
  $('#resetBtn').disabled = $('#resetWord').value.trim() !== 'RESET';
}
$('#resetWord').addEventListener('input', () => {
  resetArmed = false;
  $('#resetBtn').textContent = 'Reset everything';
  $('#resetBtn').disabled = $('#resetWord').value.trim() !== 'RESET';
});
$('#resetForm').addEventListener('submit', async ev => {
  ev.preventDefault();
  const btn = $('#resetBtn'), msg = $('#resetMsg');
  if ($('#resetWord').value.trim() !== 'RESET') return say(msg, 'Type RESET to confirm.', true);
  if (!resetArmed) {
    resetArmed = true; btn.textContent = 'Click again to reset';
    say(msg, 'Last check: every coin and stat goes. Click again within 8 seconds.');
    setTimeout(() => { if (resetArmed) { resetArmed = false; btn.textContent = 'Reset everything'; say(msg, ''); } }, 8000);
    return;
  }
  resetArmed = false;
  btn.disabled = true; btn.textContent = 'Resetting…';
  try {
    const d = await call({ action: 'resetAll', confirm: 'RESET' });
    $('#resetWord').value = '';
    render(d);
    const r = d.reset || {};
    say(msg, r.removed ? `Done. ${r.removed} files cleared; the old ones are in ${r.backup} on the meta branch. Explore is empty within a few minutes.` : 'Done. There was nothing to clear.');
  } catch (e) {
    if (e.status === 401) return showLogin(true, e.message);
    say(msg, e.message, true);
    btn.disabled = $('#resetWord').value.trim() !== 'RESET'; btn.textContent = 'Reset everything';
  }
});

/* ---------- holder payouts (the bot on Railway) ---------- */
const minsAgo = t => { const m = Math.round((Date.now() - t) / 60_000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
function renderPayouts(p) {
  if (!p) return;
  for (const r of document.querySelectorAll('input[name=pay]')) r.checked = r.value === p.mode;
  const rep = p.report;
  $('#payWhen').textContent = rep && rep.at ? `Bot reported ${minsAgo(rep.at)}` : 'No report from the bot yet';
  $('#payWallet').replaceChildren(...(rep && rep.wallet ? [
    'Payout wallet ', el('a', { href: links.account(rep.wallet), target: '_blank', rel: 'noopener', text: short(rep.wallet) }),
    rep.walletLamports != null ? ` holds ${sol(rep.walletLamports)}, of which ${sol(rep.books || 0)} is waiting for holders.` : '.',
    rep.error ? el('span', { class: 'hint bad', style: 'display:block', text: rep.error }) : null,
  ].filter(Boolean) : ['Once the bot runs on Railway, its payout wallet and every coin’s payouts show here.']));
  const all = (rep && rep.coins) || [], coins = all.slice(0, 100);   // problems first, then the coins paying most
  $('#payRows').replaceChildren(...(coins.length ? [el('div', { class: 'adm-fee pay head-row lbl' },
    el('span', { text: 'Coin' }), el('span', { class: 'pool', text: 'Paid to holders' }), el('span', { class: 'hold', text: 'Waiting' }), el('span', { text: p.mode === 'test' ? 'Would pay this hour' : 'Last hour' }))] : []),
    ...coins.map(c => el('div', { class: 'adm-fee pay' },
      el('b', { text: `$${c.symbol || '?'}` }), el('span', { class: 'pool', text: sol(c.paid) }), el('span', { class: 'hold', text: sol(c.waiting) }), payLine(c, p.mode))),
    ...(all.length > coins.length ? [el('p', { class: 'hint', text: `Showing ${coins.length} of ${all.length} coins: problems first, then the ones that paid most.` })] : []));
}
/* the last column: what the bot did (or, in test, would do) this hour */
function payLine(c, mode) {
  const bad = text => el('span', { class: 'yours bad', text });
  if (c.error) return bad(c.error);
  if (c.quiet) return el('span', { class: 'yours', text: 'No trades for 48 hours' });
  if (mode === 'test') {
    const v = c.preview;
    if (!v) return el('span', { class: 'yours', text: 'Working out the first hour' });
    return el('span', { class: 'yours', text: !v.holders ? 'No wallet holds $20+' : `${v.wallets} wallets · ${sol(v.sending)}` });
  }
  const l = c.last;
  if (!l || l.mode === 'test') return el('span', { class: 'yours', text: 'First payout within the hour' });
  if (l.error) return bad(l.error);
  if (l.skipped) return bad(l.skipped);
  if (!l.holders) return el('span', { class: 'yours', text: 'No wallet holds $20+' });
  if (!l.wallets) return el('span', { class: 'yours', text: `${l.holders} holders · nobody owed $3 yet, carried over` });
  const text = `${l.paidWallets || 0} of ${l.wallets} wallets · ${sol(l.sent || 0)}`;
  return el('span', { class: 'yours' }, l.sigs && l.sigs.length ? el('a', { href: links.tx(l.sigs[0]), target: '_blank', rel: 'noopener', text }) : text);
}
$('#payMode').addEventListener('submit', ev => {
  ev.preventDefault();
  const r = document.querySelector('input[name=pay]:checked');
  if (!r) return say($('#payMsg'), 'Pick Off, Test or On.', true);
  act(ev.submitter || $('#payMode .btn'), { action: 'payouts', mode: r.value }, $('#payMsg'), {
    off: 'Saved. From the bot’s next check (within 10 minutes) nothing more is claimed or sent. Payouts already on their way still finish.',
    test: 'Saved. The bot picks this up within 10 minutes. Each coin’s preview shows here at the end of its hour; nothing is sent.',
    on: 'Saved. The bot picks this up within 10 minutes, and each coin pays at the end of its hour.',
  }[r.value]);
});

/* ---------- $RESET buybacks ---------- */
const tokens = (raw, dec) => (Number(raw) / 10 ** (dec ?? 6)).toLocaleString('en-US', { maximumFractionDigits: 0 });
function renderBuybacks(bb) {
  const rows = $('#bbRows');
  if (!bb) { rows.replaceChildren(); $('#bbTotal').textContent = ''; return; }
  $('#bbTotal').textContent = bb.list.length ? `${bb.burned.toLocaleString('en-US', { maximumFractionDigits: 0 })} burned · ${sol(bb.spent)} spent` : 'None logged yet';
  rows.replaceChildren(...bb.list.map(x => {
    const del = el('button', { class: 'btn sm line', type: 'button', text: 'Remove' });
    del.addEventListener('click', () => {
      if (del.dataset.sure) return act(del, { action: 'buyback-remove', id: x.id }, $('#bbMsg'), 'Taken off the list.');
      del.dataset.sure = '1'; del.textContent = 'Remove it?';
      setTimeout(() => { del.dataset.sure = ''; del.textContent = 'Remove'; }, 4000);
    });
    return el('div', { class: 'adm-fee dep' },
      el('span', { text: new Date(x.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) }),
      el('span', { class: 'pool', text: sol(x.spent) }),
      el('b', { class: 'hold', text: `${tokens(x.burned, x.decimals)} burned` }),
      el('span', { class: 'yours' }, ...x.sigs.map((sg, i) => el('a', { href: links.tx(sg), target: '_blank', rel: 'noopener', text: (i ? ' · ' : '') + short(sg) })), ' ', del));
  }));
}
$('#bbForm').addEventListener('submit', ev => {
  ev.preventDefault();
  act($('#bbAdd'), { action: 'buyback-add', sigs: $('#bbSigs').value }, $('#bbMsg'), 'Added. The burn bar shows it within a few minutes.')
    .then(() => { if (!$('#bbMsg').classList.contains('bad')) $('#bbSigs').value = ''; });
});

/* ---------- proposal deposits ---------- */
const DEP = { held: 'Held', sending: 'Sending back', failed: 'Refund failed', refunded: 'Sent back' };
const WHY = { approved: 'approved', rejected: 'rejected', expired: 'ran out of time', admin: 'sent back here' };
function renderDeposits(dp) {
  const rows = $('#depRows');
  if (!dp || dp.error) {
    $('#depTotal').textContent = '';
    rows.replaceChildren(el('p', { class: 'adm-to', text: dp ? dp.error : 'This shows once Server code and Storage above say Done.' }));
    return;
  }
  $('#depTotal').textContent = dp.count ? `${sol(dp.held)} held for ${dp.count === 1 ? 'one proposal' : `${dp.count} proposals`}` : 'Nothing held';
  const list = dp.rows || [];
  rows.replaceChildren(...(list.length ? [el('div', { class: 'adm-fee dep head-row lbl' },
    el('span', { text: 'Coin' }), el('span', { class: 'pool', text: 'Proposal' }), el('span', { class: 'hold', text: 'Paid by' }), el('span', { text: 'Deposit' }))] : [el('p', { class: 'adm-to', text: 'No proposals have been paid for yet.' })]),
    ...list.map(r => {
      const closedYet = r.status !== 'open' || (r.endsAt && Date.now() > r.endsAt);
      const tx = r.refundSig || r.paySig;
      const toH = !!r.toHolders;
      const label = toH && r.state !== 'held'
        ? { sending: 'Sending to holders', failed: 'To holders failed', refunded: 'Sent to holders (rejected)' }[r.state] || r.state
        : `${DEP[r.state] || r.state}${r.state === 'refunded' && WHY[r.why] ? ` (${WHY[r.why]})` : r.state === 'held' && !closedYet ? ' · waiting for the dev' : ''}`;
      const cell = el('span', { class: 'yours' + (r.state === 'failed' ? ' bad' : '') },
        tx ? el('a', { href: links.tx(tx), target: '_blank', rel: 'noopener', text: `${sol(r.lamports)} · ${label}` }) : `${sol(r.lamports)} · ${label}`);
      if (r.error && r.state === 'failed') cell.append(el('span', { class: 'hint bad', style: 'display:block', text: r.error }));
      if (closedYet && ['held', 'failed', 'sending'].includes(r.state)) {
        const b = el('button', { class: 'btn sm line', type: 'button', text: r.state === 'sending' ? 'Check' : toH ? 'Send to holders now' : 'Send back now' });
        b.addEventListener('click', () => act(b, { action: 'refund', mint: r.mint, id: r.id }, $('#depMsg'), 'Done. Its state is shown above.'));
        cell.append(' ', b);
      }
      return el('div', { class: 'adm-fee dep' },
        el('a', { href: links.coin(r.mint), target: '_blank', rel: 'noopener' }, el('b', { text: `$${r.symbol || '?'}` })),
        el('span', { class: 'pool', text: `→ $${r.vamp || '?'}` }),
        el('a', { class: 'hold', href: links.account(r.by), target: '_blank', rel: 'noopener', text: short(r.by) }),
        cell);
    }));
}

/* ---------- buyback & burn ---------- */
function renderFees(f) {
  const btn = $('#claimBtn'), rows = $('#feeRows');
  if (!f || f.error) {
    $('#feeTotal').textContent = '';
    $('#feeTo').textContent = f ? f.error : 'This shows once Server code and Storage above say Done.';
    rows.replaceChildren(); $('#claimLog').replaceChildren();
    btn.disabled = true; btn.textContent = 'Claim';
    return;
  }
  const total = BigInt(f.total || 0);
  $('#feeTotal').textContent = `${sol(f.total)} yours to claim`;
  $('#feeTo').replaceChildren(...(f.toWallet
    ? ['Claims go to your wallet ', el('a', { href: links.account(f.to), target: '_blank', rel: 'noopener', text: short(f.to) }), ' (RESET_TREASURY in Vercel).']
    : ['Claims stay in reset’s own wallet ', el('a', { href: links.account(f.to), target: '_blank', rel: 'noopener', text: short(f.to) }), '. To get them in your wallet, set RESET_TREASURY in Vercel to your address, then redeploy.']));
  rows.replaceChildren(...(f.coins.length ? [el('div', { class: 'adm-fee head-row lbl' },
    el('span', { text: 'Coin' }), el('span', { class: 'pool', text: 'reset’s side' }), el('span', { class: 'hold', text: 'Holders’ 40%' }), el('span', { text: 'Yours' }))] : []),
    ...f.coins.map(r => el('div', { class: 'adm-fee' },
      el('b', { text: `$${r.symbol || '?'}` }),
      el('span', { class: 'pool', text: r.error ? '—' : amt(r.inPool, r.quote) }),
      el('span', { class: 'hold' }, r.error ? '—' : amt(r.forHolders, r.quote), !r.error && BigInt(r.forHolders || 0) > 0n ? holdersBtn(r) : null),
      el('span', { class: 'yours', text: r.error || amt(r.yours, r.quote) }))));
  btn.disabled = !f.claimable;
  const now = f.coins.reduce((a, r) => (!r.quote && BigInt(r.yours || 0) >= BigInt(f.min) ? a + BigInt(r.yours) : a), 0n);   // what this press takes, in SOL
  const others = f.coins.filter(r => r.quote && BigInt(r.yours || 0) > 0n).length;            // plus coins paired with other tokens
  btn.textContent = !f.claimable ? 'Nothing to claim yet' : now > 0n ? `Claim ${sol(now.toString())}${others ? ` + ${others} other token${others === 1 ? '' : 's'}` : ''}` : `Claim from ${others} coin${others === 1 ? '' : 's'}`;
  $('#claimLog').replaceChildren(...(f.log || []).map(x => el('li', {},
    `${new Date(x.t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} · $${x.symbol} · ${amt(x.lamports, x.quote)}${x.kind === 'holdersToYou' ? ' (holders’ share)' : ''} · `,
    el('a', { href: links.tx(x.sig), target: '_blank', rel: 'noopener', text: 'transaction' }))));
}

/* one coin's holders' share, claimed to your wallet (test coins): a second click confirms */
function holdersBtn(r) {
  const b = el('button', { class: 'btn sm hb', type: 'button', text: 'Claim to me' });
  let armed = false;
  b.addEventListener('click', async () => {
    const msg = $('#claimMsg');
    if (!armed) { armed = true; b.textContent = 'Sure? Click again'; say(msg, `This takes $${r.symbol}’s holders’ share (${amt(r.forHolders, r.quote)}) into your wallet, so those holders won’t get it.`); return; }
    b.disabled = true; b.textContent = 'Claiming…';
    try {
      const d = await call({ action: 'claimHolders', mint: r.mint });
      render(d);
      say(msg, `Claimed $${r.symbol}’s holders’ share: ${amt(d.claimedHolders.lamports, d.claimedHolders.quote)}.`);
    } catch (e) {
      if (e.status === 401) return showLogin(true, e.message);
      say(msg, e.message, true); b.disabled = false; armed = false; b.textContent = 'Claim to me';
    }
  });
  return b;
}

$('#claimBtn').addEventListener('click', async () => {
  const btn = $('#claimBtn'), msg = $('#claimMsg');
  btn.disabled = true; btn.textContent = 'Claiming…';
  say(msg, 'Claiming, one transaction per coin. This can take up to a minute.');
  try {
    const d = await call({ action: 'claim' });
    render(d);
    const got = (d.claimed || []).filter(x => !x.quote).reduce((a, x) => a + BigInt(x.lamports), 0n);
    say(msg, `Claimed ${sol(got.toString())} (and any other tokens) from ${d.claimed.length === 1 ? 'one coin' : `${d.claimed.length} coins`}.${d.claimError ? ` Then one failed: ${d.claimError}` : ''}`, !!d.claimError);
  } catch (e) {
    if (e.status === 401) return showLogin(true, e.message);
    say(msg, e.message, true);
    btn.disabled = false; btn.textContent = 'Try again';
  }
});

/* send a change, then show the fresh state. msgEl gets "Saved." or the error. */
async function act(btn, body, msgEl, done = 'Saved.') {
  const was = btn.textContent;
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    render(await call(body));
    if (msgEl) say(msgEl, done);
  } catch (e) {
    if (e.status === 401) return showLogin(true, e.message);
    if (msgEl) say(msgEl, e.message, true); else note(`**Couldn’t save that.** ${e.message}`);
  } finally { btn.disabled = false; btn.textContent = was; }
}

/* ---------- events ---------- */
login.addEventListener('submit', async ev => {
  ev.preventDefault();
  const go = $('#go');
  go.disabled = true; go.textContent = 'Logging in…'; say($('#loginMsg'), '');
  try { render(await call({ action: 'login', password: $('#pw').value })); $('#pw').value = ''; }
  catch (e) { say($('#loginMsg'), e.message, true); $('#pw').select(); }
  finally { go.disabled = false; go.textContent = 'Log in'; }
});
out.addEventListener('click', async () => { await call({ action: 'logout' }).catch(() => {}); showLogin(true); });

$('#launches').addEventListener('submit', ev => {
  ev.preventDefault();
  const who = document.querySelector('input[name=who]:checked');
  act(ev.submitter || $('#launches .btn'), { action: 'launches', open: !!who && who.value === 'open', allowed: $('#allowed').value }, $('#launchMsg'));
});
$('#house').addEventListener('submit', ev => {
  ev.preventDefault();
  act(ev.submitter || $('#house .btn'), { action: 'house', houseMint: $('#houseMint').value.trim() }, $('#houseMsg'));
});
$('#houseClear').addEventListener('click', ev => { $('#houseMint').value = ''; act(ev.currentTarget, { action: 'house', houseMint: '' }, $('#houseMsg')); });

/* ---------- start ---------- */
call().then(render).catch(e => {
  if (e.status === 401) return showLogin(!e.body || e.body.ready !== false);
  showLogin(true);
  note(`**Couldn’t reach the server.** ${/Failed to fetch|NetworkError|Load failed/i.test(e.message) ? 'Check your connection and reload.' : e.message}`);
});
