/* Shared by every page: the menu and wallet button, calls to our /api, the coin list, and small formatting helpers. */
import CONFIG from './config.js';
import { mountFlaps } from './flap.js';
import { dive } from './sea.js';
import { startNav, navigate as goTo } from './nav.js';
import * as SOL from './sol.js';
import { DEMO } from './demo.js';

export const T = window.RESET_TEST || {};                 // only used by automated tests
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const PREVIEW = !!CONFIG.preview;
export const S = { w3: null, d: null, BN: null, conn: null, provider: null, wallet: null, cfg: null };
const listeners = new Set();
/* what belongs to the page on screen, undone when another page is swapped in (js/nav.js): its wallet listeners and
   anything it asked to have cleaned up */
let pageListeners = [], pageLeave = [];
export const onLeave = fn => { pageLeave.push(fn); };
/* true until another page is swapped in: async work checks it before drawing, so it never draws on the next page */
export function stillHere() { let on = true; onLeave(() => { on = false; }); return () => on; }
function leavePage() {
  for (const cb of pageListeners) listeners.delete(cb);
  for (const fn of pageLeave) { try { fn(); } catch (e) { console.error(e); } }
  pageListeners = []; pageLeave = [];
  if (!PREVIEW) note('');
}
/* go to another of reset's pages: swapped in place when possible */
export const navigate = href => goTo(href);

/* ---------- small helpers ---------- */
export function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k === 'style') e.style.cssText = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
}
/* a picture as a CSS background. Given several, they're layered in order, so while the first is loading (or if it
   never does) the next one shows. */
const cssUrl = u => `url("${String(u).replace(/["\\\n]/g, encodeURIComponent)}")`;
export const bg = url => {
  const list = (Array.isArray(url) ? url : [url]).filter(Boolean);
  return list.length ? `background-image:${list.map(cssUrl).join(', ')}` : '';
};
/* the first of these pictures that actually loads, in order (each gets 6 seconds), or null */
export function firstImage(list) {
  const tries = (list || []).filter(Boolean).map(u => new Promise(ok => {
    const i = new Image(), t = setTimeout(() => ok(false), 6000);
    i.onload = () => { clearTimeout(t); ok(i.naturalWidth > 0); };
    i.onerror = () => { clearTimeout(t); ok(false); };
    i.src = u;
  }));
  return (async () => { for (let k = 0; k < tries.length; k++) if (await tries[k]) return list.filter(Boolean)[k]; return null; })();
}
/* show a coin's picture on el: every candidate layered at once, then only the first that loads */
export function showImage(node, list) {
  list = (Array.isArray(list) ? list : [list]).filter(Boolean);
  node.style.backgroundImage = list.length ? list.map(cssUrl).join(', ') : 'none';
  if (list.length > 1) firstImage(list).then(u => { if (u && node.isConnected) node.style.backgroundImage = cssUrl(u); });
}
export const isAddr = s => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(s || ''));
export const short = pk => { const s = String(pk || ''); return s.length > 10 ? s.slice(0, 4) + '…' + s.slice(-4) : s; };
/* ---------- the starting market cap: $5K on every coin (the server sets it in SOL at launch, from SOL's price) ---------- */
export const START_USD = 5000;
export function liveStart(paint) { paint(fmtCap(START_USD)); return () => {}; }
/* a starting market cap, short: $4.5K, $12K, $1.2M */
export function fmtCap(n) {
  if (!(n >= 0)) return '—';
  if (n >= 1e6) return '$' + +(n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M';
  if (n >= 1e3) return '$' + +(n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'K';
  return '$' + Math.round(n);
}
export function fmtUsd(n) {
  if (!(n >= 0)) return '—';
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e5) return '$' + (n / 1e3).toFixed(0) + 'K';
  if (n >= 1e4) return '$' + (n / 1e3).toFixed(1) + 'K';
  if (n >= 1e3) return '$' + (n / 1e3).toFixed(2) + 'K';
  return '$' + n.toFixed(0);
}
export function fmtSol(n, d = 2) { return fmtAmt(n, 'SOL', d); }
/* an amount of SOL or of a coin's pairing token ("12.5 TSLAx") */
export function fmtAmt(n, sym = 'SOL', d = 2) {
  if (!(n >= 0)) return '—';
  const s = n >= 1000 ? Math.round(n).toLocaleString('en-US') : n.toFixed(n < 1 ? Math.min(6, d + 2) : d).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return s + ' ' + sym;
}
/* fees in SOL (or a pairing token): 3 decimals under 10, 2 from 10 to 100, 1 from 100 */
export function fmtFees(n, sym = 'SOL') {
  if (!(n >= 0)) return '—';
  return `${n.toLocaleString('en-US', { minimumFractionDigits: n < 10 ? 3 : n < 100 ? 2 : 1, maximumFractionDigits: n < 10 ? 3 : n < 100 ? 2 : 1 })} ${sym}`;
}
/* a pairing token's dollar price: $361.58, $1.00, $0.0412 */
export function fmtTokUsd(n) {
  if (!(n > 0)) return '';
  return '$' + (n >= 1 ? n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : n.toPrecision(3));
}
export function fmtPrice(n) {
  if (!(n > 0)) return '—';
  if (n >= 1) return '$' + n.toFixed(2);
  const s = n.toPrecision(3);                             // e.g. 0.00000219
  return '$' + (s.includes('e') ? Number(s).toFixed(12).replace(/0+$/, '') : s);
}
export function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return Math.floor(s / 86400) + 'd ago';
}
export const qs = name => new URLSearchParams(location.search).get(name);
export const links = {
  tx: sig => `https://solscan.io/tx/${sig}`,
  account: a => `https://solscan.io/account/${a}`,
  token: m => `https://solscan.io/token/${m}`,
  jup: m => `https://jup.ag/tokens/${m}`,
  gmgn: m => `https://gmgn.ai/sol/token/${m}`,
  // the design preview runs inside a viewer that drops ?query strings, so it links coins by #hash
  coin: m => PREVIEW ? `coin.html#${encodeURIComponent(m)}` : `coin.html?m=${encodeURIComponent(m)}`,
};
/* Load something for a page without ever showing an error banner: a failure is logged and tried again a few times,
   a little later each time. Real problems with the server show in the admin panel's setup checks, not to visitors. */
export function quietly(fn, { tries = 4, wait = 6000, here = () => true } = {}) {
  let n = 0;
  const go = () => Promise.resolve().then(fn).catch(e => {
    console.error(e);
    if (++n < tries && here()) setTimeout(go, wait * n);
  });
  return go();
}

export function friendly(e) {
  const m = String(e && (e.message || e) || '');
  if (e && (e.code === 4001 || /reject|cancel|declin|denied/i.test(m))) return 'You cancelled it in your wallet. Nothing was sent.';
  if (/insufficient (funds|lamports)|0x1\b|debit an account/i.test(m)) return 'Not enough SOL in this wallet for that.';
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return 'Couldn’t reach the server. Check your connection and try again.';
  // a fault in the page's own code is never shown as it is: it means nothing to anyone (it's in the console)
  if (e instanceof TypeError || e instanceof ReferenceError || e instanceof SyntaxError || e instanceof RangeError
    || /Cannot (read|set) propert|is not (a function|defined|iterable)|undefined|null|\bat \w+ \(/i.test(m)) {
    console.error(e);
    return 'Something went wrong on this page. Reload it and try again.';
  }
  return m.length > 300 ? m.slice(0, 300) + '…' : m || 'Something went wrong.';
}

/* ---------- our API ---------- */
async function call(path, body) {
  const f = T.fetch || fetch;
  const r = await f(CONFIG.api + path, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const err = new Error(j.error || `The server said no (${r.status}).`); err.status = r.status; throw err; }
  return j;
}
/* Answers to reads are kept for 20 seconds, so going back to a page you just saw (or one fetched ahead while the
   pointer rested on its link) fills in at once. Anything sent clears them, as it may change what pages show. */
const reads = new Map();
const copy = j => (typeof structuredClone === 'function' ? structuredClone(j) : JSON.parse(JSON.stringify(j)));
export function api(path, body) {
  if (body !== undefined) { reads.clear(); return call(path, body); }
  const c = reads.get(path);
  if (c && Date.now() - c.at < 20_000) return c.p.then(copy);
  const p = call(path);
  reads.set(path, { at: Date.now(), p });
  p.catch(() => { if (reads.get(path) && reads.get(path).p === p) reads.delete(path); });
  return p.then(copy);
}
let cfgP = null, cfgAt = 0;
export function siteConfig() {
  if (PREVIEW) return Promise.reject(new Error('The design preview has no server.'));
  if (!cfgP || Date.now() - cfgAt > 60_000) { cfgAt = Date.now(); cfgP = api('/api/config').then(c => (S.cfg = c)).catch(e => { cfgP = null; throw e; }); }
  return cfgP;
}

/* Right after block0, reset takes the block0 tax and hands the coin's fees (and on Dev coins the rename rights) to
   the dev. The server answers 425 until the launch has landed and block0 is over. */
export async function settleLaunch({ ticket, sig, tries = 15, onWait }) {
  for (let i = 0; i < tries; i++) {
    try { return await api('/api/launch', { action: 'settle', ticket, sig }); }
    catch (e) { if (e.status !== 425 || i === tries - 1) throw e; if (onWait) onWait(i); await new Promise(r => setTimeout(r, 2500)); }
  }
}

/* ---------- Solana libraries (loaded on demand from esm.sh) ---------- */
let libsP = null;
export function libs() {
  if (!libsP) libsP = SOL.loadLibs().then(({ w3, dbc, BN }) => {
    S.w3 = w3; S.d = dbc; S.BN = BN;
    S.conn = new w3.Connection(T.rpcUrl || new URL(CONFIG.api + '/api/rpc', location.href).href, { commitment: 'confirmed' });
    if (T.onConn) T.onConn(S.conn);
    return S;
  }).catch(e => { libsP = null; throw e; });
  return libsP;
}

/* ---------- the coin list ----------
   The registry (/api/coins) says which coins launched here; names, pictures, curve and price are read live from
   Solana, and 24h volume (for Trending) and post-graduation prices come from DexScreener. */
export async function loadCoins() {
  if (PREVIEW) return DEMO.map(c => ({ ...c }));
  const j = await api('/api/coins');
  return (j.coins || []).map(c => ({ ...c }));
}
export async function enrichCoins(list, { market = true } = {}) {
  if (PREVIEW || !list.length) return list;
  await libs();
  const f = T.fetch || fetch;
  const quotes = quotesOf(list);
  const [metas, pools, usd, dex, qUsd] = await Promise.all([
    SOL.readCoins(S.w3, S.conn, list.map(c => c.mint)).catch(() => new Map()),
    SOL.readPools(S.d, S.conn, list.filter(c => c.pool).map(c => c.pool), quotes).catch(() => new Map()),
    SOL.solUsd(f),
    market ? SOL.dexStats(list.map(c => c.mint), f).catch(() => new Map()) : new Map(),
    quotePrices(list),
  ]);
  await Promise.all(list.map(async c => {
    const m = metas.get(c.mint);
    if (m) { c.name = m.name; c.symbol = m.symbol; c.uri = m.uri; }
    const info = await SOL.fetchInfo(c.uri, f);
    if (typeof info.image === 'string') c.image = info.image;
    const p = pools.get(c.pool);
    const u = c.quote && c.quote.mint ? qUsd.get(c.quote.mint) : usd;   // the pairing token's dollar price
    // fees paid, always in SOL: a paired coin's (counted in its pairing token) at today's prices, or none without them
    const feesSol = !p || p.feesSol == null ? null : !c.quote ? p.feesSol : u && usd ? p.feesSol * u / usd : null;
    if (p) Object.assign(c, { unit: p.unit, curvePct: p.curvePct, raisedSol: p.raisedSol, feesSol, thresholdSol: p.thresholdSol, migrated: p.migrated, mcapSol: p.mcapSol, mcapUsd: u ? p.mcapSol * u : null });
    const x = dex.get(c.mint);
    if (x) {
      c.vol24Usd = x.vol24Usd;
      if (c.migrated && x.mcapUsd > 0) c.mcapUsd = x.mcapUsd;   // after graduation the price lives in the Meteora pool
    }
  }));
  return list;
}

/* coins paired with something other than SOL: { [pool]: { symbol, decimals } }, for readPools */
export function quotesOf(list) {
  const q = {};
  for (const c of list) if (c.pool && c.quote && c.quote.mint) q[c.pool] = { symbol: c.quote.symbol, decimals: c.quote.decimals };
  return q;
}
/* dollar prices of the pairing tokens these coins use (not SOL): Map mint → $ */
export async function quotePrices(list) {
  const mints = [...new Set(list.filter(c => c.quote && c.quote.mint).map(c => c.quote.mint))];
  const out = new Map();
  // one call for all of them; whatever comes back without a price is asked for once more, a moment later
  for (let attempt = 0; attempt < 2; attempt++) {
    const want = mints.filter(m => !out.has(m));
    if (!want.length) break;
    if (attempt) await new Promise(r => setTimeout(r, 1500));
    for (let i = 0; i < want.length; i += 20) {
      const j = await call('/api/token?price=' + want.slice(i, i + 20).join(',')).catch(() => null);
      for (const [m, v] of Object.entries((j && j.prices) || {})) if (v > 0) out.set(m, v);
    }
  }
  return out;
}

/* ---------- wallet ---------- */
/* The wallets this browser has, by name. Connect wallet opens a menu of them; the one picked is remembered, so a
   reload reconnects to it quietly. Sign out forgets it: until you pick a wallet again nothing reconnects by itself,
   and picking it again asks the wallet to confirm (Phantom shows its sign-in request), even if it trusts the site. */
const WALLETS = [
  ['Phantom', () => window.phantom && window.phantom.solana],
  ['Solflare', () => window.solflare && window.solflare.isSolflare && window.solflare],
  ['Backpack', () => window.backpack && window.backpack.solana],
];
const PICK_KEY = 'reset:walletName', OUT_KEY = 'reset:signedOut';
const store = { get: k => { try { return localStorage.getItem(k) || ''; } catch { return ''; } }, set: (k, v) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch { /* storage off */ } } };
const found = () => WALLETS.map(([name, get]) => [name, get()]).filter(([, p]) => p);
function provider(name = store.get(PICK_KEY)) {
  if (T.provider) return T.provider;
  const list = found();
  const hit = list.find(([n]) => n === name) || list[0];
  return hit ? hit[1] : (window.solana && window.solana.connect ? window.solana : null);
}
export const onWallet = cb => { listeners.add(cb); pageListeners.push(cb); if (S.wallet) cb(S.wallet); };
function emit() { for (const cb of listeners) { try { cb(S.wallet); } catch (e) { console.error(e); } } }

/* The wallet button remembers what it showed (for this tab only), so the next page shows it straight away instead of
   flashing "Connect wallet" while the wallet reconnects. */
const WALLET_KEY = 'reset:wallet';
function remember(text) { try { if (text) sessionStorage.setItem(WALLET_KEY, text); else sessionStorage.removeItem(WALLET_KEY); } catch { /* storage off */ } }
function recall() { try { return sessionStorage.getItem(WALLET_KEY) || ''; } catch { return ''; } }

async function paintWallet() {
  const b = $('#wallet');
  if (!b) return;
  if (!S.wallet) { b.textContent = 'Connect wallet'; b.classList.remove('on'); b.title = ''; remember(''); return; }
  const who = short(S.wallet);
  b.classList.add('on');
  if (!b.textContent.startsWith(who)) b.textContent = who;   // keep the remembered balance until the new one is in
  b.title = 'Your wallet';
  try { const l = await S.conn.getBalance(S.wallet); b.textContent = `${who} · ${(l / 1e9).toFixed(2)} SOL`; } catch { /* leave it */ }
  remember(b.textContent);
}
export const refreshWallet = paintWallet;

/* Connect: quiet (on page load) only reconnects a wallet that was picked and not signed out of. Otherwise the menu
   of wallets opens and this waits for a pick. */
export async function connect({ quiet = false, name = '' } = {}) {
  if (PREVIEW) { if (!quiet) note('This is a design preview, so wallets are off.'); return null; }
  if (quiet && (store.get(OUT_KEY) || !store.get(PICK_KEY))) return null;
  if (!quiet && !name && !T.provider) return pickWallet();
  const p = provider(name || undefined);
  if (!p) { if (!quiet) note('No Solana wallet found in this browser. Install Phantom or Solflare, then reload.'); return null; }
  await libs();
  let pk = null;
  if (!quiet && store.get(OUT_KEY) && typeof p.signIn === 'function') {
    // after Sign out the wallet asks again: a sign-in request (shown in full by the wallet, and nothing is sent)
    const r = await p.signIn({ domain: location.host, statement: 'Sign in to reset.' });
    pk = (r && (r.address || r.publicKey)) || p.publicKey;
  } else {
    const r = await p.connect(quiet ? { onlyIfTrusted: true } : undefined);
    pk = (r && r.publicKey) || p.publicKey;
  }
  if (!pk) return null;
  S.provider = p;
  S.wallet = new S.w3.PublicKey(typeof pk === 'string' ? pk : pk.toBase58 ? pk.toBase58() : String(pk));
  if (name) store.set(PICK_KEY, name);
  store.set(OUT_KEY, '');
  if (p.on && !p.__reset) {
    p.__reset = true;
    p.on('accountChanged', k => { if (S.provider !== p) return; S.wallet = k ? new S.w3.PublicKey(String(k)) : null; paintWallet(); emit(); });
    p.on('disconnect', () => { if (S.provider !== p) return; S.wallet = null; paintWallet(); emit(); });
  }
  paintWallet(); emit();
  return S.wallet;
}

export async function signOut() {
  const p = S.provider;
  store.set(OUT_KEY, '1');
  S.wallet = null; S.provider = null;
  paintWallet(); emit();
  if (p && p.disconnect) await p.disconnect().catch(() => {});
}

/* the menu under the wallet button: the wallets to pick from, or (connected) Copy address and Sign out */
let menu = null, waiting = null;
function closeMenu(result = null) {
  if (menu) { menu.remove(); menu = null; }
  const b = $('#wallet'); if (b) b.setAttribute('aria-expanded', 'false');
  if (waiting) { const w = waiting; waiting = null; w(result); }
}
function openMenu(items) {
  closeMenu();
  const b = $('#wallet');
  if (!b) return;
  menu = el('div', { class: 'wmenu', role: 'menu' }, ...items);
  b.after(menu);
  b.setAttribute('aria-expanded', 'true');
  const first = menu.querySelector('button, a'); if (first) first.focus();
}
function pickWallet() {
  const list = found();
  const item = ([n]) => { const x = el('button', { type: 'button', role: 'menuitem', class: 'wm-i' }, el('b', { text: n }), el('span', { text: 'Detected' })); x.addEventListener('click', () => { const w = waiting; waiting = null; closeMenu(); connect({ name: n }).then(w, e => { note(friendly(e)); w(null); }); }); return x; };
  openMenu([
    el('div', { class: 'wm-h', text: 'Connect a wallet' }),
    ...(list.length ? list.map(item) : [el('a', { class: 'wm-i', role: 'menuitem', href: 'https://phantom.com/download', target: '_blank', rel: 'noopener' }, el('b', { text: 'Get Phantom' }), el('span', { text: 'No wallet found' }))]),
  ]);
  return new Promise(ok => { waiting = ok; });
}
function walletMenu() {
  const addr = S.wallet ? S.wallet.toBase58() : '';
  const copy = el('button', { type: 'button', role: 'menuitem', class: 'wm-i' }, el('b', { text: 'Copy address' }), el('span', { text: short(addr) }));
  copy.addEventListener('click', async () => { try { await navigator.clipboard.writeText(addr); copy.lastChild.textContent = 'Copied'; setTimeout(closeMenu, 700); } catch { note(addr); closeMenu(); } });
  const out = el('button', { type: 'button', role: 'menuitem', class: 'wm-i' }, el('b', { text: 'Sign out' }));
  out.addEventListener('click', () => { closeMenu(); signOut(); });
  openMenu([copy, out]);
}
if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('pointerdown', e => { if (menu && !menu.contains(e.target) && e.target.id !== 'wallet') closeMenu(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && menu) { closeMenu(); const b = $('#wallet'); if (b) b.focus(); } });
}

/* The $RESET link in the menu opens $RESET's page here (our own chart) once its CA is set in the admin panel. */
function houseLinks() {
  const as = $$('a[data-house]:not([data-ready])');
  if (!as.length) return;
  for (const a of as) a.dataset.ready = '';
  const soon = e => { e.preventDefault(); note('**$RESET isn’t live yet.** Its chart opens here the moment it launches.'); };
  for (const a of as) a.addEventListener('click', soon);
  if (PREVIEW) return;
  siteConfig().then(cfg => {
    if (!cfg.houseMint) return;
    for (const a of as) { a.removeEventListener('click', soon); a.href = links.coin(cfg.houseMint); }
  }).catch(() => {});
}

/* a Copy CA button: copies the coin's address, says "Copied" for a moment. In the preview the coins are made up. */
export function copyButton(mint, { cls = 'chip cp' } = {}) {
  const b = el('button', { class: cls, type: 'button', text: 'Copy CA', title: PREVIEW ? 'Example coin' : mint, 'aria-label': `Copy the CA${PREVIEW ? '' : ' ' + mint}` });
  b.addEventListener('click', async e => {
    e.preventDefault(); e.stopPropagation();
    if (PREVIEW || !isAddr(mint)) return note('Example coin: there’s no CA to copy.');
    try { await navigator.clipboard.writeText(mint); b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy CA'; }, 1500); }
    catch { note(mint); }
  });
  return b;
}

/* The top notice bar is switched off for good: nothing is ever shown there. Messages that matter sit next to the
   button that caused them, and anything serious goes to the admin panel. What would have shown is only logged. */
export function note(text) {
  const n = $('#note');
  if (n) n.hidden = true;
  if (text) console.info('[reset]', String(text).replace(/\*\*/g, ''));
}

/* Every page's script starts with this. The first time it sets up what lives across pages (the menu, the wallet, the
   water, page switching); after a switch it only does what's new on the page. */
let started = false;
export function initPage() {
  houseLinks();
  dive(document.body.dataset.page);
  if (started) { if (PREVIEW) previewNote(); return; }
  started = true;
  for (const r of $$('.top, .foot')) mountFlaps(r, { animate: false });
  startNav({ leave: leavePage, warm });
  const b = $('#wallet');
  if (b) {
    b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false');
    b.addEventListener('click', () => {
      if (menu) return closeMenu();
      if (S.wallet) return walletMenu();
      connect().catch(e => note(friendly(e)));
    });
  }
  if (PREVIEW) previewNote();
  else {
    const was = recall();
    if (b && was) { b.textContent = was; b.classList.add('on'); }
    connect({ quiet: true }).then(w => { if (!w) paintWallet(); }, () => paintWallet());
  }
}

const previewNote = () => note(`**Design preview.** The coins${CONFIG.exampleSolUsd ? ` and SOL’s price ($${CONFIG.exampleSolUsd})` : ''} here are examples, and launching and wallets are off.`);

/* a head start on the data a page shows, while the pointer rests on a link to it */
function warm(u) {
  if (PREVIEW) return;
  const file = u.pathname.replace(/^.*\//, ''), m = u.searchParams.get('m');
  siteConfig().catch(() => {});
  if (file === 'explore.html' || file === '' || file === 'index.html') api('/api/coins').catch(() => {});
  if (file === 'coin.html' && m && isAddr(m)) api('/api/coins?m=' + encodeURIComponent(m)).catch(() => {});
}
