// Lifeline: $LIFELINE creator fees keep Heartbeat coins trading.
// Every beat it buys the biggest Heartbeat coins, all at once; a few beats later it sells part of each buy back and
// keeps the rest, so every coin ends up with more bought than sold. Then it does it again. Nothing is burned.
// $LIFELINE is paired with $BEAT, so its creator fees arrive in $BEAT: each cycle they are sold for SOL first.
// One process: the bot, the public site and the admin panel.

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import bs58 from 'bs58';
import { Connection, Keypair, PublicKey, VersionedTransaction, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { fromHeartbeat, statuses, eligible, pickCoins, sellBackAmount, between, splitBudget } from './plan.mjs';
import { RULES, cleanSettings, checkRanges } from './settings.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

// ---------- config ----------
(function loadEnvFile() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (!m) continue;
    const value = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
    if (!(m[1] in process.env)) process.env[m[1]] = value;
  }
})();

const env = (k, d = '') => (process.env[k] ?? d).trim();
const bool = (k, d) => /^(1|true|yes|on)$/i.test(env(k, d ? 'true' : 'false'));
const list = (k) => env(k).split(',').map((s) => s.trim()).filter(Boolean);

// Secrets and plumbing: only ever set as environment variables, never from the admin panel.
const RPC_URL = env('RPC_URL');
const ADMIN_PASSWORD = env('ADMIN_PASSWORD');
// The domain the admin panel lives on, for example lifeline-production.up.railway.app.
// When set, the panel opens at the root of that domain only, and /admin answers "Not found" everywhere else.
// Empty = the panel is at /admin on every domain.
const ADMIN_HOST = env('ADMIN_HOST').toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
const SITE_URL = env('SITE_URL');   // the public site, for the panel's "View site" button, e.g. https://lfelne.fun
const HEARTBEAT_API = env('HEARTBEAT_API', 'https://hrtbt.fun/api/coins');
const EXCLUDE_EXTRA = list('EXCLUDE_MINTS');
const FEE_TOKEN_MINT = env('FEE_TOKEN_MINT');   // the token $LIFELINE's creator fees are paid in. Empty = Heartbeat's own coin ($BEAT), read from its list
const MIN_FEE_SELL_SOL = 0.01;                  // fees worth less than this wait for the next cycle
const PRIORITY_FEE_SOL = Number(env('PRIORITY_FEE_SOL', '0.0001')) || 0.0001;
const PORT = Number(env('PORT', '3000')) || 3000;
const DATA_DIR = path.resolve(ROOT, env('DATA_DIR', 'data'));
const TX_COST_SOL = 0.003; // kept free on top of each buy for PumpPortal's fee, network and priority fees
const MIN_BUY_SOL = 0.002; // smallest buy; below this fees eat too much of it

function loadWallet() {
  const raw = env('PRIVATE_KEY');
  if (!raw) return null;
  const bytes = raw.startsWith('[') ? Uint8Array.from(JSON.parse(raw)) : bs58.decode(raw);
  return Keypair.fromSecretKey(bytes);
}
const wallet = loadWallet();
// RPC_URL can hold several RPC links separated by commas. The bot uses the first one and moves to the
// next when a call fails because that RPC is down, rate limited or out of credits. After 15 minutes on a
// backup it goes back to the first one.
const RPC_URLS = [...new Set(String(RPC_URL || '').split(/[\s,]+/).map((u) => u.trim()).filter((u) => /^https?:\/\//i.test(u)))];
const rpcName = (u) => { try { return new URL(u).host; } catch { return 'rpc'; } };   // host only, so API keys never reach the log
const rpc = { list: RPC_URLS.map((u) => new Connection(u, 'confirmed')), at: 0, since: 0 };
const RPC_BACK_MS = 15 * 60000;
// Errors that mean "this RPC can't serve us right now", not "this transaction failed".
const rpcDown = (e) => /\b(401|402|403|408|429|500|502|503|504)\b|rate.?limit|too many requests|credit|quota|exceeded your|limit reached|fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network/i.test(String(e && (e.message || e)));
function useRpc(i, why) {
  if (i === rpc.at) return;
  log(`RPC: ${why}, switching to ${rpcName(RPC_URLS[i])} (${i + 1} of ${RPC_URLS.length})`);
  rpc.at = i; rpc.since = Date.now();
}
// Every RPC call goes through here: try the current RPC, and on an RPC-side failure try each other one once.
async function rpcCall(method, args) {
  if (rpc.at !== 0 && Date.now() - rpc.since > RPC_BACK_MS) useRpc(0, 'trying the first RPC again');
  let last;
  for (let n = 0; n < rpc.list.length; n++) {
    const i = (rpc.at + n) % rpc.list.length;
    try {
      const out = await rpc.list[i][method](...args);
      if (i !== rpc.at) useRpc(i, `${rpcName(RPC_URLS[rpc.at])} failed (${String(last && last.message || last).slice(0, 80)})`);
      return out;
    } catch (e) { last = e; if (!rpcDown(e) || rpc.list.length === 1) throw e; }
  }
  throw last;
}
const conn = rpc.list.length ? new Proxy({}, { get: (_, method) => (...args) => rpcCall(method, args) }) : null;
const canGoLive = () => Boolean(wallet && conn);   // trading needs the wallet key and an RPC

const LOGS = [];
const log = (...a) => {
  const line = new Date().toISOString() + ' ' + a.join(' ');
  console.log(line);
  LOGS.push(line); if (LOGS.length > 300) LOGS.shift();
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- state ----------
fs.mkdirSync(DATA_DIR, { recursive: true });
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const state = {
  totals: { solBought: 0, solSold: 0, buys: 0, sells: 0, feesClaimedSol: 0, feeTokensSold: 0, cycles: 0 },
  perCoin: {}, trades: [], pending: [], lastMint: null, market: [], settings: {},
  history: [],   // one entry per minute with a trade in it: [minute start, SOL bought, SOL sold]. Feeds the site's chart.
  updatedAt: null, nextCycleAt: null, nextBeatAt: null,
};
if (fs.existsSync(STATE_FILE)) {
  const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  Object.assign(state, saved, { totals: { ...state.totals, ...(saved.totals || {}) } });
  // from the buy-only version: its buys become buy trades
  if (Array.isArray(saved.buys) && !saved.trades) state.trades = saved.buys.map((b) => ({ ...b, side: 'buy' }));
  if (saved.totals && saved.totals.solSpent && !saved.totals.solBought) state.totals.solBought = saved.totals.solSpent;
  for (const pc of Object.values(state.perCoin)) { pc.solSold ??= 0; pc.sells ??= 0; pc.lastTradeAt ??= pc.lastBuyAt ?? null; }
  delete state.buys; delete state.totals.solSpent; delete state.totals.burns;
  state.settings ||= {};
  if (!Array.isArray(state.history)) state.history = [];
  if (!state.history.length) for (const t of [...state.trades].reverse()) if (t.side === 'buy' || t.side === 'sell') addHistory(t.ts, t.side, t.sol);
}
function addHistory(ts, side, sol) {
  const m = Math.floor(ts / 60000) * 60000, last = state.history[state.history.length - 1];
  const row = last && last[0] === m ? last : (state.history.push([m, 0, 0]), state.history[state.history.length - 1]);
  row[side === 'buy' ? 1 : 2] = Math.round((row[side === 'buy' ? 1 : 2] + sol) * 1e6) / 1e6;
  if (state.history.length > 1440) state.history.splice(0, state.history.length - 1440);
}
function saveState() {
  const tmp = STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, STATE_FILE);
}

// ---------- settings ----------
// Start from the environment variables; anything saved in the admin panel wins and survives restarts.
const ENV_SETTINGS = cleanSettings({
  paused: !bool('TRADING', false),   // trading starts off; it is switched on in the admin panel and stays on after restarts
  maxCoins: env('MAX_COINS', '10'), coinsPerBeat: env('COINS_PER_BEAT', '10'), minMcapUsd: env('MIN_MCAP_USD', '0'), cycleMinutes: env('CYCLE_MINUTES', '10'),
  pulseSeconds: env('PULSE_SECONDS', '10'),
  coinPct: env('COIN_PCT', '3.5'), maxBuySol: env('MAX_BUY_SOL', '0.5'),
  sellBackMin: env('SELL_BACK_MIN', '40'), sellBackMax: env('SELL_BACK_MAX', '80'),
  sellAfterMin: env('SELL_AFTER_MIN', '1'), sellAfterMax: env('SELL_AFTER_MAX', '2'),   // 1-2 beats: every sell-back lands within 25s of its buy
  reserveSol: env('RESERVE_SOL', '0.05'), slippagePct: env('SLIPPAGE_PCT', '15'), buySlippagePct: env('BUY_SLIPPAGE_PCT', '100'),
  claimFees: bool('CLAIM_FEES', true), lifelineMint: env('LIFELINE_MINT'), xUrl: env('X_URL'),
}, { strict: true, source: 'environment variable' }).values;
// The panel sets only these: the trading switch, the buy size per coin, and the links. The rest is automatic: the defaults above (environment variables can still tune them).
const PANEL_KEYS = ['paused', 'coinPct', 'lifelineMint', 'xUrl'];
const panelOnly = (o) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => PANEL_KEYS.includes(k)));
state.settings = panelOnly(state.settings);   // older saved trading settings are dropped, so the automatic ones apply
const cfg = { ...ENV_SETTINGS, ...cleanSettings(state.settings).values };
if (checkRanges(cfg).length) throw new Error(checkRanges(cfg).join(' '));
// Trading is on only when the switch is on and the wallet key and RPC are there.
const off = () => cfg.paused || !canGoLive();
// Coins whose buys keep failing on price are left out for a while, and the next biggest coin takes their place.
const SKIP_MS = 10 * 60000;
const skipUntil = new Map();
const skipped = () => { const now = Date.now(); return [...skipUntil].filter(([, t]) => t > now).map(([m]) => m); };
const rules = () => ({ maxCoins: cfg.maxCoins, minMcapUsd: cfg.minMcapUsd, exclude: [...EXCLUDE_EXTRA, ...(cfg.lifelineMint ? [cfg.lifelineMint] : []), ...skipped()], includeMain: false });   // $BEAT itself is never bought: it is the fee token, and all of it in the wallet gets sold

// ---------- coin list ----------
// Read every cycle from Heartbeat itself, so new launches are picked up on their own.
// If Heartbeat can't be reached, the last list that loaded is used again.
const CACHE_FILE = path.join(DATA_DIR, 'heartbeat-coins.json');
let fullCount = 0, shortLists = 0;
async function loadCoins() {
  try {
    const r = await fetch(HEARTBEAT_API, { headers: { accept: 'application/json', 'user-agent': 'lifeline-bot' } });
    if (!r.ok) throw new Error(`Heartbeat answered ${r.status}`);
    const raw = await r.json();
    if (!Array.isArray(raw) || !raw.length) throw new Error('Heartbeat returned no coins');
    // Heartbeat sometimes answers with only part of its list. A list much shorter than the last full one is
    // ignored, unless it comes back that short 3 times in a row (then coins really were removed).
    const lastFull = fullCount || (fs.existsSync(CACHE_FILE) ? JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')).length : 0);
    if (lastFull && raw.length < lastFull * 0.8 && ++shortLists < 3) throw new Error(`Heartbeat sent only ${raw.length} coins (usually ${lastFull})`);
    shortLists = 0; fullCount = raw.length;
    fs.writeFileSync(CACHE_FILE, JSON.stringify(raw));
    return raw.map(fromHeartbeat).filter((c) => c.mint);
  } catch (e) {
    if (!fs.existsSync(CACHE_FILE)) throw e;
    log(`coin list: ${e.message}, using the last list that loaded`);
    return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')).map(fromHeartbeat).filter((c) => c.mint);
  }
}

// ---------- transactions ----------
async function confirm(sig) {
  const latest = await conn.getLatestBlockhash('confirmed');
  const res = await conn.confirmTransaction({ signature: sig, ...latest }, 'confirmed');
  if (res.value.err) throw new Error(`transaction ${sig} failed: ${JSON.stringify(res.value.err)}`);
}

// PumpPortal builds the transaction; it is signed here and sent through your own RPC.
async function portalTx(body) {
  const r = await fetch('https://pumpportal.fun/api/trade-local', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ publicKey: wallet.publicKey.toBase58(), ...body }),
  });
  if (!r.ok) throw new Error(`PumpPortal answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const tx = VersionedTransaction.deserialize(new Uint8Array(await r.arrayBuffer()));
  tx.sign([wallet]);
  const sig = await conn.sendTransaction(tx, { maxRetries: 3 });
  // From here the trade may have happened even if confirming it fails, so it must never be sent a second time.
  try { await confirm(sig); } catch (e) { e.sent = true; e.sig = sig; throw e; }
  return sig;
}

// What one confirmed transaction did to the wallet: SOL in or out, and tokens of `mint` in or out.
// Read from the transaction itself, so it stays right when several trades land at the same moment.
async function txResult(sig, mint) {
  const me = wallet.publicKey.toBase58();
  for (let i = 0; i < 5; i++) {
    try {
      const tx = await conn.getParsedTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
      if (tx && tx.meta) {
        const at = tx.transaction.message.accountKeys.map((k) => String(k.pubkey ?? k)).indexOf(me);
        const sum = (arr) => (arr || []).filter((b) => b.owner === me && b.mint === mint)
          .reduce((n, b) => n + Number(b.uiTokenAmount.uiAmountString ?? b.uiTokenAmount.uiAmount ?? 0), 0);
        const any = [...(tx.meta.postTokenBalances || []), ...(tx.meta.preTokenBalances || [])].find((b) => b.mint === mint);
        return {
          sol: at >= 0 ? (tx.meta.postBalances[at] - tx.meta.preBalances[at]) / LAMPORTS_PER_SOL : null,
          // network fee, and rent put into accounts this transaction opened (a coin's first buy opens one): not part of the trade itself
          fee: (Number(tx.meta.fee) || 0) / LAMPORTS_PER_SOL,
          rent: tx.meta.preBalances.reduce((n, pre, i) => n + (pre === 0 && tx.meta.postBalances[i] > 0 ? tx.meta.postBalances[i] : 0), 0) / LAMPORTS_PER_SOL,
          tokens: sum(tx.meta.postTokenBalances) - sum(tx.meta.preTokenBalances),
          decimals: any ? any.uiTokenAmount.decimals : null,
        };
      }
    } catch { /* not readable yet, try again */ }
    await sleep(700);
  }
  return null;
}

const solBalance = async () => (await conn.getBalance(wallet.publicKey, 'confirmed')) / LAMPORTS_PER_SOL;

// The wallet's balance of one coin, in whole tokens, across both token programs.
async function tokenBalance(mint) {
  const res = await conn.getParsedTokenAccountsByOwner(wallet.publicKey, { mint: new PublicKey(mint) }, 'confirmed');
  let amount = 0, decimals = 6;
  for (const { account } of res.value) {
    const t = account.data.parsed.info.tokenAmount;
    amount += Number(t.uiAmountString || t.uiAmount || 0); decimals = t.decimals;
  }
  return { amount, decimals };
}

async function claimFees() {
  try {
    const before = await solBalance();
    const sig = await portalTx({ action: 'collectCreatorFee', priorityFee: PRIORITY_FEE_SOL, pool: 'pump' });
    const gained = (await solBalance()) - before;
    if (gained > 0) state.totals.feesClaimedSol += gained;   // only when fees are paid in SOL
    log(`claimed creator fees (${sig})`);
  } catch (e) {
    log(`fee claim skipped: ${e.message}`);
  }
}

// The token the creator fees are paid in: Heartbeat's own coin ($BEAT) unless FEE_TOKEN_MINT says otherwise.
function feeToken() {
  const mint = FEE_TOKEN_MINT || (state.market.find((c) => c.main) || {}).mint || '';
  if (!mint) return null;
  const known = state.market.find((c) => c.mint === mint);
  return { mint, symbol: known ? known.symbol : 'FEES', image: known ? known.image : '', priceSol: known && known.quote === 'SOL' ? known.price : 0 };
}

// Sells every fee token in the wallet for SOL. That SOL is what the pulse trades with.
// It doesn't matter how the tokens got there, so fees claimed by hand on pump.fun are converted too.
async function convertFees() {
  const ft = feeToken();
  if (!ft || !wallet || !conn) return;
  try {
    const have = await tokenBalance(ft.mint);
    const amount = Math.floor(have.amount * 10 ** have.decimals) / 10 ** have.decimals;
    const worth = amount * ft.priceSol;
    if (!(amount > 0) || (ft.priceSol > 0 && worth < MIN_FEE_SELL_SOL)) return;
    const before = await solBalance();
    const sig = await portalTx({ action: 'sell', mint: ft.mint, amount, denominatedInSol: 'false', slippage: cfg.slippagePct, priorityFee: PRIORITY_FEE_SOL, pool: 'auto' });
    const got = Math.max(0, (await solBalance()) - before);
    state.totals.feesClaimedSol += got;
    state.totals.feeTokensSold += amount;
    state.trades.unshift({ ts: Date.now(), side: 'fees', mint: ft.mint, symbol: ft.symbol, image: ft.image, sol: got, tokens: amount, sig });
    state.trades.length = Math.min(state.trades.length, 1000);
    saveState();
    log(`sold ${amount} ${ft.symbol} of fees for ${got.toFixed(4)} SOL: ${sig}`);
  } catch (e) {
    log(`fee swap skipped: ${e.message}`);
  }
}

function record(side, coin, sol, tokens, sig) {
  const entry = { ts: Date.now(), side, mint: coin.mint, symbol: coin.symbol, image: coin.image || '', sol, tokens, sig };
  state.trades.unshift(entry);
  state.trades.length = Math.min(state.trades.length, 1000);
  const pc = state.perCoin[coin.mint] || (state.perCoin[coin.mint] = { solBought: 0, solSold: 0, buys: 0, sells: 0, lastTradeAt: null });
  if (side === 'buy') { pc.solBought += sol; pc.buys += 1; state.totals.solBought += sol; state.totals.buys += 1; }
  else { pc.solSold += sol; pc.sells += 1; state.totals.solSold += sol; state.totals.sells += 1; }
  pc.lastTradeAt = entry.ts;
  addHistory(entry.ts, side, sol);
  saveState();
}

// ---------- the cycle: refresh the coin list, claim fees ----------
let lastTraded = '';
async function cycle({ claim = true } = {}) {
  const coins = await loadCoins();
  const r = rules();
  state.market = statuses(coins, r);
  if (claim && !off() && cfg.claimFees) await claimFees();
  if (claim && !off()) await convertFees();
  const ok = eligible(state.market, r);
  const line = ok.map((c) => c.symbol).join(', ');
  if (claim || line !== lastTraded) log(`${coins.length} Heartbeat coins, top ${ok.length} get traded: ${ok.map((c) => c.symbol).join(', ') || 'none'}${off() ? ' (trading is off)' : ''}`);
  lastTraded = line;
  if (claim && !off()) state.totals.cycles += 1;
}

// ---------- one beat: sell back what's due, then buy the coins, all at once ----------
const dropPending = (p) => { const i = state.pending.indexOf(p); if (i >= 0) state.pending.splice(i, 1); };
const floorTo = (n, decimals) => Math.floor(n * 10 ** decimals) / 10 ** decimals;

// Sells back the due part of earlier buys of one coin, as a single sell. The rest of those buys stays in the wallet.
async function sellBack(group, now) {
  const p0 = group[0];
  try {
    const have = await tokenBalance(p0.mint);
    const amount = floorTo(Math.min(group.reduce((n, p) => n + p.tokens, 0), have.amount), have.decimals);
    if (!(amount > 0)) throw new Error('no balance left to sell');
    const sig = await portalTx({ action: 'sell', mint: p0.mint, amount, denominatedInSol: 'false', slippage: cfg.slippagePct, priorityFee: PRIORITY_FEE_SOL, pool: 'auto' });
    for (const p of group) dropPending(p);
    const res = await txResult(sig, p0.mint);
    const known = state.market.find((c) => c.mint === p0.mint);
    const got = res && res.sol != null ? Math.max(0, res.sol) : amount * (known && known.quote === 'SOL' ? known.price : 0);   // if the transaction can't be read back, go by Heartbeat's price
    record('sell', p0, got, amount, sig);
    log(`  sold back ${amount} ${p0.symbol} for ${got.toFixed(4)} SOL: ${sig}`);
  } catch (e) {
    for (const p of group) {
      p.tries = (p.tries || 0) + 1;
      if (e.sent) { dropPending(p); continue; }
      if (p.tries >= 5) dropPending(p); else p.dueAt = now + cfg.pulseSeconds * 1000;
    }
    log(e.sent ? `  sell-back of ${p0.symbol} was sent but not confirmed, so it is not sent again (${e.sig}): ${e.message}`
      : p0.tries >= 5 ? `  sell-back of ${p0.symbol} dropped after 5 tries, the tokens stay in the wallet: ${e.message}`
      : `  sell-back of ${p0.symbol} failed, trying again next beat: ${e.message}`);
    saveState();
  }
}

// Buys `sol` SOL of one coin, and books a random share of it to be sold back a random number of beats later.
async function buyOne(coin, sol, now) {
  const pct = Math.round(between(cfg.sellBackMin, cfg.sellBackMax));
  const beats = Math.round(between(cfg.sellAfterMin, cfg.sellAfterMax));
  try {
    const before = await tokenBalance(coin.mint);
    const sig = await portalTx({ action: 'buy', mint: coin.mint, amount: sol, denominatedInSol: 'true', slippage: cfg.buySlippagePct, priorityFee: PRIORITY_FEE_SOL, pool: 'auto' });
    const res = await txResult(sig, coin.mint);
    const paid = res && res.sol != null ? -res.sol - (res.fee || 0) - (res.rent || 0) : 0;
    const spent = paid > 0 ? Math.round(paid * 1e6) / 1e6 : sol;   // what the coin really cost: with high slippage it can be more than asked
    let received = res ? Math.max(0, res.tokens) : 0, decimals = res && res.decimals != null ? res.decimals : before.decimals;
    if (!(received > 0)) {   // the transaction couldn't be read back: go by the wallet's balance of this coin instead
      let after = before;
      for (let i = 0; i < 5 && !(after.amount > before.amount); i++) { await sleep(1200); after = await tokenBalance(coin.mint); }
      received = Math.max(0, after.amount - before.amount); decimals = after.decimals;
    }
    record('buy', coin, spent, received, sig);
    const back = sellBackAmount(received, pct, decimals);
    if (back > 0) state.pending.push({ mint: coin.mint, symbol: coin.symbol, image: coin.image, tokens: back, pct, decimals, dueAt: now + beats * cfg.pulseSeconds * 1000 });
    saveState();
    log(`  bought ${spent} SOL of ${coin.symbol} (${received} tokens), selling back ${pct}% ${beats} beat(s) later: ${sig}`);
    return true;
  } catch (e) {
    if (!e.sent && /ExceededSlippage|0x1774/.test(e.message)) {
      skipUntil.set(coin.mint, Date.now() + SKIP_MS);
      log(`  buy of ${coin.symbol} failed: it costs more than ${cfg.buySlippagePct}% over the quoted price, so it is skipped for ${SKIP_MS / 60000} minutes and the next biggest coin takes its place`);
      state.market = statuses(state.market, rules());
    } else log(e.sent ? `  buy of ${coin.symbol} was sent but not confirmed (${e.sig}): ${e.message}` : `  buy of ${coin.symbol} failed: ${e.message.split('\n')[0]}`);
    return false;
  }
}

let lowLogged = 0;
async function beat() {
  const now = Date.now();

  // 1. sell back what's due: one sell per coin, all at the same time
  const due = state.pending.filter((x) => x.dueAt <= now);
  const byMint = new Map();
  for (const p of due) byMint.set(p.mint, [...(byMint.get(p.mint) || []), p]);
  await Promise.all([...byMint.values()].map((group) => sellBack(group, now)));

  // 2. buy: each coin gets the panel's % of the wallet (randomly 15% more or less each beat), all at the same time
  const list = eligible(state.market, rules());
  if (!list.length) return;
  const freeSol = (await solBalance()) - cfg.reserveSol;
  const n = Math.min(cfg.coinsPerBeat, list.length);
  const { count, sol } = splitBudget({ freeSol, pctMin: cfg.coinPct * n * 0.85, pctMax: cfg.coinPct * n * 1.15, coins: n, maxSol: cfg.maxBuySol, minSol: MIN_BUY_SOL, costSol: TX_COST_SOL });
  if (!count) {
    if (now - lowLogged > 10 * 60000) { log(`  waiting for fees: ${Math.max(0, freeSol).toFixed(4)} SOL free, a buy needs ${(MIN_BUY_SOL + TX_COST_SOL).toFixed(3)}`); lowLogged = now; }
    return;
  }
  const affordable = Math.min(count, Math.floor(freeSol / (sol * (1 + cfg.buySlippagePct / 100) + TX_COST_SOL) + 1e-9));   // a buy may spend up to its slippage over
  if (!affordable) return;
  const coins = pickCoins(list, affordable);                   // every top coin when the wallet covers them all, otherwise a random few
  const share = (affordable * sol / freeSol * 100).toFixed(1);
  const done = await Promise.all(coins.map((c) => buyOne(c, sol, now)));
  log(`beat: bought ${done.filter(Boolean).length} of ${affordable} coin(s) at ${sol} SOL each (${share}% of the wallet)`);
}

// ---------- public site data ----------
function publicData() {
  // each coin's last 40 Lifeline trades, oldest first: + is SOL bought, - is SOL sold. Feeds the small charts on the coins page.
  const spark = {};
  for (const t of state.trades) {
    if (t.side !== 'buy' && t.side !== 'sell') continue;
    const a = spark[t.mint] || (spark[t.mint] = []);
    if (a.length < 40) a.unshift(Math.round((t.side === 'buy' ? t.sol : -t.sol) * 1e5) / 1e5);
  }
  const solCoin = state.market.find((c) => c.quote === 'SOL' && c.quoteUsd > 0);
  return {
    solUsd: solCoin ? solCoin.quoteUsd : 0,   // SOL price as Heartbeat's list reports it
    history: state.history,
    updatedAt: state.updatedAt, nextCycleAt: state.nextCycleAt, nextBeatAt: state.nextBeatAt,
    paused: off(),
    next: null,   // the next coin is picked at random on the beat, so there is nothing to announce
    feeSymbol: (feeToken() || {}).symbol || 'BEAT',
    config: {
      maxCoins: cfg.maxCoins, coinsPerBeat: cfg.coinsPerBeat, minMcapUsd: cfg.minMcapUsd, cycleMinutes: cfg.cycleMinutes, pulseSeconds: cfg.pulseSeconds, holdMs: HOLD_MS,
      coinPct: cfg.coinPct, sellBackMin: cfg.sellBackMin, sellBackMax: cfg.sellBackMax,
      sellAfterMin: cfg.sellAfterMin, sellAfterMax: cfg.sellAfterMax,
      lifelineMint: cfg.lifelineMint, xUrl: cfg.xUrl, wallet: wallet ? wallet.publicKey.toBase58() : '',
    },
    totals: state.totals,
    coins: state.market.filter((c) => c.status === 'ok').map((c) => ({   // coins under the floor are left out entirely
      mint: c.mint, symbol: c.symbol, name: c.name, image: c.image, marketCap: c.marketCap, status: c.status,
      ...(state.perCoin[c.mint] || { solBought: 0, solSold: 0, buys: 0, sells: 0, lastTradeAt: null }),
      spark: spark[c.mint] || [],
    })),
    trades: state.trades.slice(0, 150),
  };
}

// ---------- admin panel ----------
// On only when ADMIN_PASSWORD is set. The wallet key is never shown, sent or accepted here.
const sessions = new Map();   // token -> expiry
const fails = new Map();      // ip -> { n, last, until }
const allFails = { n: 0, last: 0, until: 0 };   // every address together, in case the address is faked
const SESSION_MS = 12 * 3600e3, MAX_FAILS = 5, LOCK_MS = 15 * 60e3;
const jobs = { claim: false, refresh: false };
let balCache = { at: 0, sol: null };

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const passwordOk = (given) => Boolean(ADMIN_PASSWORD) && crypto.timingSafeEqual(sha(given), sha(ADMIN_PASSWORD));
const clientIp = (req) => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '?';
function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) { const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim(); }
  return out;
}
function signedIn(req) {
  const tok = cookies(req).ll_admin, exp = tok && sessions.get(tok);
  if (!exp) return false;
  if (exp < Date.now()) { sessions.delete(tok); return false; }
  return true;
}
// A browser only sends the admin cookie along with a request made by the panel's own page.
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return req.headers['sec-fetch-site'] ? req.headers['sec-fetch-site'] === 'same-origin' : true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 20000) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(new Error('bad JSON')); } });
    req.on('error', reject);
  });
}
const send = (res, code, body, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers }); res.end(JSON.stringify(body)); };

async function adminState() {
  if (wallet && conn && Date.now() - balCache.at > 15000) {
    try { balCache = { at: Date.now(), sol: await solBalance() }; } catch { balCache = { at: Date.now(), sol: null }; }
  }
  return {
    settings: cfg, rules: RULES, siteUrl: SITE_URL || (ADMIN_HOST ? '' : '/'),
    hasKey: Boolean(wallet), hasRpc: Boolean(conn), rpcCount: RPC_URLS.length, rpcActive: RPC_URLS.length ? rpc.at + 1 : 0, rpcHost: RPC_URLS.length ? rpcName(RPC_URLS[rpc.at]) : '', canGoLive: canGoLive(), tradingOn: !off(),
    wallet: wallet ? wallet.publicKey.toBase58() : '', balanceSol: balCache.sol,
    totals: state.totals, nextBeatAt: state.nextBeatAt, nextCycleAt: state.nextCycleAt,
    tradedCoins: eligible(state.market, rules()).map((c) => c.symbol), trackedCoins: state.market.length,
    pending: state.pending.filter((p) => p.tokens > 0).map((p) => ({ symbol: p.symbol, tokens: p.tokens, pct: p.pct ?? null, dueAt: p.dueAt, tries: p.tries || 0 })),
    minBuySol: MIN_BUY_SOL, txCostSol: TX_COST_SOL,
    logs: LOGS.slice(-120),
  };
}

function applySettings(input) {
  const { values, errors } = cleanSettings(panelOnly(input));
  if (errors.length) return { errors };
  const rangeErrors = checkRanges({ ...cfg, ...values });
  if (rangeErrors.length) return { errors: rangeErrors };
  if (values.paused === false && !canGoLive()) return { errors: ['Turning trading on needs PRIVATE_KEY and RPC_URL set as variables on the server first.'] };
  const wasOff = cfg.paused;
  Object.assign(cfg, values);
  Object.assign(state.settings, values);
  if (wasOff !== cfg.paused) {
    state.pending = state.pending.filter((p) => p.tokens > 0);
    log(cfg.paused ? 'ADMIN: trading turned OFF, nothing is sent from now on' : 'ADMIN: trading turned ON, trades start at the next beat');
  }
  const changed = Object.keys(values).filter((k) => k !== 'paused');
  if (changed.length) log(`ADMIN: saved ${changed.map((k) => k + '=' + values[k]).join(', ')}`);
  if ('pulseSeconds' in values) state.nextBeatAt = Math.min(state.nextBeatAt || Infinity, Date.now() + cfg.pulseSeconds * 1000);
  if ('cycleMinutes' in values) state.nextCycleAt = Math.min(state.nextCycleAt || Infinity, Date.now() + cfg.cycleMinutes * 60000);
  if ('minMcapUsd' in values || 'lifelineMint' in values || 'maxCoins' in values) state.market = statuses(state.market, rules());
  saveState();
  return { errors: [] };
}

async function admin(req, res, url) {
  if (!ADMIN_PASSWORD) return send(res, 503, { error: 'The admin panel is off. Set ADMIN_PASSWORD as a variable on the server to turn it on.' });
  if (req.method === 'GET' && url === '/admin/api/state') {
    if (!signedIn(req)) return send(res, 401, { error: 'Sign in first.' });
    return send(res, 200, await adminState());
  }
  if (req.method !== 'POST') return send(res, 405, { error: 'Not allowed.' });
  if (!sameOrigin(req)) return send(res, 403, { error: 'Not allowed.' });
  let body; try { body = await readJson(req); } catch { return send(res, 400, { error: 'Could not read that.' }); }

  if (url === '/admin/api/login') {
    const ip = clientIp(req), t = Date.now(), f = fails.get(ip) || { n: 0, last: 0, until: 0 };
    if (f.until > t || allFails.until > t) return send(res, 429, { error: 'Too many wrong passwords. Try again in 15 minutes.' });
    if (!passwordOk(body.password || '')) {
      const n = (t - f.last < LOCK_MS ? f.n : 0) + 1;
      fails.set(ip, { n, last: t, until: n >= MAX_FAILS ? t + LOCK_MS : 0 });
      allFails.n = (t - allFails.last < LOCK_MS ? allFails.n : 0) + 1; allFails.last = t;
      if (allFails.n >= MAX_FAILS * 4) allFails.until = t + LOCK_MS;
      if (fails.size > 5000) fails.clear();
      log(`ADMIN: wrong password (${n} of ${MAX_FAILS})`);
      return send(res, 401, { error: 'Wrong password.' });
    }
    fails.delete(ip);
    const tok = crypto.randomBytes(32).toString('hex');
    sessions.set(tok, Date.now() + SESSION_MS);
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    log('ADMIN: signed in');
    return send(res, 200, { ok: true }, { 'Set-Cookie': `ll_admin=${tok}; HttpOnly; SameSite=Strict; Path=/admin; Max-Age=${SESSION_MS / 1000}${secure}` });
  }
  if (!signedIn(req)) return send(res, 401, { error: 'Sign in first.' });
  if (url === '/admin/api/logout') {
    sessions.delete(cookies(req).ll_admin);
    return send(res, 200, { ok: true }, { 'Set-Cookie': 'll_admin=; HttpOnly; SameSite=Strict; Path=/admin; Max-Age=0' });
  }
  if (url === '/admin/api/settings') {
    const out = applySettings(body || {});
    return out.errors.length ? send(res, 400, { error: out.errors.join(' ') }) : send(res, 200, await adminState());
  }
  if (url === '/admin/api/action') {
    if (body.action === 'claim') {
      if (!canGoLive()) return send(res, 400, { error: 'Claiming needs PRIVATE_KEY and RPC_URL set as variables on the server.' });
      jobs.claim = true; log('ADMIN: asked for a fee claim now');
    } else if (body.action === 'refresh') { jobs.refresh = true; log('ADMIN: asked for a coin list refresh now'); }
    else return send(res, 400, { error: 'Unknown action.' });
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { error: 'Not found.' });
}

// ---------- web server ----------
const PAGE = ['index.html', 'text/html; charset=utf-8'];
const SITE_FILES = {
  '/': PAGE, '/index.html': PAGE, '/how': PAGE, '/coins': PAGE, '/trades': PAGE, '/buys': PAGE,
  '/admin': ['admin.html', 'text/html; charset=utf-8'],
  '/logo.svg': ['logo.svg', 'image/svg+xml'],
  '/logo.png': ['logo.png', 'image/png'],
  '/mark-white.svg': ['mark-white.svg', 'image/svg+xml'],
  '/mark-black.svg': ['mark-black.svg', 'image/svg+xml'],
};
const hostOf = (req) => String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
const ADMIN_PAGE = ['admin.html', 'text/html; charset=utf-8'];
const notFound = (res) => { res.writeHead(404); res.end('Not found'); };
http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0].replace(/(.)\/+$/, '$1');
  const onAdminHost = ADMIN_HOST && hostOf(req) === ADMIN_HOST;
  if (url === '/data.json') return send(res, 200, publicData());
  if (url.startsWith('/admin/api/')) {
    if (ADMIN_HOST && !onAdminHost) return notFound(res);           // the panel's API only answers on its own domain
    return admin(req, res, url).catch((e) => { log(`admin error: ${e.message}`); send(res, 500, { error: 'Something went wrong.' }); });
  }
  let hit = SITE_FILES[url];
  if (ADMIN_HOST) {
    if (onAdminHost) hit = /\.(svg|png)$/.test(url) ? hit : ADMIN_PAGE;   // every page on the admin domain is the panel
    else if (url === '/admin') return notFound(res);
  }
  if (!hit) { res.writeHead(404); return res.end('Not found'); }
  fs.readFile(path.join(ROOT, 'site', hit[0]), (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': hit[1], ...(hit[0] === 'admin.html' ? { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'X-Frame-Options': 'DENY' } : {}) });
    res.end(buf);
  });
}).listen(PORT, () => log(`site on http://localhost:${PORT}${!ADMIN_PASSWORD ? ' (admin panel off: no ADMIN_PASSWORD)' : ADMIN_HOST ? `, admin panel only on ${ADMIN_HOST}` : ', admin panel on /admin'}`));

// ---------- main loop ----------
// One loop, so a fee claim and a trade never run at the same moment.
log(`Lifeline starting. trading=${off() ? (cfg.paused ? 'OFF' : 'OFF (no PRIVATE_KEY or RPC_URL)') : 'ON'}, top ${cfg.maxCoins} coins${cfg.minMcapUsd ? ` over $${cfg.minMcapUsd}` : ''}, ${cfg.coinsPerBeat} bought per beat, beat=${cfg.pulseSeconds}s, each coin gets ~${cfg.coinPct}% of the wallet per beat (max ${cfg.maxBuySol} SOL per buy), sell back ${cfg.sellBackMin}-${cfg.sellBackMax}% after ${cfg.sellAfterMin}-${cfg.sellAfterMax} beats` +
  (wallet ? ` wallet=${wallet.publicKey.toBase58()}` : ''));
const MARKET_MS = 60000;   // the coin list and market caps refresh every minute
let nextMarketAt = 0;
const HOLD_MS = 2500;   // how long the site shows 'Trading now' at zero
state.nextCycleAt = 0; state.nextBeatAt = 0;
for (;;) {
  const now = Date.now();
  const claimDue = now >= state.nextCycleAt;
  if (claimDue || now >= nextMarketAt || jobs.refresh) {
    jobs.refresh = false;
    try { await cycle({ claim: claimDue }); } catch (e) { log(`cycle failed: ${e.message}`); }
    nextMarketAt = Date.now() + MARKET_MS;
    if (claimDue) state.nextCycleAt = Date.now() + cfg.cycleMinutes * 60000;
  }
  if (jobs.claim) { jobs.claim = false; if (canGoLive()) { await claimFees(); await convertFees(); } }
  if (now >= state.nextBeatAt) {
    const started = Date.now();
    if (!off()) { try { await beat(); } catch (e) { log(`beat failed: ${e.message}`); } }
    state.nextBeatAt = Math.max(Date.now(), started + HOLD_MS + cfg.pulseSeconds * 1000);   // the site shows 'Trading now' for HOLD_MS, then a full countdown
  }
  state.updatedAt = Date.now();
  saveState();
  await sleep(Math.max(50, Math.min(1000, state.nextBeatAt - Date.now())));
}
