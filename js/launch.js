/* The launch page: the form, the live ticket, and the launch itself.
   Launch steps: upload the picture + info (signed by the wallet) → our server builds the launch transactions with the
   4% dev cap and the block0 tax baked in, and co-signs them → the wallet approves → we send them → our server
   "settles" the coin right after block0 (takes the block0 tax, hands the fees and rename rights to the dev) →
   the coin's page. */
import CONFIG from './config.js';
import { $, S, PREVIEW, T, el, fmtUsd, firstImage, initPage, connect, onWallet, note, friendly, libs, siteConfig, api, fmtAmt, fmtTokUsd, showImage, links, refreshWallet, settleLaunch, liveStart, navigate } from './common.js';
import { mountFlaps, clean } from './flap.js';
import * as SOL from './sol.js';
import { mountSplits } from './split.js';

initPage();
mountFlaps();
mountSplits();
const board = $('#tkFlap');

const F = {
  name: $('#name'), sym: $('#sym'), desc: $('#desc'), pic: $('#pic'), x: $('#x'), web: $('#web'),
  devBuy: $('#devBuy'),
};
let picUrl = '', busy = false, maxDev = null, solMaxDev = null;
let pair = null;                                             // the pairing token picked ({ mint, symbol, decimals, … }); null is SOL
const unitSym = () => 'SOL';                                 // the dev buy is always typed in SOL
const fmtU = (n, d) => fmtAmt(n, 'SOL', d);
/* a token pair's dev buy: the SOL typed, swapped into the token just before the launch; about this much of it */
const inToken = sol => (pair && pair.usd > 0 && S.cfg && S.cfg.solUsd ? sol * S.cfg.solUsd / pair.usd : null);
const DEV_PCT = 4;
const PAUSED = 'Launching isn’t available right now. Try again in a little while.';
const parseNum = s => { const t = String(s).trim().replace(',', '.'); return /^\d*\.?\d+$/.test(t) ? Number(t) : NaN; };

/* ---------- counters + live ticket ---------- */
function counter(input, out, max) {
  const upd = () => { const n = SOL.byteLen(input.value.trim()); out.textContent = `${n}/${max}`; out.classList.toggle('over', n > max); };
  input.addEventListener('input', upd); upd();
}
counter(F.name, $('#nameN'), SOL.LIMITS.name);
counter(F.sym, $('#symN'), SOL.LIMITS.symbol);
counter(F.desc, $('#descN'), SOL.LIMITS.desc);

F.name.addEventListener('input', () => { $('#tkName').textContent = F.name.value.trim() || 'Your coin'; paintGo(); });
F.sym.addEventListener('input', () => {
  const v = clean(F.sym.value).replace(/ /g, '');
  if (v !== F.sym.value) { const p = F.sym.selectionStart; F.sym.value = v; F.sym.setSelectionRange(p, p); }
  board.classList.toggle('ph', !v);
  board.textContent = '$' + (v || 'TICKER');
  paintGo();
});
F.pic.addEventListener('change', () => {
  const f = F.pic.files[0];
  if (picUrl) URL.revokeObjectURL(picUrl);
  picUrl = f ? URL.createObjectURL(f) : '';
  for (const box of [$('#thumb'), $('#tkImg')]) { box.style.backgroundImage = picUrl ? `url("${picUrl}")` : ''; box.classList.toggle('has', !!picUrl); }
  $('#picN').textContent = f ? `${f.name} · ${(f.size / 1024).toFixed(0)} KB` : 'PNG, JPG, WebP or GIF, under 2 MB';
  paintGo();
});
/* the starting market cap, in dollars, live (the ticket) */
const setSolPrice = liveStart(v => { $('#kvOpen').textContent = v; });
F.devBuy.addEventListener('input', () => {
  const v = parseSol(F.devBuy.value);
  const tk = v > 0 ? inToken(v) : null;
  $('#payDev').textContent = v > 0 ? fmtU(v, 3) + (tk ? ` → ≈ ${fmtAmt(tk, pair.symbol, 4)}` : '') : 'None';
  const over = maxDev != null && v > maxDev;
  $('#devHint').classList.toggle('bad', over || Number.isNaN(v));
  $('#devHint').textContent = Number.isNaN(v) ? `Enter an amount in ${unitSym()}, like 0.5.` : over ? `That’s over ${DEV_PCT}% of the supply. The most you can buy is ${fmtU(maxDev, 3)}.` : devHintText();
  paintGo();
});
const parseSol = s => String(s).trim() ? parseNum(s) : 0;
const devHintText = () => (maxDev != null ? `Up to ${DEV_PCT}% of the supply: at most ${fmtU(maxDev, 3)}. You pay the normal fee, not the block0 tax.` : `Up to ${DEV_PCT}% of the supply. You pay the normal fee, not the block0 tax.`)
  + (pair ? ` Your SOL is swapped to ${pair.symbol} on Jupiter first, in its own transaction, then the launch buys with it.` : '');

function setMaxDev(v) {
  maxDev = v > 0 ? v : null;
  F.devBuy.placeholder = maxDev ? `0 to ${fmtU(maxDev, 2).replace(' ' + unitSym(), '')}` : '0';
  F.devBuy.dispatchEvent(new Event('input'));
}

/* ---------- the pairing token: SOL, or anything Meteora's curve can pair with (stocks, stablecoins, other coins) ---------- */
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const isAddr = t => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(t);
let pairBusy = false, tab = 'all', lists = {}, searchSeq = 0;
let solToken = { mint: 'So11111111111111111111111111111111111111112', symbol: 'SOL', name: 'Solana', image: null };
const P = { btn: $('#pairBtn'), panel: $('#pairPanel'), q: $('#pairQ'), list: $('#pairList'), hint: $('#pairHint') };
const PAIR_HINT = P.hint.textContent;
/* a token's logo: every picture it has, first that loads wins; its first letter shows until one does (or if none do) */
function icon(node, t) {
  const list = [...(t.images || []), t.image].filter((u, i, a) => u && a.indexOf(u) === i);
  node.textContent = (t.symbol || '?').slice(0, 1);
  node.classList.remove('has');
  node.style.backgroundImage = 'none';
  if (!list.length) return;
  const want = list.join(' ');
  node.dataset.want = want;
  firstImage(list).then(u => {
    if (!u || node.dataset.want !== want) return;          // nothing loaded, or the token changed meanwhile
    showImage(node, [u]);
    node.classList.add('has');
  });
}
function openPanel(open) {
  P.panel.hidden = !open; P.btn.setAttribute('aria-expanded', String(open));
  if (open) { P.q.focus(); if (!P.q.value.trim()) showTab(tab); }
}
P.btn.addEventListener('click', () => openPanel(P.panel.hidden));
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !P.panel.hidden) { openPanel(false); P.btn.focus(); } });
for (const b of P.panel.querySelectorAll('[data-tab]')) b.addEventListener('click', () => { P.q.value = ''; showTab(b.dataset.tab); });

const CHECK = 'M4.5 8.2 7 10.6l4.6-5.2';                     // a tick in a circle: an xStock, a Backpack stock, or one of pump.fun's or Float's pairs
function rows(tokens, empty) {
  P.list.replaceChildren();
  if (!tokens.length) { P.list.append(el('li', { class: 'empty' }, empty)); return; }
  for (const t of tokens) {
    const pi = el('span', { class: 'pi', 'aria-hidden': 'true' });
    icon(pi, t);
    const cur = (pair ? pair.mint : SOL_MINT) === t.mint, pasted = t.name === 'Use this address';
    const name = el('b', {}, t.mint === SOL_MINT ? 'Solana' : t.name || t.symbol || t.mint.slice(0, 4));   // SOL is the default, not "Wrapped SOL"
    if (t.verified) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 16 16'); svg.setAttribute('class', 'vf'); svg.setAttribute('aria-label', 'Verified');
      const c = document.createElementNS(svg.namespaceURI, 'circle'); c.setAttribute('cx', 8); c.setAttribute('cy', 8); c.setAttribute('r', 7.5);
      const pth = document.createElementNS(svg.namespaceURI, 'path'); pth.setAttribute('d', CHECK);
      svg.append(c, pth); name.append(svg);
    }
    const b = el('button', { type: 'button', role: 'option', 'aria-selected': String(cur) },
      pi, el('span', { class: 'pn' }, name, el('small', {}, pasted ? 'Paste: check this address' : t.symbol)),
      el('span', { class: 'pm' }, el('b', {}, t.mcap > 0 ? fmtUsd(t.mcap) : pasted ? '' : fmtTokUsd(t.usd)), t.liquidity > 0 ? el('small', {}, `Liquidity · ${fmtUsd(t.liquidity)}`) : null));
    b.addEventListener('click', () => choose(t));
    P.list.append(el('li', {}, b));
  }
}
async function load(key, path, pick = j => j.tokens) {
  if (!lists[key]) lists[key] = api(path).then(pick).catch(e => { delete lists[key]; throw e; });
  return lists[key];
}
/* SOL's logo comes with the pair list (Jupiter's), so the button shows the real one, not a stand-in */
function solLogo(j) {
  const t = j && (j.tokens || []).find(x => x.mint === SOL_MINT);
  if (!t || !t.image) return;
  solToken = { ...solToken, image: t.image };
  if (!pair) icon($('#pairImg'), solToken);
}
const TAB_NAMES = { all: 'All', stock: 'Stocks', crypto: 'Crypto', meme: 'Memes' };
function source(j) {
  const all = (j && j.tokens) || [];
  for (const b of P.panel.querySelectorAll('[data-tab]')) {
    const n = b.dataset.tab === 'all' ? all.length : all.filter(t => t.kind === b.dataset.tab).length;
    b.textContent = `${TAB_NAMES[b.dataset.tab]} · ${n.toLocaleString('en-US')}`;
  }
}
async function showTab(name) {
  tab = name;
  for (const b of P.panel.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === name));
  const seq = ++searchSeq;
  P.list.replaceChildren(el('li', { class: 'empty' }, 'Loading…'));
  try {
    const j = await load('pairs', '/api/token?list=pairs', x => x);
    if (seq !== searchSeq) return;
    source(j); solLogo(j);
    rows(j.tokens.filter(t => name === 'all' || t.kind === name), 'Nothing here right now.');
  } catch (e) { if (seq === searchSeq) rows([], PREVIEW ? 'The list turns on in the real site.' : 'Couldn’t load the list. Try again.'); }
}
let qTimer = 0;
P.q.addEventListener('input', () => {
  clearTimeout(qTimer);
  const text = P.q.value.trim();
  if (!text) return showTab(tab);
  qTimer = setTimeout(async () => {
    const seq = ++searchSeq;
    P.list.replaceChildren(el('li', { class: 'empty' }, 'Searching…'));
    try {
      let tokens = (await api('/api/token?q=' + encodeURIComponent(text))).tokens;
      // a pasted address Jupiter doesn't know can still be checked on-chain
      if (isAddr(text) && !tokens.some(t => t.mint === text)) tokens = [{ mint: text, symbol: text.slice(0, 4) + '…', name: 'Use this address', image: null }, ...tokens];
      if (seq === searchSeq) rows(tokens, 'No tokens with a price match that.');
    } catch { if (seq === searchSeq) rows([], PREVIEW ? 'Search turns on in the real site.' : 'Search didn’t work. Try again.'); }
  }, 250);
});

function applyPair(t) {
  pair = t && t.mint !== SOL_MINT ? t : null;
  const shown = pair || solToken;
  $('#pairSym').textContent = shown.symbol;
  $('#pairName').textContent = shown.name || '';
  $('#pairUsd').textContent = fmtTokUsd(pair ? pair.usd : S.cfg && S.cfg.solUsd);
  icon($('#pairImg'), shown);
  $('#devUnit').textContent = unitSym();
  $('#kvPair').textContent = shown.symbol;
  setMaxDev(pair ? (pair.usd > 0 && S.cfg && S.cfg.solUsd ? Math.floor(pair.maxDev * pair.usd / S.cfg.solUsd * 0.98 * 1000) / 1000 : null) : solMaxDev);
}
async function choose(t) {
  openPanel(false);
  if ((pair ? pair.mint : SOL_MINT) === t.mint) return;
  if (t.mint === SOL_MINT) { applyPair(null); P.hint.textContent = PAIR_HINT; P.hint.classList.remove('bad'); return; }
  pairBusy = true; P.btn.disabled = true;
  P.hint.classList.remove('bad'); P.hint.textContent = `Checking ${t.symbol} can pair with a curve…`;
  try {
    if (PREVIEW) throw new Error('Pairing checks turn on in the real site.');
    const r = await api('/api/token?pair=' + t.mint);
    if (!r.ok) throw new Error(r.reason || 'That token can’t be a pairing asset.');
    applyPair({ ...r.quote, images: [t.image, ...(r.quote.images || []), r.quote.image], name: r.quote.name || t.name, usd: r.usd, maxDev: r.maxDev });
    P.hint.textContent = `Paired with ${r.quote.symbol}. It still opens at $5K and graduates where pump.fun’s coins do: about ${S.cfg && S.cfg.solUsd ? fmtAmt(Math.round(r.fill * r.usd / S.cfg.solUsd), 'SOL', 0) : fmtAmt(r.fill, r.quote.symbol, 2)} fills the curve. Fees and holder payouts come in ${r.quote.symbol}. You still enter your dev buy in SOL: it’s swapped to ${r.quote.symbol} for you.`;
  } catch (e) {
    P.hint.classList.add('bad');
    P.hint.textContent = friendly(e);
  } finally { pairBusy = false; P.btn.disabled = false; paintGo(); }
}

/* the side column (ticket + where the 1% goes) sticks while the form scrolls. When it's taller than the screen, it
   scrolls with the page until its bottom shows, then sticks there. */
const side = $('.ticket');
const stick = () => { side.style.top = Math.min(92, innerHeight - side.offsetHeight - 16) + 'px'; };
new ResizeObserver(stick).observe(side);
addEventListener('resize', stick);

/* ---------- checks ---------- */
function problem() {
  const name = F.name.value.trim(), sym = F.sym.value.trim(), desc = F.desc.value.trim();
  if (!name) return ['Add a name.', F.name];
  if (SOL.byteLen(name) > SOL.LIMITS.name) return ['The name is too long (32 characters max, emoji count as more).', F.name];
  if (!sym) return ['Add a ticker.', F.sym];
  if (sym.length > SOL.LIMITS.symbol) return ['The ticker is too long (10 characters max).', F.sym];
  if (!F.pic.files[0]) return ['Choose a picture.', F.pic];
  if (SOL.byteLen(desc) > SOL.LIMITS.desc) return ['The description is too long (500 characters max).', F.desc];
  const v = parseSol(F.devBuy.value);
  if (Number.isNaN(v)) return [`Enter the dev buy in ${unitSym()}, like 0.5.`, F.devBuy];
  if (maxDev != null && v > maxDev) return [`The dev buy can be at most ${fmtU(maxDev, 3)} (${DEV_PCT}% of the supply).`, F.devBuy];
  if (pairBusy) return ['Wait a second: the pairing token is still being checked.', $('#pairBtn')];
  for (const [inp, re, what] of [[F.x, /^(https?:\/\/)?(www\.)?(x|twitter)\.com\/\S+$/i, 'X link'], [F.web, /^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i, 'website']]) {
    if (inp.value.trim() && !re.test(inp.value.trim())) return [`That ${what} doesn’t look right.`, inp];
  }
  return null;
}
function status(text, kind = '', link) {
  const s = $('#status');
  s.className = 'status' + (kind ? ' ' + kind : '');
  s.textContent = text;
  if (link) { s.append(' '); const a = document.createElement('a'); a.href = link[1]; a.textContent = link[0]; if (/^https?:/.test(link[1])) { a.target = '_blank'; a.rel = 'noopener'; } s.append(a); }
}
function paintGo() {
  const b = $('#go');
  b.classList.toggle('arrow', !busy && !PREVIEW);
  if (busy) { b.textContent = 'Launching…'; b.disabled = true; return; }
  b.disabled = false;
  if (PREVIEW) { b.textContent = 'Launch (off in the preview)'; return; }
  const sym = F.sym.value.trim();
  b.textContent = !S.wallet ? 'Connect wallet to launch' : sym ? `Launch $${sym}` : 'Launch';
}
onWallet(() => paintGo());
paintGo();

/* ---------- the launch ---------- */
async function launch() {
  if (busy) return;
  if (PREVIEW) return status('This is a design preview. Launching turns on in the real site.');
  if (!S.wallet) { try { await connect(); } catch (e) { return status(friendly(e), 'bad'); } if (!S.wallet) return; }
  const bad = problem();
  if (bad) { status(bad[0], 'bad'); bad[1].focus(); return; }
  busy = true; paintGo();
  const name = F.name.value.trim(), symbol = F.sym.value.trim(), description = F.desc.value.trim();
  const linkSet = { x: F.x.value.trim(), web: F.web.value.trim() };
  let live = null;                                          // the mint, once the launch transactions have landed
  let swapped = '';                                         // a token pair's dev buy, once swapped
  try {
    const cfg = await siteConfig().catch(() => { throw Object.assign(new Error(PAUSED), { paused: true }); });
    if (!cfg.ready || !cfg.ready.launch) throw Object.assign(new Error(PAUSED), { paused: true });
    status('Preparing the picture…');
    const image = await SOL.prepImage(F.pic.files[0]);
    status('Saving the picture and info…');
    const up = await SOL.uploadInfo({ wallet: S.wallet, api: CONFIG.api + '/api/meta', name, symbol, description, links: linkSet, image, fetchImpl: T.fetch || fetch });
    // a coin paired with another token: the dev buy typed in SOL is swapped into it first (Jupiter), in its own
    // transaction, and the launch buys with what the swap gave at the least
    let devRaw;
    const devSol = parseSol(F.devBuy.value) || 0;
    /* A transaction that didn't land before it expired is built again and the wallet asked once more, by itself.
       Safe: an expired transaction can never land later, so nothing happens twice. */
    const again = async (what, run) => {
      try { return await run(); }
      catch (e) {
        if (!e || !e.expired) throw e;
        status(`The network didn’t pick up your ${what} in time, so nothing was spent. Approve it once more…`);
        return run();
      }
    };
    if (pair && devSol > 0) {
      const sw = await again('swap', async () => {
        status(`Swapping ${fmtU(devSol, 3)} to ${pair.symbol} for your dev buy…`);
        const q = await api('/api/launch', { action: 'swap', payer: S.wallet.toBase58(), quoteMint: pair.mint, lamports: Math.round(devSol * 1e9) });
        await SOL.signVersioned({ w3: S.w3, conn: S.conn, provider: S.provider, tx: q.tx, lastValidBlockHeight: q.lastValidBlockHeight,
          onStatus: (t, sig) => status(t, '', sig ? ['View transaction', links.tx(sig)] : null) });
        return q;
      });
      swapped = `${fmtAmt(Number(sw.outMin) / 10 ** sw.quote.decimals, sw.quote.symbol, 4)}`;
      devRaw = sw.outMin;
    }
    const mint = S.w3.Keypair.generate();
    const onStatus = (t, sig) => status(t, '', sig ? ['View transaction', links.tx(sig)] : null);
    const m = mint.publicKey.toBase58();
    let prep;
    const sigs = await again('launch', async () => {
      status('Building the launch…');
      prep = await api('/api/launch', {
        action: 'prepare', payer: S.wallet.toBase58(),
        mint: m, name, symbol, uri: up.uri, image: up.image,
        mode: 'stake',
        devBuySol: pair ? 0 : devSol, devRaw, links: linkSet,
        quoteMint: pair ? pair.mint : undefined,
      });
      SOL.keepTicket(m, prep.ticket);
      return SOL.signLaunch({
        w3: S.w3, conn: S.conn, provider: S.provider, txs: prep.txs, signers: [mint], onStatus,
        cosign: async tx => (await api('/api/launch', { action: 'cosign', ticket: prep.ticket, tx })).tx,
      });
    });
    const launchSig = sigs[sigs.length - 1];
    SOL.keepTicket(m, prep.ticket, launchSig);
    live = m;
    status('Launched. Finishing up: the block0 tax, then the fees go to your wallet…', '', ['View transaction', links.tx(launchSig)]);
    await settleLaunch({ ticket: prep.ticket, sig: launchSig });
    SOL.dropTicket(m);
    status(`$${symbol} is live.`, 'ok', ['Open its page', links.coin(m)]);
    refreshWallet();
    setTimeout(() => { if (board.isConnected) navigate(links.coin(m)); }, 1200);
  } catch (e) {
    console.error(e);
    if (live) status(`Your coin is live, but finishing it up didn’t work yet (${friendly(e)}). Its page tries again when you open it.`, 'bad', ['Open its page', links.coin(live)]);
    else {
      // the server's own problems (not set up, down, 5xx) never show their details here: the admin panel has them
      const m = e.paused || !e.status && /reach the server/.test(friendly(e)) || e.status >= 500 ? PAUSED : friendly(e);
      status(m + (swapped ? ` The ${swapped} from your swap is in your wallet.` : ''), 'bad');
    }
  } finally { busy = false; paintGo(); }
}
$('#go').addEventListener('click', launch);

/* ---------- server settings (the dev-buy cap) and SOL's dollar price, live ---------- */
if (!PREVIEW) {
  siteConfig().then(cfg => {
    if (cfg.maxDevBuySol > 0) { solMaxDev = cfg.maxDevBuySol; if (!pair) setMaxDev(solMaxDev); }
    if (cfg.solUsd) { setSolPrice(cfg.solUsd); if (!pair) $('#pairUsd').textContent = fmtTokUsd(cfg.solUsd); }
  }).catch(e => console.error(e));                         // launching off or the server unreachable: the admin panel's setup checks say why
  libs().catch(() => {});
  load('pairs', '/api/token?list=pairs', x => x).then(solLogo).catch(() => {});
}
