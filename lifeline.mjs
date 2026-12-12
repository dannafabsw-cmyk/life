// Lifeline: $LIFELINE creator fees keep Heartbeat coins trading.
// Every beat it buys the next coin in line; a few beats later it sells part of that buy back and
// keeps the rest, so every coin ends up with more bought than sold. Nothing is burned.

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import bs58 from 'bs58';
import { Connection, Keypair, PublicKey, VersionedTransaction, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { fromHeartbeat, status, eligible, nextCoin, sellBackAmount } from './plan.mjs';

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
const num = (k, d) => {
  const v = Number(env(k, String(d)));
  if (!Number.isFinite(v) || v < 0) throw new Error(`${k} must be a number of 0 or more`);
  return v;
};
const bool = (k, d) => /^(1|true|yes|on)$/i.test(env(k, d ? 'true' : 'false'));
const list = (k) => env(k).split(',').map((s) => s.trim()).filter(Boolean);

const DRY_RUN = bool('DRY_RUN', true);
const RPC_URL = env('RPC_URL');
const MIN_MCAP_USD = num('MIN_MCAP_USD', 10000);
const CYCLE_MINUTES = num('CYCLE_MINUTES', 10);         // fee claim + coin list refresh
const PULSE_SECONDS = num('PULSE_SECONDS', 30);         // one beat: due sell-backs, then one buy
const PULSE_BUY_SOL = num('PULSE_BUY_SOL', 0.02);       // size of each buy
const SELL_BACK_PCT = num('SELL_BACK_PCT', 60);         // share of each buy sold back later; the rest is kept
const SELL_AFTER_BEATS = num('SELL_AFTER_BEATS', 3);    // how many beats after the buy the sell-back happens
const RESERVE_SOL = num('RESERVE_SOL', 0.05);
const SLIPPAGE_PCT = num('SLIPPAGE_PCT', 15);
const PRIORITY_FEE_SOL = num('PRIORITY_FEE_SOL', 0.0001);
const CLAIM_FEES = bool('CLAIM_FEES', true);
const LIFELINE_MINT = env('LIFELINE_MINT');
const EXCLUDE_MINTS = [...list('EXCLUDE_MINTS'), ...(LIFELINE_MINT ? [LIFELINE_MINT] : [])];
const INCLUDE_BEAT = bool('INCLUDE_BEAT', false);
const HEARTBEAT_API = env('HEARTBEAT_API', 'https://hrtbt.fun/api/coins');
const X_URL = env('X_URL');
const PORT = num('PORT', 3000);
const DATA_DIR = path.resolve(ROOT, env('DATA_DIR', 'data'));
const TX_COST_SOL = 0.003; // kept free on top of each buy for PumpPortal's fee, network and priority fees

if (CYCLE_MINUTES < 1) throw new Error('CYCLE_MINUTES must be 1 or more');
if (PULSE_SECONDS < 5) throw new Error('PULSE_SECONDS must be 5 or more');
if (SELL_BACK_PCT > 100) throw new Error('SELL_BACK_PCT must be 100 or less');
if (PULSE_BUY_SOL <= 0) throw new Error('PULSE_BUY_SOL must be more than 0');

function loadWallet() {
  const raw = env('PRIVATE_KEY');
  if (!raw) return null;
  const bytes = raw.startsWith('[') ? Uint8Array.from(JSON.parse(raw)) : bs58.decode(raw);
  return Keypair.fromSecretKey(bytes);
}
const wallet = loadWallet();
if (!DRY_RUN && !wallet) throw new Error('PRIVATE_KEY is required when DRY_RUN=false');
if (!DRY_RUN && !RPC_URL) throw new Error('RPC_URL is required when DRY_RUN=false');
const conn = RPC_URL ? new Connection(RPC_URL, 'confirmed') : null;

const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- state ----------
fs.mkdirSync(DATA_DIR, { recursive: true });
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const state = {
  totals: { solBought: 0, solSold: 0, buys: 0, sells: 0, feesClaimedSol: 0, cycles: 0 },
  perCoin: {}, trades: [], pending: [], lastMint: null, market: [],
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
}
function saveState() {
  const tmp = STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, STATE_FILE);
}

// ---------- coin list ----------
// Read every cycle from Heartbeat itself, so new launches are picked up on their own.
// If Heartbeat can't be reached, the last list that loaded is used again.
const CACHE_FILE = path.join(DATA_DIR, 'heartbeat-coins.json');
async function loadCoins() {
  try {
    const r = await fetch(HEARTBEAT_API, { headers: { accept: 'application/json', 'user-agent': 'lifeline-bot' } });
    if (!r.ok) throw new Error(`Heartbeat answered ${r.status}`);
    const raw = await r.json();
    if (!Array.isArray(raw) || !raw.length) throw new Error('Heartbeat returned no coins');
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
  await confirm(sig);
  return sig;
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
    if (gained > 0) state.totals.feesClaimedSol += gained;
    log(`claimed creator fees: ${gained.toFixed(4)} SOL (${sig})`);
  } catch (e) {
    log(`fee claim skipped: ${e.message}`);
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
  saveState();
}

// ---------- the cycle: claim fees, refresh the coin list ----------
async function cycle() {
  const coins = await loadCoins();
  const rules = { minMcapUsd: MIN_MCAP_USD, exclude: EXCLUDE_MINTS, includeMain: INCLUDE_BEAT };
  state.market = coins.map((c) => ({ ...c, status: status(c, rules) }));
  if (!DRY_RUN && CLAIM_FEES) await claimFees();
  const ok = state.market.filter((c) => c.status === 'ok');
  log(`${coins.length} Heartbeat coins, ${ok.length} get traded: ${ok.map((c) => c.symbol).join(', ') || 'none'}${DRY_RUN ? ' (dry run, nothing is sent)' : ''}`);
  if (!DRY_RUN) state.totals.cycles += 1;
}

// ---------- one beat: due sell-backs, then one buy ----------
let lowLogged = 0;
async function beat() {
  const now = Date.now();
  // 1. sell back what's due (part of an earlier buy; the rest stays in the wallet)
  for (const p of state.pending.filter((x) => x.dueAt <= now).slice(0, 2)) {
    if (DRY_RUN) { log(`  would sell back ${SELL_BACK_PCT}% of the earlier ${p.symbol} buy`); state.pending.splice(state.pending.indexOf(p), 1); continue; }
    try {
      const have = await tokenBalance(p.mint);
      const amount = Math.min(p.tokens, Math.floor(have.amount * 10 ** have.decimals) / 10 ** have.decimals);
      if (!(amount > 0)) throw new Error('no balance left to sell');
      const before = await solBalance();
      const sig = await portalTx({ action: 'sell', mint: p.mint, amount, denominatedInSol: 'false', slippage: SLIPPAGE_PCT, priorityFee: PRIORITY_FEE_SOL, pool: 'auto' });
      const got = Math.max(0, (await solBalance()) - before);
      state.pending.splice(state.pending.indexOf(p), 1);
      record('sell', p, got, amount, sig);
      log(`  sold back ${amount} ${p.symbol} for ${got.toFixed(4)} SOL: ${sig}`);
    } catch (e) {
      p.tries = (p.tries || 0) + 1;
      if (p.tries >= 5) { state.pending.splice(state.pending.indexOf(p), 1); log(`  sell-back of ${p.symbol} dropped after 5 tries, the tokens stay in the wallet: ${e.message}`); }
      else { p.dueAt = now + PULSE_SECONDS * 1000; log(`  sell-back of ${p.symbol} failed, trying again next beat: ${e.message}`); }
      saveState();
    }
  }

  // 2. buy the next coin in line
  const coin = nextCoin(eligible(state.market, { minMcapUsd: MIN_MCAP_USD, exclude: EXCLUDE_MINTS, includeMain: INCLUDE_BEAT }), state.lastMint);
  if (!coin) return;
  if (DRY_RUN) {
    log(`  would buy ${PULSE_BUY_SOL} SOL of ${coin.symbol} and sell back ${SELL_BACK_PCT}% of it ${SELL_AFTER_BEATS} beats later`);
    state.lastMint = coin.mint;
    if (SELL_BACK_PCT > 0) state.pending.push({ mint: coin.mint, symbol: coin.symbol, image: coin.image, tokens: 0, dueAt: now + SELL_AFTER_BEATS * PULSE_SECONDS * 1000 });
    return;
  }
  const free = (await solBalance()) - RESERVE_SOL;
  if (free < PULSE_BUY_SOL + TX_COST_SOL) {
    if (now - lowLogged > 10 * 60000) { log(`  waiting for fees: ${Math.max(0, free).toFixed(4)} SOL free, a buy needs ${(PULSE_BUY_SOL + TX_COST_SOL).toFixed(3)}`); lowLogged = now; }
    return;
  }
  try {
    const before = await tokenBalance(coin.mint);
    const sig = await portalTx({ action: 'buy', mint: coin.mint, amount: PULSE_BUY_SOL, denominatedInSol: 'true', slippage: SLIPPAGE_PCT, priorityFee: PRIORITY_FEE_SOL, pool: 'auto' });
    state.lastMint = coin.mint;
    let after = before;
    for (let i = 0; i < 5 && !(after.amount > before.amount); i++) { await sleep(1200); after = await tokenBalance(coin.mint); } // the RPC can lag a moment behind
    const received = Math.max(0, after.amount - before.amount);
    record('buy', coin, PULSE_BUY_SOL, received, sig);
    const back = sellBackAmount(received, SELL_BACK_PCT, after.decimals);
    if (back > 0) state.pending.push({ mint: coin.mint, symbol: coin.symbol, image: coin.image, tokens: back, decimals: after.decimals, dueAt: now + SELL_AFTER_BEATS * PULSE_SECONDS * 1000 });
    saveState();
    log(`  bought ${PULSE_BUY_SOL} SOL of ${coin.symbol} (${received} tokens), selling back ${back} later: ${sig}`);
  } catch (e) {
    state.lastMint = coin.mint; // move on, so one broken coin doesn't block the rest
    log(`  buy of ${coin.symbol} failed: ${e.message}`);
  }
}

// ---------- site ----------
function publicData() {
  return {
    updatedAt: state.updatedAt,
    nextCycleAt: state.nextCycleAt,
    nextBeatAt: state.nextBeatAt,
    dryRun: DRY_RUN,
    config: {
      minMcapUsd: MIN_MCAP_USD, cycleMinutes: CYCLE_MINUTES, pulseSeconds: PULSE_SECONDS, pulseBuySol: PULSE_BUY_SOL,
      sellBackPct: SELL_BACK_PCT, sellAfterBeats: SELL_AFTER_BEATS,
      lifelineMint: LIFELINE_MINT, xUrl: X_URL, wallet: wallet ? wallet.publicKey.toBase58() : '',
    },
    totals: state.totals,
    coins: state.market.map((c) => ({
      mint: c.mint, symbol: c.symbol, name: c.name, image: c.image, marketCap: c.marketCap, status: c.status,
      ...(state.perCoin[c.mint] || { solBought: 0, solSold: 0, buys: 0, sells: 0, lastTradeAt: null }),
    })),
    trades: state.trades.slice(0, 150),
  };
}

const PAGE = ['index.html', 'text/html; charset=utf-8'];
const SITE_FILES = {
  '/': PAGE, '/index.html': PAGE, '/how': PAGE, '/coins': PAGE, '/trades': PAGE, '/buys': PAGE,
  '/logo.svg': ['logo.svg', 'image/svg+xml'],
  '/logo.png': ['logo.png', 'image/png'],
  '/mark-white.svg': ['mark-white.svg', 'image/svg+xml'],
  '/mark-black.svg': ['mark-black.svg', 'image/svg+xml'],
};
http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0].replace(/(.)\/+$/, '$1');
  if (url === '/data.json') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(publicData()));
  }
  const hit = SITE_FILES[url];
  if (!hit) { res.writeHead(404); return res.end('Not found'); }
  fs.readFile(path.join(ROOT, 'site', hit[0]), (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': hit[1] });
    res.end(buf);
  });
}).listen(PORT, () => log(`site on http://localhost:${PORT}`));

// ---------- main loop ----------
// One loop, so a fee claim and a trade never run at the same moment.
log(`Lifeline starting. mode=${DRY_RUN ? 'DRY RUN' : 'LIVE'} floor=$${MIN_MCAP_USD} beat=${PULSE_SECONDS}s buy=${PULSE_BUY_SOL} SOL sell-back=${SELL_BACK_PCT}% after ${SELL_AFTER_BEATS} beats` +
  (wallet ? ` wallet=${wallet.publicKey.toBase58()}` : ''));
state.nextCycleAt = 0; state.nextBeatAt = 0;
for (;;) {
  const now = Date.now();
  if (now >= state.nextCycleAt) {
    try { await cycle(); } catch (e) { log(`cycle failed: ${e.message}`); }
    state.nextCycleAt = Date.now() + CYCLE_MINUTES * 60000;
  }
  if (now >= state.nextBeatAt) {
    try { await beat(); } catch (e) { log(`beat failed: ${e.message}`); }
    state.nextBeatAt = Date.now() + PULSE_SECONDS * 1000;
  }
  state.updatedAt = Date.now();
  saveState();
  await sleep(1000);
}
