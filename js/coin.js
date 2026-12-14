/* A coin's page: who it is right now (read live from Solana), its market, how it changes, its fees and its history.
   Every change is proposed with a reason and a deposit: a vamp copies any Solana coin, a custom change brings its own
   name, ticker and picture. The dev approves or rejects it within 24 hours, and the deposit goes back either way. reset applies approved changes with the rename rights it
   keeps. Each proposal lists its look-alikes (coins with the same ticker or name) to help the dev decide.
   Fees: the dev claims the coin's trading fees here, and the holders' payouts (sent every hour by reset's payout bot)
   show here too.
   If this browser launched the coin and the launch wasn't finished (tab closed right after sending), it's finished
   here. */
import { $, S, PREVIEW, T, initPage, el, bg, isAddr, api, libs, onWallet, connect, fmtUsd, fmtSol, fmtAmt, fmtFees, quotePrices, quotesOf, fmtPrice, ago, short, links, note, friendly, qs, refreshWallet, siteConfig, settleLaunch, showImage, copyButton, stillHere } from './common.js';
import * as SOL from './sol.js';
import { DEMO } from './demo.js';
import { renderBurn } from './burn.js';
import { mountChart, exampleSeries } from './chart.js';

initPage();
const here = stillHere();                                   // false once another page is swapped in
const MINT = qs('m') || qs('mint') || decodeURIComponent(location.hash.slice(1)) || '';
const C = { coin: null, meta: null, info: {}, pool: null, dex: null, usd: null, props: null, payouts: null, house: false, outside: false, named: false };

/* ---------- load ---------- */
let loadTries = 0;
async function load() {
  if (PREVIEW) {
    const d = DEMO.find(c => c.mint === MINT) || DEMO[0];
    C.coin = { ...d };
    C.named = true;
    C.props = { depositSol: DEP_SOL, windowH: d.windowH, dev: d.dev, proposals: d.proposals || [] };
    return render();
  }
  if (!isAddr(MINT)) { $('#name').textContent = 'No coin picked'; return note('Open a coin from **Explore**.'); }
  const f = T.fetch || fetch;
  const dexP = SOL.dexToken(MINT, f).catch(() => null);    // the market, for every coin, started first
  try {
    const reg = () => api('/api/coins?m=' + encodeURIComponent(MINT)).catch(e => { if (e.status === 404) return { coin: null }; throw e; });
    let j = await reg();
    C.house = await siteConfig().then(cfg => cfg.houseMint === MINT).catch(() => false);   // $RESET, reset's own coin
    if (!j.coin) {
      const tk = SOL.ticketFor(MINT);
      if (tk && tk.ticket) { if (await finishLaunch(tk)) j = await reg(); }
      else if (!C.house) note('This coin wasn’t launched on reset, so only its market and on-chain info show here.');
    }
    C.coin = j.coin || { mint: MINT, history: [] };
    C.coin.history = j.history || C.coin.history || [];
    C.payouts = j.payouts || null;
    C.outside = !j.coin;
    C.named = !C.outside;
    render();
    const market = dexP.then(x => { C.dex = x; if (C.outside) fromDex(x); render(); }).catch(e => console.error(e));
    if (C.outside) {
      // a coin reset didn't launch (pump.fun's included): who it is comes from the server, which reads its metadata on
      // Solana whatever kind of token it is, and from DexScreener
      await Promise.all([market, api('/api/token?m=' + encodeURIComponent(MINT)).then(fromToken).catch(() => {})]);
      C.named = true;
      return render();
    }
    await libs();
    const q = C.coin.quote && C.coin.quote.mint ? C.coin.quote : null;   // paired with another token: its amounts and price
    const [meta, pools, usd] = await Promise.all([
      SOL.readCoin(S.w3, S.conn, MINT),
      C.coin.pool ? SOL.readPools(S.d, S.conn, [C.coin.pool], quotesOf([C.coin])) : Promise.resolve(new Map()),
      q ? quotePrices([C.coin]).then(m => m.get(q.mint) || null) : SOL.solUsd(f),
      q ? SOL.solUsd(f) : null,
    ]).then(([a, b, c, d]) => { C.solUsd = q ? d : c; return [a, b, c]; });
    C.meta = meta; C.pool = pools.get(C.coin.pool) || null; C.usd = usd;   // C.usd: dollars per pairing token
    if (meta) { C.coin.name = meta.name; C.coin.symbol = meta.symbol; C.coin.uri = meta.uri; C.info = await SOL.fetchInfo(meta.uri, f); }
    if (typeof C.info.image === 'string') C.coin.image = C.info.image;
    if (typeof C.info.description === 'string') C.coin.description = C.info.description;
    if (C.coin.mode === 'stake') C.props = await api('/api/proposals?m=' + encodeURIComponent(MINT)).catch(() => ({ proposals: [] }));
    await market;
    render();
  } catch (e) { console.error(e); if (here() && ++loadTries < 4) setTimeout(load, 6000 * loadTries); }   // tried again quietly
}

/* who a coin reset didn't launch is: the server's answer wins for the name and ticker (it reads them on Solana), and
   DexScreener's fills whatever is still missing */
function fromToken(t) {
  if (!t) return;
  const c = C.coin;
  if (t.name) c.name = t.name;
  if (t.symbol) c.symbol = t.symbol;
  if (t.image) c.image = t.image;
  if (Array.isArray(t.images) && t.images.length) c.images = t.images;
  if (t.description) c.description = t.description;
  c.links = { ...(c.links || {}) };
  for (const k of ['x', 'web', 'tg']) if (t.links && t.links[k]) c.links[k] = t.links[k];
}
function fromDex(x) {
  if (!x) return;
  const c = C.coin;
  c.name = c.name || x.name; c.symbol = c.symbol || x.symbol; c.image = c.image || x.image;
  c.links = { ...(c.links || {}) };
  for (const k of ['x', 'web', 'tg']) if (!c.links[k] && x.links[k]) c.links[k] = x.links[k];
}

/* the launch landed but this browser never finished it: take the block0 tax and hand the fees over now */
async function finishLaunch(tk) {
  note('**Finishing this launch.** reset is taking the block0 tax and handing the dev’s fees to the dev…');
  try {
    await settleLaunch({ ticket: tk.ticket, sig: tk.sig, tries: 8 });
    SOL.dropTicket(MINT);
    note('');
    return true;
  } catch (e) {
    const stale = e.status === 425 && Date.now() - (tk.t || 0) > 3600e3;
    if (e.status === 400 || stale) SOL.dropTicket(MINT);
    console.error(e);
    note('');                                                // no banner: it's tried again the next time the page opens
    return false;
  }
}

/* ---------- render ---------- */
const out0 = () => !!C.outside || !C.named && !C.coin.mode;   // not one of reset's coins (or not known yet)
const isGrad = () => !!((C.pool && C.pool.migrated) || (PREVIEW && C.coin.curvePct >= 100));

function render() {
  if (!here() || !$('#crumbT')) return;                      // left for another page while loading: draw nothing there
  const c = C.coin;
  document.title = `reset · $${c.symbol || '…'}`;
  $('#crumbT').textContent = c.symbol ? '$' + c.symbol : 'coin';
  $('#sym').textContent = c.symbol ? '$' + c.symbol : '';
  const cp = $('#copyCa');
  if (cp && !cp.dataset.on) { cp.dataset.on = '1'; cp.replaceWith(Object.assign(copyButton(MINT), { id: 'copyCa' })); }
  // what it trades against, for a coin launched here (SOL unless it was paired with another token)
  const pc = $('#pairChip');
  if (pc) { pc.hidden = out0(); pc.textContent = `Paired with ${(c.quote && c.quote.symbol) || 'SOL'}`; }
  $('#name').textContent = c.name || (C.named ? 'Unnamed coin' : 'Loading…');
  showImage($('#img'), c.images && c.images.length ? c.images : c.image);
  const grad = isGrad(), out = C.outside, x = C.dex;
  // a coin reset didn't launch says where it trades (DexScreener's deepest pool)
  const bonding = out ? !!x && x.dexId === 'pumpfun' : !grad && !!(C.pool || PREVIEW);
  $('#statusL').replaceChildren(el('span', { class: 'sq' + (bonding ? ' green' : ' ink') }),
    out ? (x && DEXES[x.dexId]) || 'On Solana' : grad ? 'Graduated' : C.pool || PREVIEW ? 'Bonding' : 'On Solana');
  const born = c.createdAt || (out && x && x.openedAt);
  $('#meta').textContent = [
    c.mode ? null : C.house ? 'reset’s own coin' : 'Not on reset',
    born ? `Launched ${ago(born)}` : null,
    PREVIEW ? 'Example coin' : null,
  ].filter(Boolean).join(' · ');

  if (out) renderMarket();
  else renderCurve();
  if (!out) $('#curve').hidden = false;
  $('#histP').hidden = out;

  chart();

  renderChange();
  renderBurnCard();
  renderClaim();
  renderPayouts();
  renderHistory();
  renderSide();
}

/* where a coin reset didn't launch trades, by DexScreener's name for the exchange */
const DEXES = { pumpfun: 'Bonding on pump.fun', pumpswap: 'On PumpSwap', raydium: 'On Raydium', meteora: 'On Meteora', orca: 'On Orca', launchlab: 'Bonding on LaunchLab', moonshot: 'Bonding on Moonshot' };

/* a coin reset didn't launch: its market from DexScreener. reset can't read its fees or take proposals on it, so
   those boxes show its 24h volume, liquidity and 24h change instead. A coin that left its curve shows it full. */
const POOLS = { pumpswap: 'PumpSwap', raydium: 'Raydium', meteora: 'Meteora', orca: 'Orca' };
const change = v => `${v >= 0 ? '+' : '−'}${Math.abs(v) >= 100 ? Math.round(Math.abs(v)).toLocaleString('en-US') : Math.abs(v).toFixed(1)}%`;
function renderMarket() {
  const x = C.dex;
  $('#mcap').textContent = x && x.mcapUsd ? fmtUsd(x.mcapUsd) : '—';
  $('#price').textContent = x && x.priceUsd ? fmtPrice(x.priceUsd) : '—';
  $('#raisedL').textContent = '24h volume';
  $('#raised').textContent = x ? fmtUsd(x.vol24Usd || 0) : '—';
  $('#feeL').textContent = 'Liquidity';
  $('#fee').textContent = x && x.liqUsd ? fmtUsd(x.liqUsd) : '—';
  $('#modeL').textContent = '24h change';
  const ch = x ? x.change24 : null;
  $('#modeV').textContent = ch == null ? '—' : change(ch);
  $('#modeV').className = 'v' + (ch == null ? '' : ch >= 0 ? ' up' : ' down');
  const bonded = !!x && x.dexId !== 'pumpfun' && !/^Bonding/.test(DEXES[x.dexId] || '');
  $('#curve').hidden = !bonded;
  if (bonded) {
    $('#curveV').textContent = '100%';
    $('#curveBar').style.width = '100%';
    $('#curveL').textContent = 'Curve full';
    $('#curveR').textContent = `Moved to a ${POOLS[x.dexId] || 'DEX'} pool`;
  }
}

/* a coin launched here: the curve while bonding; after graduation the price lives in the Meteora pool (DexScreener) */
function renderCurve() {
  const c = C.coin, grad = isGrad();
  const p = C.pool, x = C.dex;
  let mcapUsd = PREVIEW ? c.mcapUsd : p && C.usd ? p.mcapSol * C.usd : null;
  let priceUsd = PREVIEW ? c.priceUsd : p && C.usd ? p.priceSol * C.usd : null;
  if (grad && x && x.mcapUsd > 0) { mcapUsd = x.mcapUsd; priceUsd = x.priceUsd; }
  const inSol = p && p.unit === 'SOL';                        // no dollar price yet: SOL amounts only, never raw token units
  $('#mcap').textContent = mcapUsd != null ? fmtUsd(mcapUsd) : inSol ? fmtAmt(p.mcapSol, 'SOL', 0) : '—';
  $('#price').textContent = priceUsd ? fmtPrice(priceUsd) : inSol ? fmtAmt(p.priceSol, 'SOL', 10) : '—';
  // fees paid, always in SOL: a paired coin's are counted in its pairing token, so they're turned into SOL at today's prices
  const raw = PREVIEW ? c.feesSol : p ? p.feesSol : null;
  const paid = raw == null || PREVIEW || !p || p.unit === 'SOL' ? raw : C.usd && C.solUsd ? raw * C.usd / C.solUsd : null;
  $('#raisedL').textContent = 'Fees paid';
  $('#raised').textContent = paid != null ? fmtFees(paid) : '—';
  const pct = PREVIEW ? c.curvePct : p ? p.curvePct : null;
  $('#curveV').textContent = pct == null ? '—' : grad ? '100%' : `${pct.toFixed(1)}%`;
  $('#curveBar').style.width = `${Math.min(100, grad ? 100 : pct || 0)}%`;
  $('#curveL').textContent = pct == null ? '' : grad ? 'Curve full' : `${pct.toFixed(1)}% of the curve`;
  $('#curveR').textContent = grad ? 'Moved to a Meteora pool' : pct != null ? 'Then it moves to a Meteora pool' : '';
  $('#fee').textContent = c.feeBps ? `${c.feeBps / 100}%` : '—';
  $('#modeL').textContent = 'Proposal deposit';
  $('#modeV').textContent = c.mode ? `${depNow()} SOL` : '—';
}

/* our own chart of the market cap (js/chart.js), mounted once: the server's /api/chart, or example data in the
   preview. Prices × the supply: 1 billion on reset; for other coins, DexScreener's market cap over its price. */
let charted = false;
function chart() {
  if (charted || (!PREVIEW && !isAddr(MINT))) return;
  charted = true;
  mountChart($('#chart'), PREVIEW
    ? { example: true, load: async r => exampleSeries(r, C.coin.priceUsd || 0.0000314) }
    : { load: r => api(`/api/chart?m=${encodeURIComponent(MINT)}&r=${r}`), supply });
}
function supply() {
  const x = C.dex;
  return C.outside && x && x.mcapUsd > 0 && x.priceUsd > 0 ? x.mcapUsd / x.priceUsd : 1e9;
}

/* where a change came from (the proof): the copied coin, as a link, or a custom change */
const sourceLink = (src, kind) => kind === 'custom' || !src ? null : isAddr(src) && !PREVIEW
    ? el('a', { class: 'src', href: links.token(src), target: '_blank', rel: 'noopener', title: src, text: `Proof: ${short(src)} ↗` })
    : el('span', { class: 'src', text: 'Proof: an example coin' });

/* "Previously": the coin's earlier names, newest first, under its title (the full list is in History) */
function renderWas() {
  const past = (C.coin.history || []).slice(0, -1).reverse()
    .filter((x, i, a) => !(x.symbol === C.coin.symbol && x.name === C.coin.name) && a.findIndex(y => y.symbol === x.symbol && y.name === x.name) === i);
  const box = $('#was');
  if (!box) return;
  box.hidden = !past.length;
  if (!past.length) return;
  // the page's address is the coin (#mint), so this scrolls to History instead of changing it
  box.onclick = ev => { ev.preventDefault(); const h = $('#histP'); if (h) h.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  const shown = past.slice(0, 4);
  box.replaceChildren(...[el('span', { class: 'lbl', text: 'Previously' }),
    ...shown.map(x => el('span', { class: 'was-chip', title: x.name }, el('span', { class: 'mini', style: bg(x.image) }), `$${x.symbol}`)),
    past.length > shown.length ? el('span', { class: 'lbl', text: `+${past.length - shown.length}` }) : null].filter(Boolean));
}

function renderHistory() {
  renderWas();
  const h = (C.coin.history || []).slice().reverse();
  const by = { launch: 'Launched as', dev: 'Vamped by the dev', stake: 'Proposed, approved by the dev' };   // "dev": older records
  $('#hist').replaceChildren(...(h.length ? h.map(x => el('li', {},
    el('span', { class: 'img', style: bg(x.image) }),
    el('span', {},
      el('div', { class: 'nm', text: `$${x.symbol} · ${x.name}` }),
      el('div', { class: 'when', text: `${by[x.by] || 'Changed'} · ${ago(x.t)}` }),
      x.reason ? el('div', { class: 'why', text: `“${x.reason}”` }) : null,
      sourceLink(x.source, x.kind)),
    x.sig ? el('a', { href: links.tx(x.sig), target: '_blank', rel: 'noopener', text: 'Tx ↗' }) : el('span'),
  )) : [el('li', {}, el('span'), el('span', { class: 'when', text: 'No changes recorded yet.' }), el('span'))]));
}

function renderSide() {
  const c = C.coin;
  const rows = PREVIEW ? [['Mint', 'example'], ['Pool', 'example'], ['Renames', 'Anyone proposes, the dev approves']]
    : [['Mint', MINT], ['Pool', c.pool || (C.outside && C.dex && C.dex.pair)], ['Rename rights', C.meta ? C.meta.updateAuthority.toBase58() : ''], ['Fees go to', (C.pool && C.pool.creator) || c.feeWallet], ['Dev (approves changes)', c.dev]].filter(r => r[1]);
  $('#addr').replaceChildren(...rows.map(([k, v]) => el('div', {}, el('span', { text: k }),
    PREVIEW || !isAddr(v) ? el('b', { text: v }) : el('a', { href: k === 'Mint' ? links.token(v) : links.account(v), target: '_blank', rel: 'noopener', title: v, text: short(v) }))));
}

/* ---------- $RESET: how much of it has been bought back and burned (from the Stats numbers) ---------- */
let burnAsked = false;
function renderBurnCard() {
  if (!C.house || PREVIEW || burnAsked) return;
  burnAsked = true;
  api('/api/stats').then(d => { if ($('#burn')) renderBurn($('#burn'), d && d.buyback && d.buyback.house); }).catch(() => {});
}

/* ---------- fees: the dev (the wallet that launched) claims them here ---------- */
function renderClaim() {
  const box = $('#claim');
  const c = C.coin;
  if (!PREVIEW && !(c.mode && C.pool)) { box.hidden = true; return; }
  box.hidden = false;
  const p = C.pool;
  const lamports = p ? p.creatorQuoteFee : 0n;
  const amt = raw => fmtAmt(Number(raw) / 10 ** (p ? p.quoteDecimals : 9), p ? p.unit : 'SOL', 4);
  const isFeeWallet = !PREVIEW && S.wallet && p && p.creator === S.wallet.toBase58();
  const st = statusEl();
  const btn = el('button', { class: 'btn dark block', type: 'button' });
  btn.textContent = PREVIEW ? 'Claim (off in the preview)' : !S.wallet ? 'Dev? Connect to claim' : !isFeeWallet ? 'Only the dev can claim' : lamports > 0n ? `Claim ${amt(lamports)}` : 'Nothing to claim yet';
  btn.disabled = !PREVIEW && !!S.wallet && (!isFeeWallet || lamports <= 0n);
  btn.addEventListener('click', async () => {
    if (PREVIEW) return say(st, 'This is a design preview. Claiming turns on in the real site.');
    if (!S.wallet) { await connect().catch(e => say(st, friendly(e), 'bad')); return; }
    btn.disabled = true; btn.textContent = 'Claiming…';
    try {
      const fresh = (await SOL.readPools(S.d, S.conn, [c.pool], quotesOf([c]))).get(c.pool);
      if (!fresh || fresh.creatorQuoteFee <= 0n) throw new Error('There’s nothing to claim right now.');
      const tx = await SOL.buildClaim({ d: S.d, BN: S.BN, w3: S.w3, conn: S.conn, wallet: S.wallet, pool: c.pool, lamports: fresh.creatorQuoteFee, quote: c.quote || null });
      const sig = await SOL.signAndSend({ w3: S.w3, conn: S.conn, provider: S.provider, wallet: S.wallet, tx, units: 200_000, onStatus: (t, sg) => say(st, t, '', sg ? ['View transaction', links.tx(sg)] : null) });
      say(st, `Claimed ${amt(fresh.creatorQuoteFee)} to your wallet.`, 'ok', ['View transaction', links.tx(sig)]);
      refreshWallet();
      C.pool = (await SOL.readPools(S.d, S.conn, [c.pool], quotesOf([c]))).get(c.pool) || C.pool;
      setTimeout(renderClaim, 2500);
    } catch (e) { console.error(e); say(st, friendly(e), 'bad'); btn.disabled = false; btn.textContent = 'Try again'; }
  });
  box.replaceChildren(
    el('h3', { class: 'lbl ink', id: 'cH', text: 'Trading fees' }),
    el('div', { class: 'claim' },
      el('div', {}, el('div', { class: 'lbl', text: 'Ready to claim' }), el('b', { text: PREVIEW ? '—' : amt(lamports) })),
      el('div', { class: 'lbl', style: 'text-align:right' }, '30% of the trading fees', el('br'), 'goes to the dev')),
    el('div', { class: 'who', style: 'margin:14px 0' }, el('span', { class: 'dot' + (isFeeWallet ? ' on' : '') }),
      el('span', {}, 'Dev ', el('b', { text: PREVIEW ? 'example' : short(p && p.creator) }), isFeeWallet ? ' · that’s you' : '')),
    btn, st,
    ...(isGrad() ? [el('p', { class: 'hint', text: 'Since graduating, new fees build up in the coin’s Meteora pool, where the dev’s wallet holds its share of the locked liquidity. Claim those on Meteora.' })] : []),
  );
}

/* ---------- holder payouts: every hour, the holders' 40% goes out in wrapped SOL, or in the coin's pairing token (sent by
   reset's payout bot) ---------- */
function renderPayouts() {
  const box = $('#pay'), p = C.payouts;
  if (C.house || (!PREVIEW && !p)) { box.hidden = true; return; }        // $RESET pays no holders: its fees are all the owner's
  box.hidden = false;
  const q = C.coin.quote && C.coin.quote.mint ? C.coin.quote : null;
  const sol = l => fmtAmt(Number(l || 0) / 10 ** (q ? q.decimals : 9), q ? q.symbol : 'SOL', q ? 4 : 2);
  const mins = p && p.next ? Math.max(1, Math.round((p.next - Date.now()) / 60_000)) : 0;
  const when = PREVIEW ? 'Example coin: payouts show here on the real site.'
    : !p.on ? 'Payouts are paused right now. The holders’ share keeps building up in the pool until they start again.'
    : p.next && mins <= 60 ? `Next payout in about ${mins} min.`
    : p.next ? 'Next payout soon.' : 'Paid every hour.';
  const recent = PREVIEW ? [] : p.recent || [];
  box.replaceChildren(
    el('h3', { class: 'lbl ink', id: 'pH', text: 'Paid to holders' }),
    el('div', { class: 'claim' },
      el('div', {}, el('div', { class: 'lbl', text: 'So far' }), el('b', { text: PREVIEW ? '—' : sol(p.paid) })),
      el('div', { class: 'lbl', style: 'text-align:right' }, '40% of the trading fees', el('br'), `in ${q ? q.symbol : 'wrapped SOL'}, every hour`)),
    el('p', { class: 'hint', text: `Every wallet holding $20 or more of the coin when the payout runs gets a share, by how much it holds, paid once it’s owed $3. ${when}` }),
    ...(recent.length ? [el('div', { class: 'rec pay-rec' }, ...recent.map(r => el('div', {},
      el('span', { text: `${r.wallets} wallet${r.wallets === 1 ? '' : 's'} · ${ago(r.at)}` }),
      r.sig ? el('a', { href: links.tx(r.sig), target: '_blank', rel: 'noopener', text: `${sol(r.sent)} ↗` }) : el('b', { text: sol(r.sent) }))))] : []),
  );
}

/* ---------- change panel: a vamp of any Solana coin, or a custom change, with a reason ---------- */
function field(label, input, count) {
  return el('label', { class: 'field' }, el('span', { class: 'lab' }, label, count || null), input);
}
const statusEl = () => el('div', { class: 'status', role: 'status', 'aria-live': 'polite' });
function say(s, text, kind = '', link) {
  s.className = 'status' + (kind ? ' ' + kind : '');
  s.textContent = text;
  if (link) { s.append(' '); s.append(el('a', { href: link[1], target: '_blank', rel: 'noopener', text: link[0] })); }
}
function timeLeft(ms) {
  const s = Math.max(0, (ms - Date.now()) / 1000);
  if (s <= 0) return 'closed';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m left` : `${m}m left`;
}
/* the wallet signs the request itself, as readable text (wallets warn about signing a bare hash) */
async function signed(prefix, obj) {
  const payload = JSON.stringify({ wallet: S.wallet.toBase58(), ts: Date.now(), ...obj }, null, 1);
  const signature = await SOL.signText(S.provider, prefix + '\n' + payload);
  return { payload, signature, plain: true };
}

/* The proposal form, one section: any of a new name, ticker and picture (left empty: kept as it is), the CA of the
   coin it follows as proof (optional; its name, ticker and picture can be filled in from it with one click) and a
   reason. A live line shows the coin as it is now and as it would be. At least one thing has to change. */
const PIC_MAX = 2_000_000;
function proposalForm() {
  const cur = C.coin || {};
  const st = statusEl();
  const reason = el('input', { class: 'input', maxlength: '140', placeholder: 'Why this change?', autocomplete: 'off' });
  const n = el('span', { class: 'count', text: '0/140' });
  reason.addEventListener('input', () => { n.textContent = `${reason.value.length}/140`; });

  // the change: picture tile, name, ticker
  const nm = el('input', { class: 'input', maxlength: '32', placeholder: cur.name || 'Name', autocomplete: 'off' });
  const tk = el('input', { class: 'input', maxlength: '10', placeholder: cur.symbol || 'TICKER', autocomplete: 'off', spellcheck: 'false' });
  const pic = el('input', { type: 'file', class: 'sr', accept: 'image/png,image/jpeg,image/webp,image/gif' });
  const tile = el('label', { class: 'pf-pic', title: 'Choose a new picture' }, pic, el('span', { class: 'pf-pic-t', text: 'New picture' }));
  const undo = el('button', { class: 'pf-undo', type: 'button', 'aria-label': 'Keep the current picture', text: '×', hidden: true });
  let file = null, fromSource = false, newPic = '';
  const setTile = url => { tile.setAttribute('style', bg(url || cur.image)); tile.classList.toggle('is-new', !!url); undo.hidden = !url; };
  const clearPic = () => { file = null; fromSource = false; newPic = ''; pic.value = ''; setTile(''); preview(); };
  undo.addEventListener('click', ev => { ev.preventDefault(); clearPic(); });
  pic.addEventListener('change', () => {
    const f = pic.files && pic.files[0] || null;
    if (!f) return;
    if (f.size > PIC_MAX) { pic.value = ''; return say(st, 'The picture has to be under 2 MB.', 'bad'); }
    file = f; fromSource = false; newPic = URL.createObjectURL(f);
    setTile(newPic); preview(); say(st, '');
  });
  setTile('');

  // the live line: as it is → as it would be
  const was = el('span', { class: 'pf-id' }, el('span', { class: 'mini', style: bg(cur.image) }), el('span', { text: `${cur.name || ''} · $${cur.symbol || ''}` }));
  const will = el('span', { class: 'pf-id' });
  const line = el('div', { class: 'pf-line' }, was, el('span', { class: 'pf-arrow', 'aria-hidden': 'true', text: '→' }), will);
  function preview() {
    const name = nm.value.trim() || cur.name || '', sym = tk.value.trim() || cur.symbol || '';
    const same = name === cur.name && sym === cur.symbol && !newPic;
    will.replaceChildren(el('span', { class: 'mini', style: bg(newPic || cur.image) }), el('span', { text: same ? 'nothing changes yet' : `${name} · $${sym}` }));
    line.classList.toggle('idle', same);
  }
  nm.addEventListener('input', preview);
  tk.addEventListener('input', () => { tk.value = tk.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10); preview(); });
  preview();

  // the proof (optional): the coin it follows
  const ca = el('input', { class: 'input', placeholder: 'Paste a CA', spellcheck: 'false', autocomplete: 'off' });
  const found = el('div', { class: 'pf-found', hidden: true });
  let source = null;
  const show = async () => {
    source = null; found.hidden = true;
    if (fromSource) clearPic();
    const v = ca.value.trim();
    if (!v) return say(st, '');
    if (!isAddr(v)) return say(st, 'That isn’t a valid coin address.', 'bad');
    if (v === MINT) return say(st, 'That’s this coin. Paste the coin this change follows.', 'bad');
    if (PREVIEW) return say(st, 'Example coin: coins load on the real site.');
    try {
      await libs();
      const m = await SOL.readCoin(S.w3, S.conn, v);
      if (!m) return say(st, 'No coin info found at that address.', 'bad');
      const info = await SOL.fetchInfo(m.uri, T.fetch || fetch);
      source = { mint: v, name: m.name, symbol: m.symbol, image: typeof info.image === 'string' ? info.image : '' };
      const fill = el('button', { class: 'btn line sm', type: 'button', text: 'Fill in from it' });
      fill.addEventListener('click', () => {
        nm.value = String(source.name || '').trim().slice(0, 32);
        tk.value = String(source.symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
        if (source.image) { file = null; pic.value = ''; fromSource = true; newPic = source.image; setTile(newPic); }
        preview();
        say(st, 'Filled in. Clear anything you want to keep as it is.');
      });
      found.replaceChildren(el('span', { class: 'mini', style: bg(source.image) }),
        el('span', { class: 'pf-found-t' }, el('b', { text: `${m.name} · $${m.symbol}` }), el('span', { text: short(v) })), fill);
      found.hidden = false; say(st, '');
    } catch (e) { say(st, friendly(e), 'bad'); }
  };
  ca.addEventListener('change', show);
  ca.addEventListener('paste', () => setTimeout(show, 0));
  ca.addEventListener('input', () => { if (!ca.value.trim()) { source = null; found.hidden = true; if (fromSource) clearPic(); } });

  const node = el('div', { class: 'pform' },
    el('div', { class: 'pf-top' },
      el('div', { class: 'pf-picwrap' }, tile, undo),
      el('div', { class: 'pf-fields' }, field('New name', nm), field('New ticker', tk))),
    el('p', { class: 'hint sub', text: 'Change one, two or all three. Whatever you leave stays as it is.' }),
    line,
    el('div', { class: 'pf-proof' }, field(el('span', {}, 'CA ', el('span', { class: 'optl', text: 'optional' })), ca), found),
    field('Reason', reason, n));
  return {
    node, reason, st,
    get kind() { return source ? 'vamp' : 'custom'; }, get source() { return source; }, get file() { return file; }, get fromSource() { return fromSource && !!source; },
    get name() { return nm.value.trim(); }, get symbol() { return tk.value.trim(); },
    get caTyped() { return ca.value.trim(); },
  };
}
function checkForm(v) {
  const cur = C.coin || {};
  const nameNew = v.name && v.name !== cur.name, tickNew = v.symbol && v.symbol !== cur.symbol;
  if (!nameNew && !tickNew && !v.file && !v.fromSource) return 'Add a new name, ticker or picture.';
  if (v.caTyped && !v.source) return 'That coin CA didn’t load. Fix it or clear it.';
  if (v.reason.value.trim().length < 3) return 'Add a reason for the change.';
  return '';
}
/* a picture file → { b64, type, hash (sha256 hex) } */
async function readPicture(f) {
  const buf = new Uint8Array(await f.arrayBuffer());
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map(x => x.toString(16).padStart(2, '0')).join('');
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return { b64: btoa(bin), type: f.type, hash };
}

/* what a proposal changes: "Ticker $OLD → $NEW · Picture: new" (older proposals don't say: nothing shown) */
function whatChanges(p) {
  const ch = p.changes, f = p.from;
  if (!Array.isArray(ch) || !ch.length || !f) return null;
  const parts = [];
  if (ch.includes('name')) parts.push(`Name: ${f.name} → ${p.name}`);
  if (ch.includes('symbol')) parts.push(`Ticker: $${f.symbol} → $${p.symbol}`);
  if (ch.includes('image')) parts.push('Picture: new');
  const kept = ['name', 'symbol', 'image'].filter(k => !ch.includes(k)).map(k => ({ name: 'name', symbol: 'ticker', image: 'picture' })[k]);
  return el('div', { class: 'chg', text: parts.join(' · ') + (kept.length ? ` · same ${kept.join(' and ')}` : '') });
}

/* other coins with the same ticker or name, biggest first: a hint for the dev */
const usd0 = v => v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${Math.round(v / 1e3)}K` : v > 0 ? `$${Math.round(v)}` : '—';
function lookalikeList(p) {
  const list = (p.lookalikes || []).filter(x => !x.source);
  const self = (p.lookalikes || []).find(x => x.source);
  if (!list.length) return null;
  const row = x => el('li', {},
    isAddr(x.mint) && !PREVIEW ? el('a', { href: links.token(x.mint), target: '_blank', rel: 'noopener', text: `$${x.symbol} · ${x.name}` }) : el('span', { text: `$${x.symbol} · ${x.name}` }),
    el('span', { text: [usd0(x.mcap), x.at ? ago(x.at) : '', x.biggest ? 'biggest' : ''].filter(Boolean).join(' · ') }));
  return el('details', { class: 'look' },
    el('summary', { text: `${list.length} look-alike${list.length === 1 ? '' : 's'}${self && self.biggest ? ' · this one is the biggest' : list.some(x => x.biggest) ? ' · a bigger one exists' : ''}` }),
    el('ul', {}, ...(self ? [el('li', { class: 'me' }, el('span', { text: `This proposal: $${self.symbol}` }), el('span', { text: [usd0(self.mcap), self.at ? ago(self.at) : ''].filter(Boolean).join(' · ') }))] : []), ...list.map(row)));
}

function renderChange() {
  const box = $('#change');
  if (C.coin.mode || PREVIEW) return renderStake(box);
  box.replaceChildren(el('h2', { id: 'chH', text: C.house ? '$RESET' : 'Changes' }), el('p', { class: 'lede', text: C.house
    ? 'reset’s own coin. On every coin launched here, 10% of the trading fee buys $RESET on the market and burns it.'
    : 'This coin wasn’t launched on reset, so it can’t be changed here.' }));
}

/* anyone proposes a change with a deposit (3.5 SOL unless the admin panel sets another amount); the dev has 24 hours
   to approve or reject it, and the deposit goes back either way */
const DEP_SOL = 3.5;
const depNow = () => (C.props && C.props.depositSol) || DEP_SOL;                       // what a new proposal costs
const depOf = p => (p && p.deposit && Number(p.deposit.lamports) > 0 ? Number(p.deposit.lamports) / 1e9 : depNow());   // what this one was
const depKey = id => `reset:dep:${id}`;
const remember = (id, v) => { try { if (v) localStorage.setItem(depKey(id), JSON.stringify(v)); else localStorage.removeItem(depKey(id)); } catch { /* private mode */ } };
const recall = id => { try { return JSON.parse(localStorage.getItem(depKey(id)) || 'null'); } catch { return null; } };
const DEP_TEXT = { held: 'Deposit held', sending: 'Deposit on its way back', failed: 'Deposit going back', refunded: 'Deposit sent back' };

function renderStake(box) {
  const P = C.props || { proposals: [] };
  const dep = P.depositSol || DEP_SOL, win = P.windowH || C.coin.windowH || 24;
  const dev = P.dev || C.coin.dev;
  const me = !PREVIEW && S.wallet ? S.wallet.toBase58() : null;
  const isDev = !!me && dev === me;
  const all = P.proposals || [];
  const live = all.filter(p => p.status === 'open');
  const mine = all.filter(p => p.status === 'unpaid' && p.by === me);
  const closed = all.filter(p => !['open', 'unpaid'].includes(p.status)).slice(0, 4);
  const st = statusEl();

  const item = p => {
    const acts = el('div', { class: 'acts2' });
    if (isDev || PREVIEW) {
      const yes = el('button', { class: 'btn dark sm', type: 'button', text: 'Approve' });
      const no = el('button', { class: 'btn line sm', type: 'button', text: 'Reject' });
      yes.addEventListener('click', () => decide(p, true, yes, st));
      no.addEventListener('click', () => decide(p, false, no, st));
      acts.append(yes, no);
    } else acts.append(el('span', { class: 'tag', text: 'Dev’s call' }));
    return el('li', { class: 'prop' },
      el('span', { class: 'img', style: bg(p.image) }),
      el('div', {},
        el('div', { class: 'nm', text: `${p.name} · $${p.symbol}` }),
        whatChanges(p),
        p.reason ? el('div', { class: 'why', text: p.reason }) : null,
        sourceLink(p.source, p.kind),
        lookalikeList(p),
        el('div', { class: 'lbl2' }, el('span', { text: `${depOf(p)} SOL deposit held` }), el('span', { text: `${timeLeft(p.endsAt)} for the dev` }))),
      acts);
  };
  const waiting = p => {
    const b = el('button', { class: 'btn amber sm', type: 'button', text: `Pay ${depOf(p)} SOL` });
    const chk = el('button', { class: 'btn line sm', type: 'button', text: 'I paid, check' });
    b.addEventListener('click', () => payFor(p, null, b, st));
    chk.addEventListener('click', () => confirmPaid(p, (recall(p.id) || {}).sig || null, chk, st));
    return el('li', { class: 'prop' },
      el('span', { class: 'img', style: bg(p.image) }),
      el('div', {},
        el('div', { class: 'nm' }, el('span', { class: 'kind', text: 'Yours' }), `${p.name} · $${p.symbol}`),
        el('div', { class: 'why', text: `Waiting for your ${depOf(p)} SOL deposit. It goes to the dev once it lands, and comes back to you whatever the dev decides.` })),
      el('div', { class: 'acts2' }, b, chk));
  };
  const ended = { applied: 'Went live', rejected: 'Rejected', expired: 'The dev didn’t decide in time' };
  const back = p => p.deposit && p.deposit.state && p.deposit.state !== 'unpaid' ? DEP_TEXT[p.deposit.state] : '';
  const closedList = closed.length ? [
    el('h3', { class: 'lbl ink', text: 'Closed' }),
    el('ul', { class: 'hist closed' }, ...closed.map(p => el('li', {},
      el('span', { class: 'img', style: bg(p.image) }),
      el('span', {}, el('div', { class: 'nm', text: `$${p.symbol} · ${p.name}` }), el('div', { class: 'when', text: [ended[p.status] || p.status, back(p)].filter(Boolean).join(' · ') })),
      p.deposit && p.deposit.refundSig ? el('a', { href: links.tx(p.deposit.refundSig), target: '_blank', rel: 'noopener', text: 'Refund ↗' })
        : p.sig ? el('a', { href: links.tx(p.sig), target: '_blank', rel: 'noopener', text: 'Tx ↗' }) : el('span')))),
  ] : [];

  const v = proposalForm();
  const go = el('button', { class: 'btn dark block', type: 'button', text: PREVIEW ? 'Propose it (off in the preview)' : `Propose it · ${dep} SOL deposit` });
  go.addEventListener('click', () => propose(v, go));

  box.replaceChildren(
    el('h2', { id: 'chH', text: 'Proposals' }),
    el('p', { class: 'lede', text: `Anyone can propose a new name, ticker or picture for this coin, with a reason, and a CA as proof if there is one. It takes a ${dep} SOL deposit, and the dev has ${win} hours to approve or reject it. The deposit goes back to whoever paid it either way.` }),
    el('div', { class: 'who' }, el('span', { class: 'dot amber' }), el('span', {}, el('b', { text: `${dep} SOL deposit` }), ', always sent back · the dev decides within ', el('b', { text: `${win} hours` }), isDev ? ' (that’s you)' : '')),
    ...(mine.length ? [el('ul', { class: 'props' }, ...mine.map(waiting))] : []),
    el('ul', { class: 'props' }, ...(live.length ? live.map(item) : [el('li', { class: 'empty', style: 'padding:22px 0' }, el('b', { text: 'No open proposals.' }), el('span', { text: 'Propose the next change below.' }))])),
    st,
    ...closedList,
    el('h3', { class: 'lbl ink', text: 'Propose a change' }),
    v.node, go, v.st,
  );
}

async function refreshProps() {
  C.props = await api('/api/proposals?m=' + encodeURIComponent(MINT));
  renderChange();
}

async function propose(v, go) {
  if (PREVIEW) return say(v.st, 'This is a design preview. Proposals turn on in the real site.');
  if (!S.wallet) { await connect().catch(e => say(v.st, friendly(e), 'bad')); if (!S.wallet) return; }
  const bad = checkForm(v);
  if (bad) return say(v.st, bad, 'bad');
  go.disabled = true;
  try {
    let s, extra = {};
    const pic = v.file ? await readPicture(v.file) : null;
    say(v.st, v.kind === 'vamp' ? 'Sign the proposal in your wallet (no fee). reset checks the coin…' : 'Sign the proposal in your wallet (no fee)…');
    s = await signed('Propose a change', { mint: MINT, kind: v.kind, ...(v.kind === 'vamp' ? { source: v.source.mint } : {}),
      ...(v.name ? { name: v.name } : {}), ...(v.symbol ? { symbol: v.symbol } : {}), reason: v.reason.value.trim(),
      ...(pic ? { pictureType: pic.type, pictureHash: pic.hash } : v.fromSource ? { pictureFromSource: true } : {}) });
    if (pic) extra = { picture: pic.b64 };
    say(v.st, 'Saving the picture and info…');
    const r = await api('/api/proposals', { action: 'create', ...s, ...extra });
    await payFor(r.proposal, r.pay, go, v.st);
  } catch (e) { console.error(e); say(v.st, friendly(e), 'bad'); }
  finally { go.disabled = false; }
}

/* send the deposit, then tell the server where it is */
async function payFor(p, pay, btn, st) {
  if (!S.wallet) { await connect().catch(e => say(st, friendly(e), 'bad')); if (!S.wallet) return; }
  btn.disabled = true;
  try {
    await libs();
    const to = pay ? pay.to : (p.deposit && p.deposit.to) || (C.props && C.props.payTo);
    if (!to) throw new Error('Couldn’t find reset’s wallet. Reload the page and try again.');
    const lamports = pay ? pay.lamports : String(Math.round(depOf(p) * 1e9));
    const tx = SOL.buildDeposit({ w3: S.w3, wallet: S.wallet, to, lamports, memo: pay ? pay.memo : `reset proposal ${p.id}` });
    const sig = await SOL.signAndSend({ w3: S.w3, conn: S.conn, provider: S.provider, wallet: S.wallet, tx, units: 20_000,
      onStatus: (t, sg) => { if (sg) remember(p.id, { mint: MINT, sig: sg }); say(st, t === 'Approve it in your wallet…' ? `Approve the ${Number(lamports) / 1e9} SOL deposit in your wallet…` : t, '', sg ? ['View transaction', links.tx(sg)] : null); } });
    await confirmPaid(p, sig, btn, st);
  } catch (e) {
    console.error(e);
    await refreshProps().catch(() => {});
    say(st, friendly(e), 'bad');
  } finally { btn.disabled = false; }
}
async function confirmPaid(p, sig, btn, st) {
  btn.disabled = true;
  try {
    let last;
    for (let i = 0; i < 5; i++) {
      try { await api('/api/proposals', { action: 'paid', mint: MINT, id: p.id, ...(sig ? { sig } : {}) }); last = null; break; }
      catch (e) { last = e; if (e.status !== 402) break; await new Promise(r => setTimeout(r, 2500)); }
    }
    if (last) throw last;
    remember(p.id, null);
    await refreshProps();
    note(`**Proposed.** Your ${depOf(p)} SOL deposit is in, so it’s the dev’s call now. You get it back whatever the dev decides.`);
  } catch (e) { console.error(e); say(st, friendly(e), 'bad'); }
  finally { btn.disabled = false; }
}

async function decide(p, approve, btn, st) {
  if (PREVIEW) return say(st, 'This is a design preview. Approving and rejecting turn on in the real site.');
  if (!S.wallet) { await connect().catch(e => say(st, friendly(e), 'bad')); if (!S.wallet) return; }
  btn.disabled = true;
  try {
    say(st, approve ? 'Sign in your wallet to approve it (no fee). reset applies the change…' : 'Sign in your wallet to reject it (no fee)…');
    const s = await signed('Decide on a change', { mint: MINT, id: p.id, approve });
    const r = await api('/api/proposals', { action: 'decide', ...s });
    const landed = r.refund && r.refund.state === 'refunded';
    const sent = landed ? ' The deposit went back to whoever proposed it.' : ' The deposit is on its way back to whoever proposed it.';
    if (r.applied) { say(st, `Approved. The coin is now $${p.symbol}. Same CA.${sent}`, 'ok', r.sig ? ['View transaction', links.tx(r.sig)] : null); setTimeout(() => load(), 1500); return; }
    await refreshProps();
    note(`**Rejected** $${p.symbol}.${sent}`);
  } catch (e) { console.error(e); say(st, friendly(e), 'bad'); btn.disabled = false; }
}

onWallet(() => { if (C.coin) { renderChange(); renderClaim(); } });
if (!PREVIEW) siteConfig().catch(() => {});
load();
