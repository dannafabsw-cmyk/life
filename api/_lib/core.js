/* reset's launch logic. Every function takes the Solana libraries as its first argument (L = { w3, d, BN }), so the
   same code runs on Vercel and in tests. Nothing here holds a key: callers pass reset's authority keypair in.

   How a launch works
   - Config: Meteora DBC, 1B supply, activation by slot. Fee scheduler: 50% in the launch slot (block0), then 1% from
     the next slot on. "First swap with minimum fee" lets the dev's own buy, inside the launch transaction, pay 1%.
     Meteora keeps 20% of every trading fee. Of the rest, 38% goes to the pool creator (the dev's wallet, after
     settle) and 62% to the partner (reset). Meteora only takes whole percents there, so as shares of the whole fee
     that's Meteora 20, dev 30.4, reset 49.6; reset pays 40 of it to holders and uses the other 9.6 to buy back and
     burn $RESET. The site shows this as 40 / 30 / 10 / 20 and says the exact numbers. After graduation the locked
     liquidity is split the same way, 38 creator / 62 partner, so its fees follow suit.
     Every coin starts at a $5K market cap: the curve's starting market cap is set in SOL at launch, from SOL's price
     then (rounded to a whole SOL, so it stays put between launches a few minutes apart). It graduates at 540 SOL.
   - The pool is created with reset's authority as its creator, so the block0 tax lands with reset. Right after
     block0, "settle" claims the creator side of the block0 tax, records the partner side (it stays in reset's partner
     bucket), then hands the pool's creator rights (and so the dev's 30% of all later fees) to the dev's wallet.
   - reset keeps the rename rights (Metaplex update authority) on every coin, so every change follows the rules:
     anyone proposes a change (a copy of any Solana coin, or a custom name, ticker and picture) with a reason and a
     deposit, and the dev approves or rejects it. Approved changes are applied by reset (api/proposals.js). */

export const WSOL = 'So11111111111111111111111111111111111111112';
export const MPL_ID = 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s';
export const DBC_ID = 'dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN';
export const SUPPLY = 1_000_000_000;
export const DECIMALS = 6;
export const SUPPLY_RAW = 10n ** 15n;
export const LIMIT = { name: 32, symbol: 10, uri: 200 };
export const PUMP_START_SOL = 30 * SUPPLY / 1_073_000_000;   // pump.fun's starting market cap: 27.96 SOL
export const RULES = {
  taxBps: 5000, devMaxPct: 4,
  feeBps: 100,                      // 1% on every trade
  protocolPct: 20,                  // Meteora keeps 20% of every trading fee
  creatorPct: 38,                   // of the rest, the dev's wallet gets 38% (whole percents only): 30.4% of the fee
  holdersPct: 40,                   // of the whole fee, shared out to holders by reset; the rest of reset's side buys and burns $RESET
  startUsd: 5000,                   // every coin starts at a $5K market cap, set in SOL at launch from SOL's price
  startMcapSol: Math.round(PUMP_START_SOL * 2 * 100) / 100,   // only a fallback for code that doesn't pass one (55.92 SOL)
  migrationMcapSol: 411,            // only a fallback: coins graduate where pump.fun's do (api/_lib/pump.js), ~411 SOL
  barUsd: 250,                      // no longer used: proposals once needed $250 of holders vouching
  depositSol: 3.5,                  // a proposal's deposit (api/_lib/deposit.js), sent back whatever the dev decides
  windowH: 24,                      // the dev's time to decide once the deposit is in
  reasonMax: 140,
  minTaxClaim: 10_000_000,          // don't bother claiming less than 0.01 SOL (the claim itself costs rent)
};
const bad400 = msg => Object.assign(new Error(msg), { status: 400 });
/* The curve's starting market cap in SOL for a $5K start at SOL's price, rounded to a whole SOL. null when there's
   no price: then nothing launches. */
export function startMcapSolFor(solUsd) {
  if (!(solUsd > 0)) return null;
  return Math.min(300, Math.max(10, Math.round(RULES.startUsd / solUsd)));
}
/* Where the curve graduates, in SOL: where pump.fun's does (gradSol, read from pump.fun by api/_lib/pump.js),
   rounded to a whole SOL, and always at least twice the start so the curve has room. null when there's no price. */
export function endMcapSolFor(solUsd, gradSol = RULES.migrationMcapSol) {
  const start = startMcapSolFor(solUsd);
  if (start == null) return null;
  return Math.min(5000, Math.max(start * 2, Math.round(gradSol)));
}

/* Every change needs a reason. */
export function cleanReason(r) {
  const reason = String(r || '').trim().replace(/\s+/g, ' ').slice(0, RULES.reasonMax);
  if (reason.length < 3) throw bad400('Add a reason for the change.');
  return reason;
}
/* Vamps have to come from a coin on Meteora. DexScreener lists Meteora's pools (DLMM, DAMM, the bonding curve)
   under dexIds that start with "meteora". */
export function onMeteoraDex(j, mint) {
  return ((j && j.pairs) || []).some(p => p.chainId === 'solana' && /^meteora/i.test(String(p.dexId || ''))
    && ((p.baseToken && p.baseToken.address === mint) || (p.quoteToken && p.quoteToken.address === mint)));
}
// Anchor instruction ids: first 8 bytes of sha256("global:<name>")
export const DISC = { init: [140, 85, 215, 176, 102, 54, 104, 79], swap: [248, 198, 158, 145, 225, 117, 135, 200], swap2: [65, 75, 63, 76, 235, 91, 91, 136] };

const te = new TextEncoder();
const eq8 = (data, d) => d.every((x, i) => data[i] === x);

/* ---------- prices ---------- */
/* A DBC pool's price (sqrt Q64.64, raw units) as SOL per whole coin (the coin has 6 decimals, SOL 9). */
export function priceSolFromSqrt(sqrtPrice) {
  const q = BigInt(sqrtPrice.toString());
  const whole = Number(q >> 64n) + Number(q & ((1n << 64n) - 1n)) / 2 ** 64;
  return whole * whole * 10 ** (DECIMALS - 9);
}
/* What a number of raw coin units is worth in dollars. */
export const backingUsd = (raw, priceUsd) => priceUsd > 0 ? Math.round(Number(BigInt(raw)) / 10 ** DECIMALS * priceUsd * 100) / 100 : null;

/* ---------- the curve ---------- */
/* startMcapSol / endMcapSol: market caps in whole units of the pairing token (SOL unless quoteDecimals says otherwise) */
export function curveParams(d, feeBps = RULES.feeBps, startMcapSol = RULES.startMcapSol, endMcapSol = RULES.migrationMcapSol, quoteDecimals = 9) {
  return d.buildCurveWithMarketCap({
    token: {
      tokenType: d.TokenType.SPLToken, tokenBaseDecimal: d.TokenDecimal.SIX, tokenQuoteDecimal: quoteDecimals === 9 ? d.TokenDecimal.NINE : quoteDecimals,
      tokenAuthorityOption: 0,              // the pool creator holds the rename rights (reset at first, see settle)
      totalTokenSupply: SUPPLY, leftover: 0,
    },
    fee: {
      baseFeeParams: { baseFeeMode: d.BaseFeeMode.FeeSchedulerLinear, feeSchedulerParam: { startingFeeBps: RULES.taxBps, endingFeeBps: feeBps, numberOfPeriod: 1, totalDuration: 1 } },
      dynamicFeeEnabled: false,
      collectFeeMode: d.CollectFeeMode.QuoteToken,
      creatorTradingFeePercentage: RULES.creatorPct,          // 38% to the creator, 62% to the partner (reset)
      poolCreationFee: 0,
      enableFirstSwapWithMinFee: true,
    },
    migration: { migrationOption: d.MigrationOption.MET_DAMM_V2, migrationFeeOption: d.MigrationFeeOption.FixedBps100, migrationFee: { feePercentage: 0, creatorFeePercentage: 0 } },
    liquidityDistribution: { partnerPermanentLockedLiquidityPercentage: 100 - RULES.creatorPct, partnerLiquidityPercentage: 0, creatorPermanentLockedLiquidityPercentage: RULES.creatorPct, creatorLiquidityPercentage: 0 },
    lockedVesting: { totalLockedVestingAmount: 0, numberOfVestingPeriod: 0, cliffUnlockAmount: 0, totalVestingDuration: 0, cliffDurationFromMigrationTime: 0 },
    activationType: d.ActivationType.Slot,
    initialMarketCap: startMcapSol,
    migrationMarketCap: endMcapSol,
  });
}

/* What a buy on a brand-new pool gets, without touching the chain. first = the dev's buy inside the launch tx. */
export function quoteFreshBuy(L, client, params, lamports, first = true) {
  const { BN } = L;
  const z = new BN(0);
  const config = {
    ...params, enableFirstSwapWithMinFee: 1, migrationSqrtPrice: params.curve[params.curve.length - 1].sqrtPrice,
    poolFees: { baseFee: { ...params.poolFees.baseFee }, dynamicFee: { initialized: 0, maxVolatilityAccumulator: 0, variableFeeControl: 0, binStep: 0, filterPeriod: 0, decayPeriod: 0, reductionFactor: 0, binStepU128: z } },
  };
  const poolState = { sqrtPrice: params.sqrtStartPrice, quoteReserve: z, baseReserve: new BN(String(SUPPLY)).mul(new BN(10).pow(new BN(DECIMALS))), activationPoint: z, hasSwap: 0,
    volatilityTracker: { lastUpdateTimestamp: z, sqrtPriceReference: z, volatilityAccumulator: z, volatilityReference: z } };
  const q = client.pool.swapQuote({ virtualPool: { poolState }, config, swapBaseForQuote: false, amountIn: new BN(String(lamports)), slippageBps: 0, hasReferral: false, currentPoint: z, eligibleForFirstSwapWithMinFee: first });
  return BigInt(q.outputAmount.toString());
}

/* the most (in the pairing token's raw units) a dev buy can spend and stay within 4% of the supply. hi: an upper bound
   to search below (50 SOL by default; for another pairing token, about 50 SOL's worth of it) */
export function maxDevBuyLamports(L, client, params, hi0 = 50_000_000_000) {
  const cap = BigInt(SUPPLY) * 10n ** BigInt(DECIMALS) * BigInt(RULES.devMaxPct) / 100n;
  let lo = 0, hi = hi0;
  for (let i = 0; i < 64 && hi - lo > 1; i++) {
    const m = Math.floor((lo + hi) / 2);
    if (quoteFreshBuy(L, client, params, m) <= cap) lo = m; else hi = m;
  }
  return lo;
}

/* ---------- launch transactions ---------- */
/* Two transactions, both paid by the launching wallet:
   1. the config (signed by the wallet and the new config key, made in the browser)
   2. the coin + pool, with the dev's first buy (signed by the wallet, the new mint key, and reset as pool creator,
      which co-signs last, see checkCosign) */
/* The launch, as ONE transaction for the wallet: create the pool on a config reset made earlier (api/_lib/configs.js)
   and, if there is one, the dev's first buy. One transaction whose accounts already exist is one Phantom can
   simulate, so it shows the launch plainly instead of a "could be malicious" warning (two transactions where the
   second needs the first's config can't be simulated). Needs three signatures: the wallet (it pays), the new mint's
   key (made in the browser) and reset's, as the pool's creator, added last. */
export async function buildLaunch(L, { conn, client, authority, payer, mint, config, name, symbol, uri, devLamports, startMcapSol = RULES.startMcapSol, endMcapSol = RULES.migrationMcapSol, quoteMint = WSOL, quoteDecimals = 9, microLamports = 150_000 }) {
  const { w3, BN } = L;
  const params = curveParams(L.d, RULES.feeBps, startMcapSol, endMcapSol, quoteDecimals);
  let firstBuyParam;
  let expectedTokens = 0n;
  if (devLamports > 0) {
    expectedTokens = quoteFreshBuy(L, client, params, devLamports);
    const cap = BigInt(SUPPLY) * 10n ** BigInt(DECIMALS) * BigInt(RULES.devMaxPct) / 100n;
    if (expectedTokens > cap) throw Object.assign(new Error(`That dev buy is over ${RULES.devMaxPct}% of the supply.`), { status: 400 });
    firstBuyParam = { buyer: payer, receiver: payer, buyAmount: new BN(String(devLamports)), minimumAmountOut: new BN(String(expectedTokens * 99n / 100n)), referralTokenAccount: null };
  }
  const made = await client.creator.createPoolWithFirstBuy({
    createPoolParam: { baseMint: mint, config, name, symbol, uri, payer, poolCreator: authority },
    ...(firstBuyParam ? { firstBuyParam } : {}),
  });
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
  const tx = new w3.Transaction();
  // the compute limit starts high for the test run (api/launch.js), which then sets it from what the launch used
  tx.add(w3.ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), w3.ComputeBudgetProgram.setComputeUnitPrice({ microLamports }),
    ...made.instructions.filter(ix => ix.programId.toBase58() !== 'ComputeBudget111111111111111111111111111111'));
  tx.feePayer = payer; tx.recentBlockhash = blockhash;
  const pool = L.d.deriveDbcPoolAddress(new w3.PublicKey(quoteMint), mint, config);
  return { tx, pool, lastValidBlockHeight, expectedTokens };
}
/* set a launch's compute limit (its first instruction, see buildLaunch) */
export function setUnits(L, tx, units) {
  tx.instructions[0] = L.w3.ComputeBudgetProgram.setComputeUnitLimit({ units });
  return tx;
}

/* the config transaction reset sends itself (it pays the rent): the fees, the block0 tax and the curve for one
   start and graduation (in SOL). Every coin launched with that pair uses it. */
export async function buildConfig(L, { conn, client, authority, treasury, config, startMcapSol, endMcapSol, quoteMint = WSOL, quoteDecimals = 9, microLamports = 100_000 }) {
  const { w3 } = L;
  const t = await client.partner.createConfig({
    ...curveParams(L.d, RULES.feeBps, startMcapSol, endMcapSol, quoteDecimals), config, feeClaimer: authority, leftoverReceiver: treasury, quoteMint: new w3.PublicKey(quoteMint), payer: authority,
  });
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
  const tx = new w3.Transaction();
  tx.add(w3.ComputeBudgetProgram.setComputeUnitLimit({ units: 100_000 }), w3.ComputeBudgetProgram.setComputeUnitPrice({ microLamports }),
    ...t.instructions.filter(ix => ix.programId.toBase58() !== 'ComputeBudget111111111111111111111111111111'));
  tx.feePayer = authority; tx.recentBlockhash = blockhash;
  return { tx, lastValidBlockHeight };
}

/* reset co-signs the launch transaction last, after the wallet. It signs only if its key is used for one thing: being the
   creator in a DBC "initialize pool" instruction for exactly this coin (same config, mint, name, ticker and link).
   Anything else in the transaction (the wallet's own safety instructions, compute budget, the dev's buy) may not
   reference reset's key at all, and reset is never the fee payer, so the signature can't move reset's funds. */
/* Programs the launch transaction may call. Anything else could buy into the new pool from inside another program, so reset
   won't co-sign it. Lighthouse is the guard program some wallets (Phantom) add on their own. */
export const COSIGN_PROGRAMS = new Set([
  DBC_ID,
  'ComputeBudget111111111111111111111111111111',
  '11111111111111111111111111111111',
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
  'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo',
  'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95',
]);
const bad = msg => Object.assign(new Error(msg), { status: 400 });

/* Before reset co-signs the launch transaction (as the pool's creator) it checks the wallet sent back what was prepared:
   paid by the launching wallet, one pool launch for this coin with the prepared name, ticker and info link, at most
   one buy (the dev's), no bigger than the prepared dev buy (which was checked against the 4% cap), only known
   programs, and reset's key used nowhere else. */
export function checkCosign(L, { tx, ticket, authority }) {
  const A = authority.toBase58();
  if (!tx.feePayer || tx.feePayer.toBase58() === A) throw bad('reset can’t be the fee payer.');
  if (tx.feePayer.toBase58() !== ticket.payer) throw bad('That transaction isn’t paid by the launching wallet.');
  const devLamports = BigInt(ticket.devLamports ?? Math.round(Number(ticket.devBuySol || 0) * 1e9));
  let inits = 0, swaps = 0;
  for (const ix of tx.instructions) {
    const prog = ix.programId.toBase58();
    if (!COSIGN_PROGRAMS.has(prog)) throw bad('That transaction calls a program reset doesn’t co-sign for.');
    const data = ix.data instanceof Uint8Array ? ix.data : Uint8Array.from(ix.data);
    const uses = ix.keys.some(k => k.pubkey.toBase58() === A);
    const isInit = prog === DBC_ID && eq8(data, DISC.init);
    const isSwap = prog === DBC_ID && (eq8(data, DISC.swap) || eq8(data, DISC.swap2));
    if (isInit) {
      inits++;
      const keys = ix.keys.map(k => k.pubkey.toBase58());
      if (!keys.includes(A) || !keys.includes(ticket.config) || !keys.includes(ticket.mint)) throw bad('The launch instruction doesn’t match this coin.');
      // reset may only be the pool's creator: the one signer there that is read-only (the payer slot is writable)
      const mine = ix.keys.filter(k => k.pubkey.toBase58() === A);
      if (mine.length !== 1 || !mine[0].isSigner || mine[0].isWritable) throw bad('reset can only be the pool’s creator in the launch.');
      const s = readStrings(data.subarray(8), 3);
      if (s[0] !== ticket.name || s[1] !== ticket.symbol || s[2] !== ticket.uri) throw bad('The coin’s name, ticker or info link changed after it was prepared.');
    } else if (uses) throw bad('That transaction uses reset’s key somewhere it shouldn’t.');
    else if (isSwap) {
      swaps++;
      if (swapMaxIn(data) > devLamports) throw bad(`The dev buy is bigger than what was prepared (${RULES.devMaxPct}% of the supply at most).`);
    } else if (prog === DBC_ID) throw bad('That transaction does something on the pool besides the launch and the dev buy.');
  }
  if (inits !== 1) throw bad('That isn’t a launch transaction.');
  if (swaps > (devLamports > 0n ? 1 : 0)) throw bad('Only the dev’s own buy can go in the launch transaction.');
  return true;
}
/* The most SOL a DBC swap can spend. swap: { amount_in, minimum_amount_out }. swap2: { amount_0, amount_1, mode }
   where mode 2 (exact out) makes amount_1 the most it can spend, and the other modes make amount_0 the amount in. */
export function swapMaxIn(data) {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (eq8(data, DISC.swap)) return dv.getBigUint64(8, true);
  const mode = data.length > 24 ? data[24] : 0;
  return mode === 2 ? dv.getBigUint64(16, true) : dv.getBigUint64(8, true);
}
function readStrings(b, n) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out = []; let o = 0;
  for (let i = 0; i < n; i++) { const len = dv.getUint32(o, true); o += 4; out.push(new TextDecoder().decode(b.subarray(o, o + len))); o += len; }
  return out;
}

/* ---------- after block0 ---------- */
export async function readPool(L, client, pool) {
  const r = await client.state.getPool(pool);
  const ps = r && (r.poolState || r);
  if (!ps || !ps.config) return null;
  return {
    creator: ps.creator, config: ps.config, baseMint: ps.baseMint, quoteVault: ps.quoteVault,
    activationPoint: Number(ps.activationPoint.toString()),
    creatorQuoteFee: BigInt(ps.creatorQuoteFee ? ps.creatorQuoteFee.toString() : '0'),
    partnerQuoteFee: BigInt(ps.partnerQuoteFee ? ps.partnerQuoteFee.toString() : '0'),
  };
}

/* The SOL that went into the pool in the launch slot (block0), where every buy paid the 50% tax. The launch
   transaction itself (the dev's buy at the normal fee) is left out. Returns null if the RPC can't show the history. */
/* rpc(method, params) is a plain JSON-RPC call. Transactions are read as jsonParsed with version 1 allowed, since
   trading terminals already send v1 transactions that older client libraries can't decode. */
export async function block0Inflow({ rpc, pool, quoteVault, activationSlot, launchSig }) {
  let before, seen = 0, total = 0n, found = false;
  for (let page = 0; page < 6; page++) {
    const sigs = await rpc('getSignaturesForAddress', [String(pool), { limit: 1000, ...(before ? { before } : {}) }]);
    if (!sigs || !sigs.length) break;
    seen += sigs.length;
    for (const s of sigs) {
      if (s.slot !== activationSlot || s.err || s.signature === launchSig) continue;
      found = true;
      const tx = await rpc('getTransaction', [s.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]);
      if (tx && tx.meta && (tx.meta.logMessages || []).some(l => /Instruction: InitializeVirtualPool/.test(l))) continue;   // the launch itself
      total += buyIntoVault(tx, quoteVault);
    }
    if (sigs[sigs.length - 1].slot < activationSlot) break;
    before = sigs[sigs.length - 1].signature;
  }
  if (!seen) return null;
  return found ? total : 0n;
}
/* What a block0 buy leaves in each fee bucket: its 50% fee, less Meteora's 20%, split 38 creator / 62 partner.
   reset is both during block0 (it's the pool creator until settle), so all of it is the block0 tax. */
export function block0Shares(inflow) {
  const fee = BigInt(inflow) * BigInt(RULES.taxBps) / 10000n;
  const ours = fee * BigInt(100 - RULES.protocolPct) / 100n;
  const creator = ours * BigInt(RULES.creatorPct) / 100n;
  return { creator, partner: ours - creator };
}
/* SOL a transaction put into the pool's SOL vault (0 for sells and anything else) */
export function buyIntoVault(tx, quoteVault) {
  if (!tx || !tx.meta || tx.meta.err) return 0n;
  const keys = ((tx.transaction && tx.transaction.message && tx.transaction.message.accountKeys) || []).map(k => String(k.pubkey || k));
  const idx = keys.indexOf(String(quoteVault));
  if (idx < 0) return 0n;
  const amt = arr => { const b = (arr || []).find(x => x.accountIndex === idx); return b ? BigInt(b.uiTokenAmount.amount) : 0n; };
  const delta = amt(tx.meta.postTokenBalances) - amt(tx.meta.preTokenBalances);
  return delta > 0n ? delta : 0n;
}

/* One transaction from reset: claim the tax (if any) and hand the pool's creator rights to the dev's wallet (the one
   that launched). Fees earned after block0 stay in the pool for the dev to claim. */
export async function buildSettle(L, { conn, client, authority, treasury, pool, feeWallet, taxLamports, quote = null, microLamports = 100_000 }) {
  const { w3, BN } = L;
  const tx = new w3.Transaction();
  tx.add(w3.ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }), w3.ComputeBudgetProgram.setComputeUnitPrice({ microLamports }));
  if (taxLamports > 0n && !isSolQuote(quote)) {
    // another pairing token: the tax goes straight to the treasury's account for it
    const claim = await client.creator.claimCreatorTradingFee({ creator: authority, payer: authority, pool, maxBaseAmount: new BN(0), maxQuoteAmount: new BN(taxLamports.toString()), receiver: treasury });
    tx.add(openAtaIx(L, { payer: authority, owner: treasury, mint: new w3.PublicKey(quote.mint), program: quote.program }), ...claim.instructions);
  } else if (taxLamports > 0n) {
    // claim to reset's own wallet (the SDK's plain path, where the creator signs for everything), then pass it on
    const claim = await client.creator.claimCreatorTradingFee({ creator: authority, payer: authority, pool, maxBaseAmount: new BN(0), maxQuoteAmount: new BN(taxLamports.toString()), receiver: authority });
    tx.add(...claim.instructions);
    if (!treasury.equals(authority)) tx.add(w3.SystemProgram.transfer({ fromPubkey: authority, toPubkey: treasury, lamports: taxLamports }));
  }
  const xfer = await client.creator.transferPoolCreator({ pool, creator: authority, newCreator: feeWallet });
  tx.add(...xfer.instructions);
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
  tx.feePayer = authority; tx.recentBlockhash = blockhash;
  return { tx, lastValidBlockHeight };
}

/* ---------- the buyback & burn share, which the owner claims in the admin panel ----------
   reset's side of each pool (Meteora's "partner" bucket) gets 62% of the 80% of every fee that isn't Meteora's:
   49.6% of the fee. 40 of that is the holders' (50/62 of the bucket) and 9.6 is the buyback & burn (12/62), which the
   owner claims and spends by hand. The partner side of a block0 tax is reset's as well. The holders' part never leaves
   the pool here: what can be claimed is what's in the bucket less everything ever earned for holders (holder payouts
   don't exist yet, so none of that has been paid out). */
export const MIN_CLAIM = 100_000;                 // 0.0001 SOL: a claim costs about 0.00001 SOL, so skip less than this
const big = v => BigInt(v || 0), max0 = v => (v > 0n ? v : 0n);
export function ownerShare({ partnerNow, totalTrading, partnerClaimed = 0n, block0Partner = 0n, holdersPaid = 0n }) {
  const now = big(partnerNow);
  // everything reset's bucket ever got: what's there plus what was claimed from it, or, if that record is short,
  // 62% of all trading fees ever (the pool keeps that total), rounded up: Meteora rounds the creator's part down
  const earned = [now + big(partnerClaimed), (big(totalTrading) * 62n + 99n) / 100n].reduce((x, y) => (x > y ? x : y));
  const forHolders = max0(earned - big(block0Partner)) * 50n / 62n;
  const reserved = max0(forHolders - big(holdersPaid));
  return { earned, forHolders, reserved, yours: max0(now - reserved) };
}

const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
/* a wallet's token account for a mint (program: the mint's token program, Token or Token 2022) */
export const ataOf = (L, owner, mint, program = TOKEN_PROGRAM) => L.w3.PublicKey.findProgramAddressSync(
  [owner.toBuffer(), new L.w3.PublicKey(program).toBuffer(), mint.toBuffer()], new L.w3.PublicKey(ATA_PROGRAM))[0];
/* open a wallet's token account for a mint if it isn't open yet (does nothing if it is) */
export function openAtaIx(L, { payer, owner, mint, program = TOKEN_PROGRAM }) {
  const { w3 } = L;
  const ata = ataOf(L, owner, mint, program);
  return new w3.TransactionInstruction({ programId: new w3.PublicKey(ATA_PROGRAM), data: Buffer.from([1]), keys: [
    { pubkey: payer, isSigner: true, isWritable: true }, { pubkey: ata, isSigner: false, isWritable: true }, { pubkey: owner, isSigner: false, isWritable: false },
    { pubkey: mint, isSigner: false, isWritable: false }, { pubkey: w3.SystemProgram.programId, isSigner: false, isWritable: false }, { pubkey: new w3.PublicKey(program), isSigner: false, isWritable: false }] });
}
const isSolQuote = q => !q || !q.mint || q.mint === WSOL;

/* One transaction from reset: claim `lamports` from the pool's partner bucket to reset's own wallet, close the empty
   token account Meteora's claim opens for the coin (so its rent comes straight back), and send the SOL on to the
   treasury (the owner's wallet). Tried on a real pool first: the owner's wallet gets exactly `lamports`, and reset's
   wallet only pays the network fee. */
export async function buildPartnerClaim(L, { conn, client, authority, treasury, pool, baseMint, lamports, quote = null, microLamports = 50_000 }) {
  const { w3, BN } = L;
  if (!isSolQuote(quote)) {
    // another pairing token: claimed straight to the receiver's account for it (opened first if it isn't there)
    const to = treasury || authority, qm = new w3.PublicKey(quote.mint);
    const claim = await client.partner.claimPartnerTradingFee({ pool, feeClaimer: authority, payer: authority, maxBaseAmount: new BN(0), maxQuoteAmount: new BN(lamports.toString()), receiver: to });
    const tx = new w3.Transaction().add(
      w3.ComputeBudgetProgram.setComputeUnitLimit({ units: 160_000 }), w3.ComputeBudgetProgram.setComputeUnitPrice({ microLamports }),
      openAtaIx(L, { payer: authority, owner: to, mint: qm, program: quote.program }), ...claim.instructions);
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
    tx.feePayer = authority; tx.recentBlockhash = blockhash;
    return { tx, lastValidBlockHeight };
  }
  const ata = ataOf(L, authority, baseMint);
  const held = await conn.getAccountInfo(ata, 'confirmed');
  const empty = !held || (held.data.length >= 72 && Buffer.from(held.data).readBigUInt64LE(64) === 0n);   // a token account's amount sits at byte 64
  const claim = await client.partner.claimPartnerTradingFee({ pool, feeClaimer: authority, payer: authority, maxBaseAmount: new BN(0), maxQuoteAmount: new BN(lamports.toString()), receiver: authority });
  const tx = new w3.Transaction().add(
    w3.ComputeBudgetProgram.setComputeUnitLimit({ units: 120_000 }), w3.ComputeBudgetProgram.setComputeUnitPrice({ microLamports }),
    ...claim.instructions);
  if (empty) tx.add(new w3.TransactionInstruction({ programId: new w3.PublicKey(TOKEN_PROGRAM), data: Buffer.from([9]), keys: [     // CloseAccount
    { pubkey: ata, isSigner: false, isWritable: true }, { pubkey: authority, isSigner: false, isWritable: true }, { pubkey: authority, isSigner: true, isWritable: false }] }));
  if (treasury && !treasury.equals(authority)) tx.add(w3.SystemProgram.transfer({ fromPubkey: authority, toPubkey: treasury, lamports: Number(lamports) }));
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
  tx.feePayer = authority; tx.recentBlockhash = blockhash;
  return { tx, lastValidBlockHeight };
}

/* ---------- Metaplex metadata ---------- */
export function metadataPda(L, mint) {
  const { w3 } = L;
  const id = new w3.PublicKey(MPL_ID);
  return w3.PublicKey.findProgramAddressSync([te.encode('metadata'), id.toBytes(), new w3.PublicKey(mint).toBytes()], id)[0];
}
export function decodeMetadata(L, data) {
  const { w3 } = L;
  const b = data instanceof Uint8Array ? data : new Uint8Array(data);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = 0;
  const u8 = () => b[o++];
  const pk = () => { const p = new w3.PublicKey(b.slice(o, o + 32)); o += 32; return p; };
  const str = () => { const n = dv.getUint32(o, true); o += 4; const s = new TextDecoder().decode(b.slice(o, o + n)).replace(/\0+$/, ''); o += n; return s; };
  const key = u8(), updateAuthority = pk(), mint = pk();
  const name = str(), symbol = str(), uri = str();
  const sellerFeeBps = dv.getUint16(o, true); o += 2;
  let creators = null;
  if (u8()) { const n = dv.getUint32(o, true); o += 4; creators = []; for (let i = 0; i < n; i++) creators.push({ address: pk(), verified: u8() === 1, share: u8() }); }
  const primarySale = u8() === 1, isMutable = u8() === 1;
  let collection = null, uses = null;
  try {
    if (u8()) o += 1;
    if (u8()) o += 1;
    if (u8()) collection = { verified: u8() === 1, key: pk() };
    if (u8()) { uses = { useMethod: u8(), remaining: dv.getBigUint64(o, true), total: dv.getBigUint64(o + 8, true) }; o += 16; }
  } catch { /* older accounts can end early */ }
  return { key, updateAuthority, mint, name, symbol, uri, sellerFeeBps, creators, primarySale, isMutable, collection, uses };
}
export async function readMetadata(L, conn, mint) {
  const pda = metadataPda(L, mint);
  const info = await conn.getAccountInfo(pda);
  return info ? { pda, ...decodeMetadata(L, info.data) } : null;
}
function cat(...parts) { const n = parts.reduce((a, p) => a + p.length, 0); const o = new Uint8Array(n); let i = 0; for (const p of parts) { o.set(p, i); i += p.length; } return o; }
function bstr(s) { const b = te.encode(s); const o = new Uint8Array(4 + b.length); new DataView(o.buffer).setUint32(0, b.length, true); o.set(b, 4); return o; }
function u16(n) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, n, true); return b; }
function u32(n) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; }
function u64(n) { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(n), true); return b; }

/* Update Metadata Accounts v2 (instruction 15): new name, ticker and info link; everything else kept. */
export function renameIx(L, { metadata, authority, current, name, symbol, uri }) {
  const { w3 } = L;
  const parts = [Uint8Array.of(15), Uint8Array.of(1), bstr(name), bstr(symbol), bstr(uri), u16(current.sellerFeeBps || 0)];
  if (current.creators && current.creators.length) {
    parts.push(Uint8Array.of(1), u32(current.creators.length));
    for (const c of current.creators) parts.push(c.address.toBytes(), Uint8Array.of(c.verified ? 1 : 0, c.share));
  } else parts.push(Uint8Array.of(0));
  if (current.collection) parts.push(Uint8Array.of(1, current.collection.verified ? 1 : 0), current.collection.key.toBytes());
  else parts.push(Uint8Array.of(0));
  if (current.uses) parts.push(Uint8Array.of(1, current.uses.useMethod), u64(current.uses.remaining), u64(current.uses.total));
  else parts.push(Uint8Array.of(0));
  parts.push(Uint8Array.of(0), Uint8Array.of(0), Uint8Array.of(0));
  return new w3.TransactionInstruction({ programId: new w3.PublicKey(MPL_ID), keys: [{ pubkey: metadata, isSigner: false, isWritable: true }, { pubkey: authority, isSigner: true, isWritable: false }], data: cat(...parts) });
}
/* Same instruction, used only to hand the rename rights to someone else. */
export function authorityIx(L, { metadata, authority, newAuthority }) {
  const { w3 } = L;
  const data = cat(Uint8Array.of(15, 0, 1), new w3.PublicKey(newAuthority).toBytes(), Uint8Array.of(0, 0));
  return new w3.TransactionInstruction({ programId: new w3.PublicKey(MPL_ID), keys: [{ pubkey: metadata, isSigner: false, isWritable: true }, { pubkey: authority, isSigner: true, isWritable: false }], data });
}
