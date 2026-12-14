/* $RESET's own pool, wherever it was launched: from reset's coin list if it launched on reset, otherwise found on
   Meteora's bonding curve by its CA (the one pasted in the admin panel). All of its fees are the owner's: reset's side
   (claimed with RESET_KEY) and the creator's side (claimed with RESET_DEPLOY_KEY, the wallet it was launched from). */
const WSOL = 'So11111111111111111111111111111111111111112';
const found = new Map();                                    // mint → { pool, at }: where a mint's pool is barely changes

export async function housePool(S, mint, coins = []) {
  if (!mint) return null;
  const listed = (coins || []).find(c => c.mint === mint && c.pool);
  if (listed) return listed.pool;
  const f = found.get(mint);
  if (f && Date.now() - f.at < 30 * 60_000) return f.pool;
  const r = await S.client().state.getPoolByBaseMint(new S.L.w3.PublicKey(mint));
  const pk = r && (r.publicKey || r.pubkey);
  const pool = pk ? pk.toBase58() : null;
  if (pool) found.set(mint, { pool, at: Date.now() });
  return pool;
}

/* { pool, creator, sol, trading, creatorWaiting, partnerWaiting } in raw units of its pairing token (lamports when
   sol is true), or null when $RESET isn't on Meteora's bonding curve (yet). trading: every fee it has made, less
   Meteora's part. */
export async function houseFees(S, mint, coins = []) {
  const pool = await housePool(S, mint, coins);
  if (!pool) return null;
  const r = await S.client().state.getPool(new S.L.w3.PublicKey(pool));
  const ps = r && (r.poolState || r);
  if (!ps || !ps.config) return null;
  const listed = (coins || []).find(c => c.mint === mint);
  let quote = listed ? (listed.quote && listed.quote.mint) || WSOL : null;
  if (!quote) {
    const cfg = await S.client().state.getPoolConfig(ps.config).catch(() => null);
    quote = cfg && cfg.quoteMint ? cfg.quoteMint.toBase58() : null;
  }
  const n = x => BigInt(x ? x.toString() : '0');
  const m = ps.metrics || {};
  return {
    pool, creator: ps.creator ? ps.creator.toBase58() : null, sol: quote === WSOL,
    trading: n(m.totalTradingQuoteFee).toString(),
    creatorWaiting: n(ps.creatorQuoteFee).toString(), partnerWaiting: n(ps.partnerQuoteFee).toString(),
    migrated: !!(ps.isMigrated && Number(ps.isMigrated)),
  };
}

/* the deployer claims $RESET's creator fees into its own wallet (SOL pools only) */
export async function claimHouseCreator(S, mint, coins = []) {
  const k = S.deployer();
  if (!k) throw Object.assign(new Error('Add RESET_DEPLOY_KEY in Vercel first.'), { status: 409 });
  const h = await houseFees(S, mint, coins);
  if (!h) throw Object.assign(new Error('$RESET isn’t on Meteora’s bonding curve, so there are no creator fees to claim here.'), { status: 409 });
  if (!h.sol) throw Object.assign(new Error('$RESET isn’t paired with SOL. Claim its creator fees on Meteora.'), { status: 409 });
  if (h.creator !== k.publicKey.toBase58()) throw Object.assign(new Error(`$RESET’s creator is ${h.creator}, not the RESET_DEPLOY_KEY wallet.`), { status: 409 });
  const amount = BigInt(h.creatorWaiting);
  if (amount <= 0n) throw Object.assign(new Error('Nothing to claim yet.'), { status: 409 });
  const { w3, BN } = S.L;
  const t = await S.client().creator.claimCreatorTradingFee({
    creator: k.publicKey, payer: k.publicKey, receiver: k.publicKey, pool: new w3.PublicKey(h.pool),
    maxBaseAmount: new BN(0), maxQuoteAmount: new BN(amount.toString()),
  });
  const tx = new w3.Transaction().add(
    w3.ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), w3.ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100_000 }),
    ...t.instructions.filter(ix => ix.programId.toBase58() !== 'ComputeBudget111111111111111111111111111111'));
  const { blockhash, lastValidBlockHeight } = await S.conn().getLatestBlockhash('confirmed');
  tx.feePayer = k.publicKey; tx.recentBlockhash = blockhash; tx.sign(k);
  const sig = await S.sendAndConfirm(tx, lastValidBlockHeight);
  return { sig, lamports: amount.toString() };
}
