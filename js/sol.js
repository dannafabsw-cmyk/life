/* The Solana side of the pages. Nothing secret lives here: every transaction the page sends is signed by the
   connected wallet (launch transactions are built and co-signed by our server first, see /api/launch).
   Coin info is Metaplex Token Metadata; coins trade on Meteora's Dynamic Bonding Curve (DBC). */

export const W3_URL = 'https://esm.sh/@solana/web3.js@1.99.0';
export const DBC_URL = 'https://esm.sh/@meteora-ag/dynamic-bonding-curve-sdk@2.0.1?deps=@solana/web3.js@1.99.0';
export const BN_URL = 'https://esm.sh/bn.js@5.2.1';
export const WSOL = 'So11111111111111111111111111111111111111112';
export const MPL_ID = 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s';
export const LIMITS = { name: 32, symbol: 10, uri: 200, desc: 500 };
export const SUPPLY = 1_000_000_000;

let libsP = null;
export function loadLibs() {
  if (!libsP) libsP = Promise.all([import(W3_URL), import(DBC_URL), import(BN_URL)])
    .then(([w3, dbc, bn]) => ({ w3, dbc, BN: bn.default || bn.BN || bn }))
    .catch(e => { libsP = null; throw e; });
  return libsP;
}

/* ---------- bytes ---------- */
const te = new TextEncoder();
export const byteLen = s => te.encode(s).length;
function cat(...parts) { const n = parts.reduce((a, p) => a + p.length, 0); const o = new Uint8Array(n); let i = 0; for (const p of parts) { o.set(p, i); i += p.length; } return o; }
function bstr(s) { const b = te.encode(s); const o = new Uint8Array(4 + b.length); new DataView(o.buffer).setUint32(0, b.length, true); o.set(b, 4); return o; }
function u16(n) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, n, true); return b; }
function u32(n) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; }
function u64(n) { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(n), true); return b; }
export function b64(bytes) { let s = ''; const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes); for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); }
export function unb64(s) { const bin = atob(s); const o = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) o[i] = bin.charCodeAt(i); return o; }
export async function sha256hex(str) {
  if (!globalThis.crypto || !crypto.subtle) throw new Error('Open this page over https, not a plain http address.');
  const h = await crypto.subtle.digest('SHA-256', te.encode(str)); return [...new Uint8Array(h)].map(x => x.toString(16).padStart(2, '0')).join('');
}

/* ---------- coin info (Metaplex metadata) ---------- */
export function metadataPda(w3, mint) {
  const id = new w3.PublicKey(MPL_ID);
  return w3.PublicKey.findProgramAddressSync([te.encode('metadata'), id.toBytes(), new w3.PublicKey(mint).toBytes()], id)[0];
}

export function decodeMetadata(w3, data) {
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
    if (u8()) o += 1;                                   // edition nonce
    if (u8()) o += 1;                                   // token standard
    if (u8()) collection = { verified: u8() === 1, key: pk() };
    if (u8()) { uses = { useMethod: u8(), remaining: dv.getBigUint64(o, true), total: dv.getBigUint64(o + 8, true) }; o += 16; }
  } catch { /* older accounts can end early */ }
  return { key, updateAuthority, mint, name, symbol, uri, sellerFeeBps, creators, primarySale, isMutable, collection, uses };
}

export async function readCoin(w3, conn, mint) {
  const pda = metadataPda(w3, mint);
  const info = await conn.getAccountInfo(pda);
  if (info) return { pda, ...decodeMetadata(w3, info.data) };
  // no Metaplex account: a Token-2022 coin may keep its info in the mint itself (pump.fun's newer coins do)
  const acct = await conn.getAccountInfo(new w3.PublicKey(mint)).catch(() => null);
  const t = acct && acct.owner && acct.owner.toBase58() === 'TokenzQdBNbLqP7VEhdkAS6EPFLC1PEnBb3dN4BpxSvc' ? token2022Meta(acct.data) : null;
  return t ? { pda: null, ...t } : null;
}
/* a Token-2022 mint's metadata extension (type 19): { name, symbol, uri }, or null */
export function token2022Meta(data) {
  const b = data instanceof Uint8Array ? data : new Uint8Array(data || []);
  if (b.length <= 166 || b[165] !== 1) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = 166;
  while (o + 4 <= b.length) {
    const type = dv.getUint16(o, true), len = dv.getUint16(o + 2, true);
    o += 4;
    if (type === 0 && len === 0) break;
    if (type === 19) {
      let q = o + 64;
      const str = () => { const n = dv.getUint32(q, true); q += 4; const v = new TextDecoder().decode(b.slice(q, q + n)).replace(/\0+$/, ''); q += n; return v; };
      try { return { name: str(), symbol: str(), uri: str() }; } catch { return null; }
    }
    o += len;
  }
  return null;
}

/* many coins at once: one getMultipleAccounts call per 100 */
export async function readCoins(w3, conn, mints) {
  const out = new Map();
  for (let i = 0; i < mints.length; i += 100) {
    const chunk = mints.slice(i, i + 100);
    const infos = await conn.getMultipleAccountsInfo(chunk.map(m => metadataPda(w3, m)));
    infos.forEach((inf, k) => { if (inf) { try { out.set(chunk[k], decodeMetadata(w3, inf.data)); } catch { /* skip unreadable */ } } });
  }
  return out;
}

/* the off-chain info file: { name, symbol, description, image, ... } */
const infoCache = new Map();
export async function fetchInfo(uri, fetchImpl = fetch) {
  if (!uri || !/^https:\/\//.test(uri)) return {};
  if (!infoCache.has(uri)) infoCache.set(uri, fetchImpl(uri).then(r => r.ok ? r.json() : {}).catch(() => ({})));
  const j = await infoCache.get(uri);
  return j && typeof j === 'object' ? j : {};
}

/* Update Metadata Accounts v2 (instruction 15). Keeps royalty, creators, collection and uses as they are, and leaves
   the update authority, primary-sale flag and mutability unchanged. */
export function renameIx(w3, { metadata, authority, current, name, symbol, uri }) {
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
  return new w3.TransactionInstruction({
    programId: new w3.PublicKey(MPL_ID),
    keys: [{ pubkey: metadata, isSigner: false, isWritable: true }, { pubkey: authority, isSigner: true, isWritable: false }],
    data: cat(...parts),
  });
}

/* the 3.5 SOL deposit for a proposal: a plain transfer to reset's wallet, with a memo naming the proposal */
const MEMO_ID = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
export function buildDeposit({ w3, wallet, to, lamports, memo }) {
  return new w3.Transaction().add(
    w3.SystemProgram.transfer({ fromPubkey: wallet, toPubkey: new w3.PublicKey(to), lamports: BigInt(lamports) }),
    new w3.TransactionInstruction({ programId: new w3.PublicKey(MEMO_ID), keys: [], data: te.encode(memo) }));
}

export async function buildRename({ w3, conn, wallet, mint, name, symbol, uri }) {
  const cur = await readCoin(w3, conn, mint);
  if (!cur) throw new Error('No coin info found at that address.');
  if (!cur.isMutable) throw new Error('This coin’s info is locked for good, so nobody can change it.');
  if (!cur.updateAuthority.equals(wallet)) throw new Error('Only the dev’s wallet can rename this coin. Connect that wallet.');
  const tx = new w3.Transaction().add(renameIx(w3, { metadata: cur.pda, authority: wallet, current: cur, name, symbol, uri }));
  return { tx, current: cur };
}

/* ---------- the curve: progress and price, straight from the pool ---------- */
export function priceFromSqrt(sqrtPrice, baseDec = 6, quoteDec = 9) {
  const q = BigInt(sqrtPrice.toString());
  const whole = Number(q >> 64n) + Number(q & ((1n << 64n) - 1n)) / 2 ** 64;
  return whole * whole * 10 ** (baseDec - quoteDec);        // SOL per coin
}

/* every trading fee the pool has taken so far (Meteora's share and the rest), in SOL (or the coin's pairing token, with
   its decimals): the pool keeps running totals. Fees taken in the coin itself are counted at today's price. null if the
   pool doesn't say. */
export function feesPaid(m, priceSol, quoteDec = 9) {
  if (!m) return null;
  const n = k => m[k] != null ? Number(m[k].toString()) : 0;
  if (m.totalTradingQuoteFee == null && m.totalProtocolQuoteFee == null) return null;
  const quote = (n('totalTradingQuoteFee') + n('totalProtocolQuoteFee')) / 10 ** quoteDec;
  const base = (n('totalTradingBaseFee') + n('totalProtocolBaseFee')) / 10 ** 6;
  return quote + base * (priceSol || 0);
}

/* pools: addresses. quotes: { [pool]: { symbol, decimals } } for coins paired with something other than SOL; their
   amounts (raised, the threshold, price, market cap, fees) come out in that token, and `unit` names it. */
export async function readPools(d, conn, pools, quotes = {}) {
  const client = new d.DynamicBondingCurveClient(conn, 'confirmed');
  const out = new Map();
  await Promise.all(pools.map(async addr => {
    try {
      const r = await client.state.getPool(addr);
      const ps = r && (r.poolState || r);
      if (!ps || !ps.config) return;
      const cfg = await cachedConfig(client, ps.config);
      const q = quotes[String(addr)] || null, qd = q ? q.decimals : 9, unit = 10 ** qd;
      const thr = Number(cfg.migrationQuoteThreshold.toString());
      const raised = Number(ps.quoteReserve.toString());
      const migrated = !!(ps.isMigrated && Number(ps.isMigrated));
      const priceSol = priceFromSqrt(ps.sqrtPrice, 6, qd);
      out.set(String(addr), {
        unit: q ? q.symbol : 'SOL', quoteDecimals: qd,
        raisedSol: raised / unit, thresholdSol: thr / unit,
        curvePct: migrated ? 100 : Math.min(100, thr ? raised / thr * 100 : 0),
        migrated, priceSol, mcapSol: priceSol * SUPPLY, creator: ps.creator ? ps.creator.toBase58() : '',
        creatorQuoteFee: BigInt(ps.creatorQuoteFee ? ps.creatorQuoteFee.toString() : '0'),   // unclaimed trading fees, in raw units
        feesSol: feesPaid(ps.metrics, priceSol, qd),
      });
    } catch { /* a pool we can't read yet just shows dashes */ }
  }));
  return out;
}

/* 24h volume and market cap from DexScreener's public API, 30 coins per call. Used for Trending, and for the price
   after a coin graduates to its Meteora pool. */
export async function dexStats(mints, fetchImpl = fetch) {
  const out = new Map();
  for (let i = 0; i < mints.length; i += 30) {
    const chunk = mints.slice(i, i + 30);
    const j = await fetchImpl(`https://api.dexscreener.com/latest/dex/tokens/${chunk.join(',')}`).then(r => r.json()).catch(() => ({}));
    for (const p of j.pairs || []) {
      const m = p.chainId === 'solana' && p.baseToken && p.baseToken.address;
      if (!m || !chunk.includes(m)) continue;
      const liq = (p.liquidity && p.liquidity.usd) || 0;
      const cur = out.get(m) || { vol24Usd: 0, mcapUsd: null, priceUsd: null, liq: -1 };
      cur.vol24Usd += Number(p.volume && p.volume.h24) || 0;
      if (liq > cur.liq) { cur.liq = liq; cur.mcapUsd = Number(p.marketCap || p.fdv) || null; cur.priceUsd = Number(p.priceUsd) || null; }
      out.set(m, cur);
    }
  }
  return out;
}

/* One coin's market from DexScreener's public API: the deepest Solana pool's price, market cap, liquidity and 24h change,
   the 24h volume of all its pools, where it trades, when its first pool opened, and the name, ticker, picture and links
   DexScreener has. null when no pool trades it. */
export async function dexToken(mint, fetchImpl = fetch) {
  const j = await fetchImpl(`https://api.dexscreener.com/latest/dex/tokens/${mint}`).then(r => r.json());
  const ps = ((j && j.pairs) || []).filter(p => p && p.chainId === 'solana' && p.baseToken && p.baseToken.address === mint);
  if (!ps.length) return null;
  ps.sort((a, b) => ((b.liquidity && b.liquidity.usd) || 0) - ((a.liquidity && a.liquidity.usd) || 0));
  const p = ps[0], info = ps.map(x => x.info).find(Boolean) || {};
  const https = u => (typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/.test(u) ? u : null);
  const social = t => https(((info.socials || []).find(s => s && s.type === t) || {}).url);
  const opened = Math.min(...ps.map(x => Number(x.pairCreatedAt) || Infinity));
  const ch = p.priceChange && Number(p.priceChange.h24);
  return {
    priceUsd: Number(p.priceUsd) || null, mcapUsd: Number(p.marketCap || p.fdv) || null,
    liqUsd: Number(p.liquidity && p.liquidity.usd) || null, change24: Number.isFinite(ch) ? ch : null,
    vol24Usd: ps.reduce((a, x) => a + (Number(x.volume && x.volume.h24) || 0), 0),
    dexId: String(p.dexId || ''), pair: String(p.pairAddress || ''), openedAt: Number.isFinite(opened) ? opened : null,
    name: String(p.baseToken.name || ''), symbol: String(p.baseToken.symbol || ''), image: https(info.imageUrl),
    links: { x: social('twitter'), tg: social('telegram'), web: https(((info.websites || [])[0] || {}).url) },
  };
}

/* The dev claims the coin's trading fees (paid in SOL). Same call reset's server makes for the block0 tax. */
export async function buildClaim({ d, BN, w3, conn, wallet, pool, lamports, quote = null }) {
  const client = new d.DynamicBondingCurveClient(conn, 'confirmed');
  const t = await client.creator.claimCreatorTradingFee({
    creator: wallet, payer: wallet, receiver: wallet, pool: new w3.PublicKey(pool),
    maxBaseAmount: new BN(0), maxQuoteAmount: new BN(String(lamports)),
  });
  const tx = new w3.Transaction();
  // fees in another token land in the dev's account for it: opened first if it isn't there (no-op if it is)
  if (quote && quote.mint && quote.mint !== WSOL) tx.add(openAtaIx(w3, { payer: wallet, owner: wallet, mint: new w3.PublicKey(quote.mint), program: new w3.PublicKey(quote.program || TOKEN_PROGRAM) }));
  return tx.add(...t.instructions);
}
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
/* create-idempotent for a wallet's token account (the associated token account program, instruction 1) */
export function openAtaIx(w3, { payer, owner, mint, program }) {
  const ataProg = new w3.PublicKey(ATA_PROGRAM);
  const [ata] = w3.PublicKey.findProgramAddressSync([owner.toBuffer(), program.toBuffer(), mint.toBuffer()], ataProg);
  return new w3.TransactionInstruction({
    programId: ataProg, data: Uint8Array.of(1),
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true }, { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false }, { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: w3.SystemProgram.programId, isSigner: false, isWritable: false }, { pubkey: program, isSigner: false, isWritable: false },
    ],
  });
}
const cfgCache = new Map();
function cachedConfig(client, key) {
  const k = key.toBase58();
  if (!cfgCache.has(k)) cfgCache.set(k, client.state.getPoolConfig(key).catch(e => { cfgCache.delete(k); throw e; }));
  return cfgCache.get(k);
}

/* SOL in dollars, from DexScreener's public API (cached for a minute) */
let solP = null, solAt = 0;
export function solUsd(fetchImpl = fetch) {
  if (solP && Date.now() - solAt < 60_000) return solP;
  solAt = Date.now();
  solP = fetchImpl(`https://api.dexscreener.com/latest/dex/tokens/${WSOL}`).then(r => r.json()).then(j => {
    const ps = (j.pairs || []).filter(p => p.chainId === 'solana' && p.baseToken && p.baseToken.address === WSOL && /^(USDC|USDT)$/.test(p.quoteToken && p.quoteToken.symbol) && Number(p.priceUsd) > 0);
    ps.sort((a, b) => ((b.liquidity && b.liquidity.usd) || 0) - ((a.liquidity && a.liquidity.usd) || 0));
    return ps.length ? Number(ps[0].priceUsd) : null;
  }).catch(() => null);
  return solP;
}

/* ---------- sending ---------- */
export const EXPIRED = 'The transaction expired before it landed. Nothing was spent; try again.';
/* Wait for a sent transaction to confirm, sending it again every 2 seconds until it does (the same signed
   transaction can only land once). It counts as expired only once its blockhash is too old AND a last few looks,
   history included, don't find it: so one that lands right at the end is never reported as failed. */
export async function waitFor(conn, sig, raw, lastValidBlockHeight) {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const look = async (history = false) => (await conn.getSignatureStatuses([sig], history ? { searchTransactionHistory: true } : undefined).catch(() => ({ value: [null] }))).value[0];
  const done = st => {
    if (st && st.err) throw new Error('The transaction failed on-chain: ' + JSON.stringify(st.err));
    return !!(st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized'));
  };
  for (let i = 0; i < 60; i++) {
    await sleep(2000);
    if (done(await look())) return;
    const h = lastValidBlockHeight ? await conn.getBlockHeight('confirmed').catch(() => 0) : 0;
    if (lastValidBlockHeight && h > lastValidBlockHeight) {
      for (let k = 0; k < 3; k++) { await sleep(1500); if (done(await look(true))) return; }
      throw Object.assign(new Error(EXPIRED), { expired: true });
    }
    conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => {});
  }
  throw new Error('Still not confirmed after 2 minutes. Check the transaction link before trying again.');
}

/* A transaction we build here: add a compute budget, a fresh blockhash, then the wallet signs it. */
export async function signAndSend({ w3, conn, provider, wallet, tx, signers = [], units = 200_000, microLamports = 200_000, onStatus = () => {} }) {
  tx.instructions.unshift(w3.ComputeBudgetProgram.setComputeUnitLimit({ units }), w3.ComputeBudgetProgram.setComputeUnitPrice({ microLamports }));
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
  tx.feePayer = wallet; tx.recentBlockhash = blockhash;
  onStatus('Approve it in your wallet…');
  const fromWallet = await provider.signTransaction(tx);
  const signed = w3.Transaction.from(fromWallet.serialize({ requireAllSignatures: false, verifySignatures: false }));
  if (signers.length) signed.partialSign(...signers);
  const raw = signed.serialize();
  onStatus('Sending…');
  const sig = await conn.sendRawTransaction(raw, { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 5 });
  onStatus('Waiting for the network to confirm…', sig);
  await waitFor(conn, sig, raw, lastValidBlockHeight);
  return sig;
}

/* A transaction someone else built whole (a Jupiter swap: a versioned transaction): the wallet signs and we send it. */
export async function signVersioned({ w3, conn, provider, tx, lastValidBlockHeight, onStatus = () => {} }) {
  const vtx = w3.VersionedTransaction.deserialize(unb64(tx));
  onStatus('Approve the swap in your wallet…');
  const signed = await provider.signTransaction(vtx);
  const raw = signed.serialize();
  onStatus('Sending…');
  const sig = await conn.sendRawTransaction(raw, { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 5 });
  onStatus('Waiting for the network to confirm…', sig);
  const height = lastValidBlockHeight || (await conn.getLatestBlockhash('confirmed')).lastValidBlockHeight;
  await waitFor(conn, sig, raw, height);
  return sig;
}

/* The launch: the wallet signs first, then we add the key made in this browser (the new coin's mint), reset co-signs
   last (as the pool's creator), and it goes out through our RPC. That order is what Phantom asks of apps that need
   more than one signature. */
export async function signLaunch({ w3, conn, provider, txs, signers = [], cosign, onStatus = () => {} }) {
  const list = txs.map(t => w3.Transaction.from(unb64(t.tx)));
  onStatus(list.length === 1 ? 'Approve the launch in your wallet…' : `Approve the ${list.length} launch transactions in your wallet…`);
  // one transaction: signTransaction, the request Phantom can preview in full
  const fromWallet = list.length === 1 || !provider.signAllTransactions ? await Promise.all(list.map(t => provider.signTransaction(t))) : await provider.signAllTransactions(list);
  const signed = fromWallet.map(t => w3.Transaction.from(t.serialize({ requireAllSignatures: false, verifySignatures: false })));
  for (const s of signed) {
    const mine = signers.filter(k => s.signatures.some(x => x.publicKey.equals(k.publicKey)));
    if (mine.length) s.partialSign(...mine);
  }
  for (let i = 0; i < signed.length; i++) {
    if (!txs[i].cosign) continue;
    onStatus('Getting reset’s signature…');
    signed[i] = w3.Transaction.from(unb64(await cosign(b64(signed[i].serialize({ requireAllSignatures: false, verifySignatures: false })))));
  }
  const sigs = [];
  for (let i = 0; i < signed.length; i++) {
    const raw = signed[i].serialize();
    onStatus(`Sending ${i + 1} of ${signed.length}…`);
    const sig = await conn.sendRawTransaction(raw, { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 5 });
    onStatus('Waiting for the network to confirm…', sig);
    await waitFor(conn, sig, raw, txs[i].lastValidBlockHeight);
    sigs.push(sig);
  }
  return sigs;
}

/* Launch tickets are kept in this browser until the coin is settled, so a closed tab can finish later. */
const TK = 'reset.tickets';
export function keepTicket(mint, ticket, sig) {
  try { const all = JSON.parse(localStorage.getItem(TK) || '{}'); all[mint] = { ticket, sig: sig || all[mint]?.sig || null, t: Date.now() }; localStorage.setItem(TK, JSON.stringify(all)); } catch { /* private mode */ }
}
export function ticketFor(mint) { try { return JSON.parse(localStorage.getItem(TK) || '{}')[mint] || null; } catch { return null; } }
export function dropTicket(mint) { try { const all = JSON.parse(localStorage.getItem(TK) || '{}'); delete all[mint]; localStorage.setItem(TK, JSON.stringify(all)); } catch { /* ignore */ } }

/* ---------- picture + info upload (stored by /api/meta, signed by the wallet) ---------- */
export async function prepImage(file) {
  const ok = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
  if (!ok.includes(file.type)) throw new Error('Use a PNG, JPG, WebP or GIF picture.');
  const toB64 = async blob => b64(new Uint8Array(await blob.arrayBuffer()));
  if (file.type === 'image/gif') {
    if (file.size > 2_000_000) throw new Error('That GIF is over 2 MB. Use a smaller one.');
    return { mime: 'image/gif', base64: await toB64(file) };
  }
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, 1000 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * s)); c.height = Math.max(1, Math.round(bmp.height * s));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  let mime = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
  let blob = await new Promise(r => c.toBlob(r, mime, 0.9));
  if (blob.size > 2_000_000) { mime = 'image/jpeg'; blob = await new Promise(r => c.toBlob(r, mime, 0.85)); }
  return { mime, base64: await toB64(blob) };
}

export async function signText(provider, text) {
  const out = await provider.signMessage(te.encode(text), 'utf8');
  return b64(out && out.signature ? out.signature : out);
}

export async function uploadInfo({ wallet, api, name, symbol, description, links, image, imageUrl, fetchImpl = fetch }) {
  const payload = JSON.stringify({
    wallet: wallet.toBase58(), ts: Date.now(), name, symbol, description: description || '', links: links || {},
    ...(image ? { image: image.base64, imageType: image.mime } : { imageUrl: imageUrl || '' }),
  });
  // no signature: the launch transaction is what the wallet signs (one request in the wallet, nothing to sign before it)
  const r = await fetchImpl(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ payload }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Upload failed (${r.status}).`);
  if (!j.uri || byteLen(j.uri) > LIMITS.uri) throw new Error('The upload came back without a usable link.');
  return j;
}
