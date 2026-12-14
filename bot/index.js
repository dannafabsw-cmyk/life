/* The holder payout bot, for Railway (start command: node bot/index.js, which is also `npm start`).
   Railway → the service → Variables:
     RESET_KEY       reset's wallet, the same key as on Vercel: it claims the holders' part from each pool
     PAYOUT_KEY      a new wallet used only to pay holders. Put about 0.02 SOL in it: that opens its own wSOL account
                     once and covers its upkeep; holders' money is kept apart from it in the records
     RPC_URL         your Helius mainnet link (listing a coin's holders needs getProgramAccounts)
     RPC_URL_2 … 9   optional spare Helius links: used in turn when one runs out of credits
     GITHUB_TOKEN    the same token as on Vercel
     GITHUB_REPO     owner/name of the site's repo (Vercel fills this in by itself; Railway doesn't)
     DATA_DIR        where the bot keeps its records: mount a Railway volume there, e.g. /data
     RESET_TREASURY  optional, your wallet: left out of holder payouts, like reset's own wallets
   Payouts start off. Turn them to Test, then On, in the admin panel. */
import http from 'http';
import { solana, parseKey, rpcAny } from '../api/_lib/env.js';
import { readJson, update, INDEX, CLAIMS, PAYOUTS, coinPath } from '../api/_lib/store.js';
import { settings } from '../api/_lib/settings.js';
import { coinUsd, solUsd, tokenUsd } from '../api/_lib/price.js';
import { openStore } from './state.js';
import { makeBot, TIMING } from './run.js';
import { mergeHolderClaims } from './ledger.js';
import { finishPending } from '../api/_lib/handover.js';

function need(name, why) {
  const v = String(process.env[name] || '').trim();
  if (!v) throw new Error(`Set ${name} in Railway → Variables${why ? ` (${why})` : ''}.`);
  return v;
}

/* RPC calls that fail loudly: an error page or a missing result is an error, never "nothing there" */
export async function rpcStrict(method, params) {
  const r = await rpcAny(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }));   // spare links: RPC_URL_2 … 9; sends go out through all of them
  if (!r.ok) throw new Error(`RPC ${method}: HTTP ${r.status}`);
  const j = await r.json();
  if (j.error) throw new Error(`RPC ${method}: ${j.error.message}`);
  if (!('result' in j)) throw new Error(`RPC ${method}: no result`);
  return j.result;
}

export function wire({ S, reset, payer, store }) {
  const b0 = new Map();
  return makeBot({
    S, rpc: rpcStrict, reset, payer, store, coinUsd, solUsd, tokenUsd,
    treasury: String(process.env.RESET_TREASURY || '').trim(),
    settings: () => settings(true),
    readIndex: async () => ((await readJson(INDEX)).data || {}).coins || [],
    readBonus: async () => (await readJson('reg/bonus.json')).data || {},   // rejected proposals' deposits, for holders
    block0Of: async meta => {
      if (meta.block0PartnerLamports != null) return BigInt(meta.block0PartnerLamports);
      if (!b0.has(meta.mint)) { const { data } = await readJson(coinPath(meta.mint)); b0.set(meta.mint, BigInt((data && data.block0PartnerLamports) || 0)); }
      return b0.get(meta.mint);
    },
    ledger: {
      coin: async mint => { const { data } = await readJson(CLAIMS); return ((data && data.coins) || {})[mint] || {}; },
      record: entries => update(CLAIMS, cur => mergeHolderClaims(cur, entries), `Bot: ${entries.length} claim${entries.length === 1 ? '' : 's'} for holders`),
    },
    publish: summary => update(PAYOUTS, () => summary, 'Bot: holder payout summary'),
  });
}

async function main() {
  need('RESET_KEY'); need('RPC_URL', 'a Helius link'); need('GITHUB_TOKEN'); need('GITHUB_REPO', 'owner/name');
  const dir = need('DATA_DIR', 'mount a Railway volume there, e.g. /data');
  const S = await solana();
  const reset = S.authority();
  if (!reset) throw new Error('RESET_KEY isn’t a valid private key. Paste it exactly as Phantom exports it.');
  const pk = parseKey(need('PAYOUT_KEY', 'a new wallet used only for holder payouts'));
  if (!pk) throw new Error('PAYOUT_KEY isn’t a valid private key. Paste it exactly as Phantom exports it.');
  const payer = S.L.w3.Keypair.fromSecretKey(pk.secret);
  if (payer.publicKey.equals(reset.publicKey)) throw new Error('PAYOUT_KEY has to be a different wallet from RESET_KEY.');
  const store = await openStore(dir);
  const bot = wire({ S, reset, payer, store });

  const port = Number(process.env.PORT || 0);
  if (port) http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.end(JSON.stringify(bot.status()));
  }).listen(port);

  console.log(`reset holder payouts: paying from ${payer.publicKey.toBase58()}, records in ${dir}. Ticks every ${TIMING.tickMs / 60_000} minutes.`);

  /* every 30 seconds, whatever the payout mode: finish any launch whose tab closed before the hand-over to its dev */
  (async () => {
    for (;;) {
      await new Promise(r => setTimeout(r, 30_000));
      try { await finishPending(S, { log: m => console.log(`${new Date().toISOString()} ${m}`) }); }
      catch (e) { console.error('pending launches:', e.message || e); }
    }
  })();

  for (;;) {
    await new Promise(r => setTimeout(r, TIMING.tickMs - (Date.now() % TIMING.tickMs)));
    try {
      const st = await bot.tick();
      console.log(`${new Date(st.at).toISOString()} ${st.mode}${st.error ? ` · ${st.error}` : ''}`);
    } catch (e) { console.error('tick failed:', e); }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e.message || e); process.exit(1); });
