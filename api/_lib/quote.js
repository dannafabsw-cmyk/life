/* The pairing asset: the token a coin trades against on its curve (its "quote" token). SOL by default; any token a
   launcher picks otherwise, as on Float, where coins pair with stocks and other tokens. Fees come in that token, and
   holders are paid in it.

   Meteora's curve can pair with SPL tokens and with Token 2022 tokens, with limits (its docs, "DBC Token 2022 Support"):
   a Token 2022 token whose extensions aren't all "permissionless" needs a token badge, which Meteora grants, before a
   pool can use it; a token with a transfer fee or a transfer hook needs a different kind of pool, which reset doesn't
   make; and Token 2022's own native SOL can't be used (wrapped SOL is SOL here). readQuote() checks all of that before
   a launch, so a token that can't work is turned down with a reason instead of failing on-chain. */
import crypto from 'crypto';
import { rpc as rpcDefault, b58encode } from './env.js';
import { WSOL, DBC_ID } from './core.js';
import { tokenInfo } from './token.js';

export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const NATIVE_2022 = '9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP';
export const SOL_QUOTE = Object.freeze({ mint: WSOL, symbol: 'SOL', name: 'Solana', decimals: 9, program: TOKEN_PROGRAM, image: null });
export const isSol = q => !q || q.mint === WSOL;
export const quoteOf = coin => (coin && coin.quote && coin.quote.mint ? coin.quote : SOL_QUOTE);

/* Meteora's rule for a pairing (quote) token, as its program checks it: an SPL token, or a Token 2022 token whose only
   extensions are metadata (and a zero transfer fee with its authority revoked), pairs freely. Any other Token 2022 token
   pairs only once Meteora has approved it with a token badge, whatever its extensions are: the badge is Meteora's
   decision, so reset doesn't second-guess it. The one thing reset can't take even with a badge is a token that
   charges a fee on transfers (its config instruction refuses those). */
const FREE = new Set(['metadataPointer', 'tokenMetadata']);

/* What an account's extensions mean for pairing: '' (fine), 'badge' (needs Meteora's approval) or the reason it can't. */
export function extensionVerdict(exts) {
  let badge = false;
  for (const e of exts || []) {
    const name = e && e.extension;
    if (!name || FREE.has(name)) continue;
    if (name === 'transferFeeConfig') {
      const s = e.state || {}, fee = x => Number((x && x.transferFeeBasisPoints) || 0);
      if (fee(s.newerTransferFee) || fee(s.olderTransferFee)) return 'it charges a fee on every transfer, which reset’s curves can’t take.';
      if (s.transferFeeConfigAuthority) badge = true;          // a fee could be switched on later
      continue;
    }
    badge = true;                                            // e.g. confidential transfers, a permanent delegate, a pause switch
  }
  return badge ? 'badge' : '';
}

/* The token at `mint` as a pairing asset: { mint, symbol, name, image, decimals, program }. Throws (status 400) with
   the reason if it can't be one. */
export async function readQuote(mint, { rpc = rpcDefault, info = tokenInfo, badge } = {}) {
  if (mint === WSOL) return { ...SOL_QUOTE };
  if (mint === NATIVE_2022) throw bad('Use SOL itself to pair with SOL.');
  const acct = await rpc('getAccountInfo', [mint, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
  const v = acct && acct.value;
  if (!v) throw bad('No token was found at that address.');
  const program = v.owner;
  if (program !== TOKEN_PROGRAM && program !== TOKEN_2022) throw bad('That address isn’t a token.');
  const p = v.data && v.data.parsed;
  if (!p || p.type !== 'mint') throw bad('That address is a wallet or an account, not a token. Paste the token’s own address.');
  const decimals = Number(p.info.decimals);
  if (!(decimals >= 0 && decimals <= 12)) throw bad('That token’s decimals are outside what the curve can use.');
  if (program === TOKEN_2022) {
    const verdict = extensionVerdict(p.info.extensions);
    if (verdict && verdict !== 'badge') throw bad(`That token can’t be a pairing asset: ${verdict}`);   // only a transfer fee
    if (verdict === 'badge' && !(await (badge ? badge(mint) : false))) {
      const t = await info(mint).catch(() => null), name = (t && t.symbol) || 'That token';
      throw bad(`Meteora hasn’t approved ${name} for bonding curves yet. Tokens like it (most tokenized stocks) need Meteora’s approval, a token badge, before any launchpad can pair with them. The Stocks tab only lists approved ones.`);
    }
  }
  const t = await info(mint).catch(() => null);
  return { mint, program, decimals, symbol: (t && t.symbol) || mint.slice(0, 4), name: (t && t.name) || '', image: (t && t.image) || null };
}
const bad = m => Object.assign(new Error(m), { status: 400 });

/* Does Meteora's token badge for this mint exist? (the SDK's own address for it when it has one) */
export function badgeChecker(S, rpc = rpcDefault) {
  return async mint => {
    const { w3, d } = S.L;
    const m = new w3.PublicKey(mint);
    const addr = typeof d.deriveTokenBadgeAddress === 'function' ? d.deriveTokenBadgeAddress(m)
      : w3.PublicKey.findProgramAddressSync([Buffer.from('token_badge'), m.toBuffer()], new w3.PublicKey(DBC_ID))[0];
    const r = await rpc('getAccountInfo', [addr.toBase58(), { encoding: 'base64', dataSlice: { offset: 0, length: 0 }, commitment: 'confirmed' }]);
    return !!(r && r.value);
  };
}

export { tokenUsd } from './price.js';

/* a whole-token amount, rounded to 3 significant figures (so launches minutes apart share a config) */
export function round3(x) {
  return x > 0 && Number.isFinite(x) ? Number(x.toPrecision(3)) : null;
}

/* The curve's start and graduation in the pairing token: the same dollar amounts as a SOL coin's (startSol and endSol,
   market caps in SOL), at the token's price right now, rounded so launches minutes apart share a config. Throws (status
   400/503) if there's no price or the price leaves no room for a curve. SOL itself passes straight through. */
export function curveIn(quote, { startSol, endSol, solUsd, quoteUsd }) {
  if (isSol(quote)) return { start: startSol, end: endSol, usd: solUsd };
  if (!(quoteUsd > 0)) throw Object.assign(new Error(`Couldn’t get ${quote.symbol}’s price from Jupiter or DexScreener just now, and the $5K start is worked out from it. Try again in a moment.`), { status: 503 });
  const start = round3(startSol * solUsd / quoteUsd), end = round3(endSol * solUsd / quoteUsd);
  if (!(start > 0 && end > start * 1.5)) throw bad(`${quote.symbol}’s price doesn’t leave room for a curve.`);
  return { start, end, usd: quoteUsd };
}

/* Every token Meteora has approved as a bonding-curve pairing asset: one TokenBadge account per mint, owned by the DBC
   program (Anchor zero-copy: an 8-byte discriminator, the mint, 128 bytes of padding = 168 bytes). Plain SPL tokens and
   Token 2022 tokens with only permissionless extensions need no badge, so they aren't in this list but can still pair. */
export const BADGE_SIZE = 168;
export const BADGE_DISC = crypto.createHash('sha256').update('account:TokenBadge').digest().subarray(0, 8);
export async function badgedMints(rpc = rpcDefault) {
  const r = await rpc('getProgramAccounts', [DBC_ID, {
    encoding: 'base64', commitment: 'confirmed', dataSlice: { offset: 8, length: 32 },
    filters: [{ dataSize: BADGE_SIZE }, { memcmp: { offset: 0, bytes: b58encode(BADGE_DISC) } }],
  }]);
  const list = Array.isArray(r) ? r : (r && r.value) || [];
  return [...new Set(list.map(a => b58encode(Buffer.from(a.account.data[0], 'base64'))))];
}

/* ---------- can people actually trade the pairing token? ----------
   A coin's every buy and sell goes through its pairing token. If that token has no pool of its own on Solana, a buy
   with SOL can't get into it except through the coin's own curve, so nearly everything traded is lost (a test launch
   paired with Gilead's xStock, which had no pool, lost 99.9%), and its "price" comes from that curve alone (Jupiter had
   it at $342,195, against a real share price of $171.65). Low liquidity is fine, as on pump.fun: it just needs a pool.
   And for a tokenized stock, the Solana price has to be near the real share price Jupiter reports. */
export const MAX_DRIFT = 0.15;
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
const MAJORS = new Set([WSOL, USDC, USDT]);

/* DexScreener's pairs for a token (its /latest/dex/tokens answer): does the token have a pool of its own? One where
   it's the token being traded, or where it's the price side against SOL, USDC or USDT. A launch coin's curve that
   merely uses it as the pairing token (BLACK/GILDx) doesn't count. */
export function hasPool(j, mint) {
  return ((j && j.pairs) || []).some(p => p && p.chainId === 'solana' && p.baseToken && p.quoteToken
    && (p.baseToken.address === mint || (p.quoteToken.address === mint && MAJORS.has(p.baseToken.address))));
}

/* t: { symbol, usd }. pooled: it has a pool of its own. stock: the real share price, for a tokenized stock Jupiter
   has one for. '' when it's fine, otherwise why not. */
export function unhealthy(t, stock = null, pooled = true) {
  const short = t.mint ? ` (${t.mint.slice(0, 4)}…${t.mint.slice(-4)})` : '';
  const sym = (t.symbol || 'That token') + short;
  if (!pooled) return `${sym} has no pool on Solana to trade it in, so buying a coin paired with it would lose almost everything on the way in and out.`;
  if (stock > 0 && t.usd > 0 && Math.abs(t.usd / stock - 1) > MAX_DRIFT)
    return `${sym}’s price on Solana ($${fmtUsdShort(t.usd)}) is far from the real share price ($${fmtUsdShort(stock)}), so its market there is broken.`;
  return '';
}
const fmtUsdShort = n => n.toLocaleString('en-US', { maximumFractionDigits: n >= 100 ? 0 : 2 });

/* the real share prices Jupiter reports for tokenized stocks (Map mint → $), 50 mints per call */
export async function stockPrices(mints, get) {
  const out = new Map();
  for (let i = 0; i < mints.length; i += 50) {
    const j = await get(`https://lite-api.jup.ag/price/v3?ids=${mints.slice(i, i + 50).join(',')}`).catch(() => null);
    for (const [m, v] of Object.entries(j || {})) if (v && v.stockData && Number(v.stockData.price) > 0) out.set(m, Number(v.stockData.price));
  }
  return out;
}

/* GeckoTerminal's pools for a token (its /tokens/{mint}/pools answer), the same test as hasPool */
export function hasPoolGT(j, mint) {
  const id = x => String((x && x.data && x.data.id) || '').replace(/^solana_/, '');
  return ((j && j.data) || []).some(p => {
    const r = (p && p.relationships) || {}, b = id(r.base_token), q = id(r.quote_token);
    return b === mint || (q === mint && MAJORS.has(b));
  });
}

/* Does this token have a pool of its own? true, false, or null when DexScreener didn't answer (a lookup that failed or
   was rate-limited says nothing about the token, so it never counts as "no pool"). Either DexScreener or GeckoTerminal
   finding a pool is enough; only DexScreener answering with none is a "no". */
export async function poolStatus(mint, get) {
  if (MAJORS.has(mint)) return true;
  const ds = await get(`https://api.dexscreener.com/latest/dex/tokens/${mint}`).catch(() => null);
  if (ds && Array.isArray(ds.pairs) && hasPool(ds, mint)) return true;
  const gt = await get(`https://api.geckoterminal.com/api/v2/networks/solana/tokens/${mint}/pools`).catch(() => null);
  if (gt && Array.isArray(gt.data) && hasPoolGT(gt, mint)) return true;
  // only DexScreener's answer can say "no pool": GeckoTerminal only ever adds a yes (its answer could be read wrong)
  const answered = ds && (Array.isArray(ds.pairs) || ds.pairs === null);
  return answered ? false : null;
}

/* which of these tokens to drop for having no pool (Set): only a definite "no pool" drops one */
export async function poolless(mints, get) {
  const out = new Set();
  for (let i = 0; i < mints.length; i += 4) {
    await Promise.all(mints.slice(i, i + 4).map(async m => { if ((await poolStatus(m, get)) === false) out.add(m); }));
  }
  return out;
}

/* Throws (status 400) if a pairing token can't be traded safely. */
export async function assertHealthy(quote, { get } = {}) {
  if (isSol(quote)) return;
  const g = get || (await import('./price.js')).getJson;
  const [pool, s, stocks] = await Promise.all([poolStatus(quote.mint, g), g(`https://lite-api.jup.ag/tokens/v2/search?query=${quote.mint}`), stockPrices([quote.mint], g)]);
  const t = Array.isArray(s) && s.find(x => x && x.id === quote.mint);
  // DexScreener didn't answer: Jupiter listing no liquidity at all for it settles it
  const has = pool === null && t && !(Number(t.liquidity) > 0) ? false : pool !== false;
  const why = unhealthy({ symbol: quote.symbol, mint: quote.mint, usd: t ? Number(t.usdPrice) || 0 : 0 }, stocks.get(quote.mint) || null, has);
  if (why) throw bad(why);
}
