/* The hand-over right after block0: claim the creator side of the block0 tax, make the dev's wallet the pool's creator
   (so the dev claims their own fees on Meteora or Axiom from then on) and list the coin on Explore.

   The launch page asks for it as soon as block0 is over. So that a closed tab can never leave a coin's creator stuck on
   reset's wallet, every co-signed launch is also written to reg/pending.json, and the payout bot on Railway finishes
   any that are still there a minute later (finishPending). Whoever is first does it; the other finds it done. */
import { HttpError } from './http.js';
import { RULES, readPool, block0Inflow, block0Shares, buildSettle } from './core.js';
import { readJson, update, coinPath, saveCoin } from './store.js';
import { rpc } from './env.js';

export const PENDING = 'reg/pending.json';
const SIG = /^[1-9A-HJ-NP-Za-km-z]{80,90}$/;

export function coinRecord(t, sig) {
  return {
    mint: t.mint, pool: t.pool, config: t.config, mode: t.mode, feeBps: t.feeBps, startUsd: t.startUsd, startMcapSol: t.startMcapSol,
    ...(t.quote ? { quote: t.quote } : {}),                 // the pairing token, when it isn't SOL (its amounts are in it)
    barUsd: RULES.barUsd, windowH: RULES.windowH,
    createdAt: t.t, dev: t.payer, feeWallet: t.feeWallet, name: t.name, symbol: t.symbol, uri: t.uri, image: t.image, links: t.links || {},
    launchSig: typeof sig === 'string' && SIG.test(sig) ? sig : null,
    history: [{ t: t.t, name: t.name, symbol: t.symbol, uri: t.uri, image: t.image, by: 'launch', sig: typeof sig === 'string' && SIG.test(sig) ? sig : null }],
  };
}

/* the launch transaction: the pool's oldest signature (for the coin record, and to leave the dev's own buy out of the tax) */
async function launchSigOf(pool, rpcImpl = rpc) {
  const list = await rpcImpl('getSignaturesForAddress', [pool, { limit: 1000, commitment: 'confirmed' }]).catch(() => null);
  return Array.isArray(list) && list.length && list.length < 1000 ? list[list.length - 1].signature : null;
}

/* t: the launch ticket's contents. sig: the launch signature, if known. Throws a 425 (code 'not_landed' or 'block0')
   when it's too early. Returns { coin, taxLamports, sig } or { coin, already: true }. */
export async function finishLaunch(S, t, sig, { rpcImpl = rpc } = {}) {
  const { L, conn, client, authority, treasury, sendAndConfirm } = S, { w3 } = L;
  const a = authority();
  const pool = new w3.PublicKey(t.pool);
  const info = await readPool(L, client(), pool).catch(() => null);
  if (!info) throw Object.assign(new HttpError(425, 'The launch hasn’t landed yet.'), { code: 'not_landed' });
  if (info.config.toBase58() !== t.config || info.baseMint.toBase58() !== t.mint) throw new HttpError(400, 'That pool doesn’t match the ticket.');
  if (!(typeof sig === 'string' && SIG.test(sig))) sig = await launchSigOf(t.pool, rpcImpl);
  const fresh = coinRecord(t, sig);
  if (!info.creator.equals(a.publicKey)) {                 // already handed over (a retry, a second tab, or the bot)
    const have = (await readJson(coinPath(t.mint))).data;
    if (have) return { coin: have, already: true };
    await saveCoin(fresh, `Listed $${t.symbol}`);
    return { coin: fresh, already: true };
  }
  const slot = await conn().getSlot('confirmed');
  if (slot <= info.activationPoint) throw Object.assign(new HttpError(425, 'Block0 isn’t over yet.'), { code: 'block0' });
  /* The block0 tax lands in both fee buckets: 38% in the creator's (claimed here, before the dev takes over) and
     62% in the partner's, which is reset's anyway. The partner side is recorded so payouts leave it out. */
  const inflow = await block0Inflow({ rpc: rpcImpl, pool: t.pool, quoteVault: info.quoteVault.toBase58(), activationSlot: info.activationPoint, launchSig: sig }).catch(() => null);
  let tax, partnerTax;
  if (inflow === null) {                                    // RPC without history: right after launch, it's all block0
    tax = slot - info.activationPoint < 150 ? info.creatorQuoteFee : 0n;
    partnerTax = tax * BigInt(100 - RULES.creatorPct) / BigInt(RULES.creatorPct);
  } else ({ creator: tax, partner: partnerTax } = block0Shares(inflow));
  if (tax > info.creatorQuoteFee) tax = info.creatorQuoteFee;
  if (partnerTax > info.partnerQuoteFee) partnerTax = info.partnerQuoteFee;
  const claim = t.quote ? (tax > 0n ? tax : 0n) : tax >= BigInt(RULES.minTaxClaim) ? tax : 0n;   // another pairing token: any tax at all
  const { tx, lastValidBlockHeight } = await buildSettle(L, {
    conn: conn(), client: client(), authority: a.publicKey, treasury: treasury(), pool,
    feeWallet: new w3.PublicKey(t.feeWallet), taxLamports: claim, quote: t.quote || null,
  });
  tx.sign(a);
  const settleSig = await sendAndConfirm(tx, lastValidBlockHeight);
  const coin = { ...fresh, taxLamports: claim.toString(), block0PartnerLamports: partnerTax.toString(), settleSig };
  await saveCoin(coin, `Launched $${t.symbol}`);
  return { coin, taxLamports: claim.toString(), sig: settleSig };
}

/* at co-sign: keep the ticket so the hand-over happens even if the launch tab closes */
export const remember = t => update(PENDING, cur => ({ ...(cur || {}), [t.mint]: { t, at: Date.now() } }), `Launch pending: $${t.symbol}`);
export async function forget(mint) {
  const { data } = await readJson(PENDING);
  if (!data || !data[mint]) return;
  await update(PENDING, cur => { const n = { ...(cur || {}) }; delete n[mint]; return n; }, 'Launch handed over');
}

/* Finish launches still pending after minAgeMs. A launch whose pool never appeared (the wallet popup was closed, or it
   failed) is dropped after maxAgeMs; one that did land is retried until it's done. */
export async function finishPending(S, { now = Date.now(), minAgeMs = 45_000, maxAgeMs = 20 * 60_000, log = () => {}, finish = finishLaunch,
  read = async () => (await readJson(PENDING)).data, drop = forget } = {}) {
  const data = await read();
  const out = { done: 0, waiting: 0, dropped: 0 };
  for (const [mint, e] of Object.entries(data || {})) {
    const age = now - (Number(e && e.at) || 0);
    if (!e || !e.t || age < minAgeMs) { out.waiting++; continue; }
    try {
      const r = await finish(S, e.t, null);
      await drop(mint);
      out.done++;
      if (!r.already) log(`handed $${e.t.symbol} over to its dev (${mint})`);
    } catch (err) {
      if (err && err.code === 'not_landed' && age > maxAgeMs) {
        // only once Solana itself says there's no such pool (not when the RPC just didn't answer)
        const acct = await S.conn().getAccountInfo(new S.L.w3.PublicKey(e.t.pool), 'confirmed').catch(() => undefined);
        if (acct === null) { await drop(mint).catch(() => {}); out.dropped++; continue; }
      }
      out.waiting++;
      if (!(err && err.code)) log(`hand-over for $${e.t.symbol} (${mint}) will be tried again: ${err && err.message}`);
    }
  }
  return out;
}
