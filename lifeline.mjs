// Lifeline: $LIFELINE creator fees buy Heartbeat coins above a market cap floor.
// Buy-only. It never sells. Bought tokens are burned (default) or held.

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import bs58 from 'bs58';
import {
  Connection, Keypair, PublicKey, Transaction, VersionedTransaction,
  ComputeBudgetProgram, sendAndConfirmTransaction, LAMPORTS_PER_SOL,
} from '@solana/web3.js';
import { createBurnCheckedInstruction } from '@solana/spl-token';
import { buildPlan, fromHeartbeat, status } from './plan.mjs';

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
const AFTER_BUY = env('AFTER_BUY', 'burn').toLowerCase();
const MIN_MCAP_USD = num('MIN_MCAP_USD', 10000);
const CYCLE_MINUTES = num('CYCLE_MINUTES', 10);
const RESERVE_SOL = num('RESERVE_SOL', 0.05);
const MIN_CYCLE_SOL = num('MIN_CYCLE_SOL', 0.05);
const MIN_BUY_SOL = num('MIN_BUY_SOL', 0.02);
const MAX_BUY_SOL = num('MAX_BUY_SOL', 0.25);
const SLIPPAGE_PCT = num('SLIPPAGE_PCT', 15);
const PRIORITY_FEE_SOL = num('PRIORITY_FEE_SOL', 0.0001);
const CLAIM_FEES = bool('CLAIM_FEES', true);
const DRY_RUN_BUDGET_SOL = num('DRY_RUN_BUDGET_SOL', 1);
const LIFELINE_MINT = env('LIFELINE_MINT');
const EXCLUDE_MINTS = [...list('EXCLUDE_MINTS'), ...(LIFELINE_MINT ? [LIFELINE_MINT] : [])];
const INCLUDE_BEAT = bool('INCLUDE_BEAT', false);
const HEARTBEAT_API = env('HEARTBEAT_API', 'https://hrtbt.fun/api/coins');
const X_URL = env('X_URL');
const PORT = num('PORT', 3000);
const DATA_DIR = path.resolve(ROOT, env('DATA_DIR', 'data'));
const FEE_BUFFER = 0.02; // share of the budget left for trade and network fees

if (AFTER_BUY !== 'burn' && AFTER_BUY !== 'hold') throw new Error('AFTER_BUY must be burn or hold');
if (CYCLE_MINUTES < 1) throw new Error('CYCLE_MINUTES must be 1 or more');
if (MAX_BUY_SOL < MIN_BUY_SOL) throw new Error('MAX_BUY_SOL must be at least MIN_BUY_SOL');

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
  totals: { solSpent: 0, buys: 0, burns: 0, feesClaimedSol: 0, cycles: 0 },
  perCoin: {}, buys: [], market: [], updatedAt: null, nextCycleAt: null,
};
if (fs.existsSync(STATE_FILE)) {
  const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  Object.assign(state, saved, { totals: { ...state.totals, ...(saved.totals || {}) } });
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

async function claimFees() {
  try {
    const before = await conn.getBalance(wallet.publicKey, 'confirmed');
    const sig = await portalTx({ action: 'collectCreatorFee', priorityFee: PRIORITY_FEE_SOL, pool: 'pump' });
    const after = await conn.getBalance(wallet.publicKey, 'confirmed');
    const gained = (after - before) / LAMPORTS_PER_SOL;
    if (gained > 0) state.totals.feesClaimedSol += gained;
    log(`claimed creator fees: ${gained.toFixed(4)} SOL (${sig})`);
  } catch (e) {
    log(`fee claim skipped: ${e.message}`);
  }
}

const buy = (mint, sol) => portalTx({
  action: 'buy', mint, amount: sol, denominatedInSol: 'true',
  slippage: SLIPPAGE_PCT, priorityFee: PRIORITY_FEE_SOL, pool: 'auto',
});

// Burns the wallet's whole balance of one mint. Works for both token programs.
async function burnAll(mint) {
  const mintKey = new PublicKey(mint);
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await conn.getParsedTokenAccountsByOwner(wallet.publicKey, { mint: mintKey }, 'confirmed');
    const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50000 }));
    let found = false;
    for (const { pubkey, account } of res.value) {
      const info = account.data.parsed.info.tokenAmount;
      const amount = BigInt(info.amount);
      if (amount === 0n) continue;
      tx.add(createBurnCheckedInstruction(pubkey, mintKey, wallet.publicKey, amount, info.decimals, [], account.owner));
      found = true;
    }
    if (found) return sendAndConfirmTransaction(conn, tx, [wallet], { commitment: 'confirmed' });
    await sleep(1500); // the buy may not be visible to this RPC node yet
  }
  throw new Error('no token balance found to burn');
}

// ---------- one cycle ----------
async function cycle() {
  const coins = await loadCoins();
  const rules = { minMcapUsd: MIN_MCAP_USD, exclude: EXCLUDE_MINTS, includeMain: INCLUDE_BEAT };
  state.market = coins.map((c) => ({ ...c, status: status(c, rules) }));

  let budget = DRY_RUN_BUDGET_SOL;
  if (!DRY_RUN) {
    if (CLAIM_FEES) await claimFees();
    budget = (await conn.getBalance(wallet.publicKey, 'confirmed')) / LAMPORTS_PER_SOL - RESERVE_SOL;
  }
  const plan = budget >= MIN_CYCLE_SOL
    ? buildPlan({
        coins, budgetSol: budget * (1 - FEE_BUFFER), minBuySol: MIN_BUY_SOL, maxBuySol: MAX_BUY_SOL, ...rules,
      })
    : [];
  const ok = state.market.filter((c) => c.status === 'ok').length;
  log(`${coins.length} Heartbeat coins, ${ok} qualify. budget ${budget.toFixed(4)} SOL, ${plan.length} buy(s) planned${DRY_RUN ? ' (dry run, nothing is sent)' : ''}`);

  for (const p of plan) {
    if (DRY_RUN) { log(`  would buy ${p.sol} SOL of ${p.symbol} (${p.mint})`); continue; }
    try {
      const sig = await buy(p.mint, p.sol);
      const entry = { ts: Date.now(), mint: p.mint, symbol: p.symbol, image: p.image, sol: p.sol, sig, burnSig: null };
      state.totals.solSpent += p.sol;
      state.totals.buys += 1;
      const pc = state.perCoin[p.mint] || (state.perCoin[p.mint] = { solBought: 0, buys: 0, lastBuyAt: null });
      pc.solBought += p.sol; pc.buys += 1; pc.lastBuyAt = entry.ts;
      state.buys.unshift(entry);
      state.buys.length = Math.min(state.buys.length, 500);
      saveState();
      log(`  bought ${p.sol} SOL of ${p.symbol}: ${sig}`);
      if (AFTER_BUY === 'burn') {
        try {
          entry.burnSig = await burnAll(p.mint);
          state.totals.burns += 1;
          log(`  burned ${p.symbol}: ${entry.burnSig}`);
        } catch (e) {
          log(`  burn of ${p.symbol} failed, it will be retried after the next buy: ${e.message}`);
        }
      }
    } catch (e) {
      log(`  buy of ${p.symbol} failed: ${e.message}`);
    }
    saveState();
  }
  if (!DRY_RUN) state.totals.cycles += 1;
}

// ---------- site ----------
function publicData() {
  return {
    updatedAt: state.updatedAt,
    nextCycleAt: state.nextCycleAt,
    dryRun: DRY_RUN,
    config: {
      minMcapUsd: MIN_MCAP_USD, afterBuy: AFTER_BUY, cycleMinutes: CYCLE_MINUTES,
      lifelineMint: LIFELINE_MINT, xUrl: X_URL, wallet: wallet ? wallet.publicKey.toBase58() : '',
    },
    totals: state.totals,
    coins: state.market.map((c) => ({
      mint: c.mint, symbol: c.symbol, name: c.name, image: c.image, marketCap: c.marketCap, status: c.status,
      ...(state.perCoin[c.mint] || { solBought: 0, buys: 0, lastBuyAt: null }),
    })),
    buys: state.buys.slice(0, 100),
  };
}

const SITE_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/how': ['index.html', 'text/html; charset=utf-8'],
  '/coins': ['index.html', 'text/html; charset=utf-8'],
  '/buys': ['index.html', 'text/html; charset=utf-8'],
  '/logo.svg': ['logo.svg', 'image/svg+xml'],
  '/logo.png': ['logo.png', 'image/png'],
  '/mark-white.svg': ['mark-white.svg', 'image/svg+xml'],
  '/mark-black.svg': ['mark-black.svg', 'image/svg+xml'],
};
http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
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
log(`Lifeline starting. mode=${DRY_RUN ? 'DRY RUN' : 'LIVE'} after-buy=${AFTER_BUY} floor=$${MIN_MCAP_USD} include-BEAT=${INCLUDE_BEAT}` +
  (wallet ? ` wallet=${wallet.publicKey.toBase58()}` : ''));
for (;;) {
  try { await cycle(); } catch (e) { log(`cycle failed: ${e.message}`); }
  state.updatedAt = Date.now();
  state.nextCycleAt = Date.now() + CYCLE_MINUTES * 60000;
  saveState();
  await sleep(CYCLE_MINUTES * 60000);
}
