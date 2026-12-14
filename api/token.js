/* GET /api/token
     ?m=<mint>        a coin's name, ticker, picture, description and links, for the page of a coin reset didn't launch
                      (reset's own launches come from /api/coins). Read from Solana and DexScreener (api/_lib/token.js).
     ?q=<text>        pairing tokens to launch against: Jupiter's token search (by name, ticker or address).
     ?list=pairs      what a coin can pair with: SOL, USDC, pump.fun's custom pairs (read live from its program on
                      Solana) and Float's (a saved list), each as a stock, crypto or meme, with market cap, liquidity
                      and price from Jupiter, and only those that work on a Meteora curve. Any other token: paste it.
     ?price=<mints>   dollar prices of up to 20 pairing tokens (Jupiter, then DexScreener), for the coin cards
     ?pair=<mint>     can a coin pair with this token? Its details, dollar price, the curve in it (start, graduation and
                      what fills it, the same dollar amounts as a SOL coin's) and the biggest dev buy, or why it can't.
   All public, no keys. Answers are kept at Vercel's edge for a little while. */
import { route, send, query, HttpError } from './_lib/http.js';
import { isAddress, solana, rpc as rpcDefault, b58encode } from './_lib/env.js';
import { tokenInfo } from './_lib/token.js';
import { getJson, solUsd, tokenUsd } from './_lib/price.js';
import { readQuote, badgeChecker, curveIn, isSol, SOL_QUOTE, badgedMints, TOKEN_PROGRAM, TOKEN_2022, unhealthy, stockPrices, assertHealthy, extensionVerdict } from './_lib/quote.js';
import { FLOAT_PAIRS } from './_lib/floatpairs.js';
import { pumpGraduationSol } from './_lib/pump.js';
import { RULES, curveParams, maxDevBuyLamports, startMcapSolFor, endMcapSolFor } from './_lib/core.js';

const JUP = 'https://lite-api.jup.ag/tokens/v2/search?query=';
const JUP_VERIFIED = 'https://lite-api.jup.ag/tokens/v2/tag?query=verified';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

/* pump.fun's custom pairs: its program's quote-control account (the PDA of "quote-control") lists every quote mint it
   allows, each with its starting reserves. Anchor/Borsh: discriminator, admin, reserves_admin, 32 reserved bytes, then a
   vector of { mint, initial_virtual_quote_reserves: u64 }. */
export const PUMP_QUOTE_CONTROL = '6z6GDdfb2AjR9ZhJmAUQ5cipJCVxQvLJhB2H8mCwTFBP';
export const QC_DISC = Buffer.from([56, 244, 35, 238, 193, 213, 162, 201]);
export function decodeQuoteControl(buf) {
  const at = 8 + 32 + 32 + 32;
  if (!buf || buf.length < at + 4 || !Buffer.from(buf.subarray(0, 8)).equals(QC_DISC)) return null;
  const n = buf.readUInt32LE(at);
  if (n > 10_000 || at + 4 + n * 40 > buf.length) return null;
  const out = [];
  for (let i = 0; i < n; i++) out.push(b58encode(buf.subarray(at + 4 + i * 40, at + 36 + i * 40)));
  return out;
}
export async function pumpQuoteMints(rpc = rpcDefault) {
  const r = await rpc('getAccountInfo', [PUMP_QUOTE_CONTROL, { encoding: 'base64', commitment: 'confirmed' }]);
  const v = r && r.value;
  const list = v && decodeQuoteControl(Buffer.from(v.data[0], 'base64'));
  if (!list) throw new Error('pump.fun’s pair list wasn’t readable.');
  return list;
}

/* a Jupiter search result → what the picker shows */
export function jupToken(t) {
  const tags = Array.isArray(t.tags) ? t.tags : [];
  return {
    mint: t.id, symbol: t.symbol || '', name: t.name || '', image: t.icon || null, decimals: Number(t.decimals),
    program: t.tokenProgram || null, usd: Number(t.usdPrice) > 0 ? Number(t.usdPrice) : null,
    verified: !!t.isVerified, stock: ['stocks', 'xstocks', 'equities'].some(x => tags.includes(x)) || /xStock|tokeni[sz]ed (stock|equit)|ondo tokeni[sz]ed|backpack securities/i.test(t.name || ''),
    liquidity: Number(t.liquidity) || 0, mcap: Number(t.mcap) || 0, tags,
  };
}

export async function search(q, get = getJson) {
  const j = await get(JUP + encodeURIComponent(q));
  if (!Array.isArray(j)) return [];
  return j.map(jupToken).filter(t => t.mint);
}

/* The checkmark: every xStock and every Backpack stock, and any token pump.fun or Float lists as a pair. Nothing
   else, whatever Jupiter says about it. */
export const isXStock = t => (t.tags || []).includes('xstocks') || /\bxStock\b/.test(t.name || '');
export const isBackpackStock = t => /backpack securities/i.test(t.name || '');
export function checked(t, listed) { return isXStock(t) || isBackpackStock(t) || listed.has(t.mint); }

/* pump.fun's and Float's pairs as one set (pump.fun's read from Solana, kept 10 minutes; Float's saved) */
let listedKept = { at: 0, v: null };
export async function listedMints({ pump = pumpQuoteMints, now = Date.now() } = {}) {
  if (listedKept.v && now - listedKept.at < 10 * 60_000) return listedKept.v;
  const pl = await pump().catch(() => null);
  const v = new Set([...(pl || []), ...Object.values(FLOAT_PAIRS).flat()]);
  if (pl && pl.length) listedKept = { at: now, v };
  return v;
}

/* stock, crypto or meme, as pump.fun sorts its pairs */
export function kindOf(t) {
  if (t.stock) return 'stock';
  if (['major', 'stable', 'lst'].some(x => t.tags.includes(x)) || /bitcoin|ether(eum)?|wrapped|\b(btc|eth|gold|silver)\b/i.test(`${t.name} ${t.symbol}`)) return 'crypto';
  return 'meme';                                            // everything else: pump.fun and bonk coins, and the like
}

/* Token 2022 mints' extensions, read from Solana (100 per call): Map mint → its extension list */
export async function mintExtensions(mints, call = rpcDefault) {
  const out = new Map();
  for (let i = 0; i < mints.length; i += 100) {
    const r = await call('getMultipleAccounts', [mints.slice(i, i + 100), { encoding: 'jsonParsed', commitment: 'confirmed' }]).catch(() => null);
    ((r && r.value) || []).forEach((a, k) => {
      const info = a && a.data && a.data.parsed && a.data.parsed.info;
      if (info) out.set(mints[i + k], info.extensions || []);
    });
  }
  return out;
}

/* What a coin can pair with: SOL and USDC, every pair pump.fun lists (read live from its program on Solana, so a pair
   it adds shows up here too) and every pair Float lists (api/_lib/floatpairs.js). Nothing else: any other token works
   by pasting its address. Each shows only if a curve can be set in it and people can trade it: it pairs on Meteora
   (a plain SPL token, a Token 2022 token with only metadata, or one Meteora approved with a badge), it has a price, a
   name and some liquidity (any amount), and a stock's price is near its real share price. Kept for 10 minutes. */
let pairsKept = { at: 0, v: null };
const STOCK_GROUPS = new Set(['xstock', 'sunrise', 'prestock']);
export async function pairs({ badges = badgedMints, pump = pumpQuoteMints, get = getJson, exts = mintExtensions, now = Date.now() } = {}) {
  if (pairsKept.v && now - pairsKept.at < 10 * 60_000) return pairsKept.v;
  const floatGroup = new Map();
  for (const [g, list] of Object.entries(FLOAT_PAIRS)) for (const m of list) if (!floatGroup.has(m)) floatGroup.set(m, g);
  const [bl, pl, verified] = await Promise.all([badges().catch(() => []), pump().catch(() => []), get(JUP_VERIFIED)]);
  const badged = new Set(bl), pumpSet = new Set(pl);
  const wanted = [...new Set([SOL_QUOTE.mint, USDC, ...pl, ...floatGroup.keys()])];
  const all = new Map((Array.isArray(verified) ? verified : []).map(jupToken).map(t => [t.mint, t]));
  const known = new Map(wanted.filter(m => all.has(m)).map(m => [m, all.get(m)]));
  const missing = wanted.filter(m => !known.has(m));        // not verified by Jupiter: look them up, 20 at a time
  for (let i = 0; i < missing.length; i += 20) for (const t of await search(missing.slice(i, i + 20).join(','), get).catch(() => [])) if (wanted.includes(t.mint)) known.set(t.mint, t);
  // Token 2022 tokens Meteora hasn't badged pair only if their extensions are metadata alone
  const t22 = [...known.values()].filter(t => t.program === TOKEN_2022 && !badged.has(t.mint)).map(t => t.mint);
  const ext = await exts(t22).catch(() => new Map());
  const pairsOnMeteora = t => t.program === TOKEN_PROGRAM || badged.has(t.mint) || (t.program === TOKEN_2022 && ext.has(t.mint) && extensionVerdict(ext.get(t.mint)) === '');
  const usable = t => t.usd > 0 && t.liquidity > 0 && t.symbol && t.name && !t.name.startsWith(t.mint.slice(0, 4)) && pairsOnMeteora(t);
  const out = [];
  for (const t of known.values()) {
    if (!usable(t)) continue;
    const g = floatGroup.get(t.mint);
    // Float's stock groups (xStock, Sunrise, PreStock) are stocks unless the token is plainly crypto (Sunrise also
    // brings over coins like LINK); its Custom group is memes; its other groups crypto; pump.fun's, by Jupiter's tags
    const kind = t.stock ? 'stock' : STOCK_GROUPS.has(g) ? (kindOf(t) === 'crypto' ? 'crypto' : 'stock') : g === 'custom' ? 'meme' : g ? 'crypto' : kindOf(t);
    out.push({ ...t, kind, pump: pumpSet.has(t.mint), float: floatGroup.has(t.mint), verified: true });   // pump.fun's or Float's: checked
  }
  const real = await stockPrices(out.filter(t => t.kind === 'stock').map(t => t.mint), get);
  const safe = out.filter(t => !unhealthy(t, real.get(t.mint), true));
  safe.sort((a, b) => b.mcap - a.mcap);
  const v = {
    tokens: safe.map(({ tags, ...t }) => t),
    pump: { listed: pl.length, here: safe.filter(t => t.pump).length },
    float: { listed: floatGroup.size, here: safe.filter(t => t.float).length },
  };
  // an empty list means the lookups failed (Jupiter busy), not that nothing pairs: it's never kept. The last good
  // list is served meanwhile, and the next request builds it again.
  if (!v.tokens.length) return pairsKept.v || v;
  pairsKept = { at: now, v };
  return v;
}

/* the curve in a pairing token, and the most a dev can buy in it */
const curveCache = new Map();
export async function pairCheck(mint, deps = {}) {
  const { S = await solana(), sol = await solUsd(), grad = await pumpGraduationSol(), price = tokenUsd, read = readQuote, health = assertHealthy } = deps;
  const quote = mint === SOL_QUOTE.mint ? { ...SOL_QUOTE } : await read(mint, { badge: badgeChecker(S) });
  await health(quote);
  const startSol = startMcapSolFor(sol), endSol = endMcapSolFor(sol, grad);
  if (!startSol) throw Object.assign(new Error('Couldn’t get SOL’s price. Try again in a minute.'), { status: 503 });
  const cv = curveIn(quote, { startSol, endSol, solUsd: sol, quoteUsd: isSol(quote) ? sol : await price(quote.mint) });
  const key = `${quote.mint}:${cv.start}-${cv.end}`;
  if (!curveCache.has(key)) {
    const params = curveParams(S.L.d, RULES.feeBps, cv.start, cv.end, quote.decimals);
    const unit = 10 ** quote.decimals;
    const hi = Math.min(Number.MAX_SAFE_INTEGER, Math.ceil(50 * sol / cv.usd * unit));
    curveCache.set(key, { fill: Number(params.migrationQuoteThreshold.toString()) / unit, maxDev: maxDevBuyLamports(S.L, S.client(), params, hi) / unit });
  }
  const c = curveCache.get(key);
  const jup = isSol(quote) ? null : (await search(quote.mint).catch(() => [])).find(t => t.mint === quote.mint);
  const images = [jup && jup.image, quote.image].filter(Boolean);
  return { ok: true, quote: { ...quote, images }, usd: cv.usd, start: cv.start, end: cv.end, fill: c.fill, maxDev: c.maxDev };
}

export default route(async (req, res) => {
  if (req.method !== 'GET') throw new HttpError(405, 'Use GET.');
  const q = query(req, 'q'), list = query(req, 'list'), pair = query(req, 'pair'), price = query(req, 'price');
  if (price != null) {                                     // dollar prices of pairing tokens, for the coin cards and pages
    const mints = [...new Set(String(price).split(',').filter(isAddress))].slice(0, 20);
    const prices = Object.fromEntries(await Promise.all(mints.map(async m => [m, (await tokenUsd(m).catch(() => null)) || null])));
    const all = mints.every(m => prices[m] > 0);
    return send(res, 200, { prices }, all ? 'public, s-maxage=30' : 'no-store');   // a missing price is never kept
  }
  if (list === 'pairs') {
    const v = await pairs();
    return send(res, 200, v, v.tokens.length ? 'public, s-maxage=900, stale-while-revalidate=86400' : 'no-store');   // an empty one is never cached
  }
  if (q != null) {
    const text = String(q).trim().slice(0, 64);
    if (!text) return send(res, 200, { tokens: [] });
    // only tokens a curve could be set in: with a price and a real name (a pasted address is checked on its own)
    const [res0, listed] = await Promise.all([search(text), listedMints()]);
    const found = res0.filter(t => t.mint === text || (t.usd > 0 && t.name && t.symbol))   // picking one checks its pool
      .map(t => ({ ...t, verified: checked(t, listed) }));
    found.sort((a, b) => (b.mint === text) - (a.mint === text) || b.verified - a.verified || b.liquidity - a.liquidity);   // the real one above copycats
    // an empty answer (Jupiter busy) is never kept at the edge, so the next visitor asks again
    return send(res, 200, { tokens: found.slice(0, 20).map(t => ({ ...t, kind: kindOf(t), tags: undefined })) }, found.length ? 'public, s-maxage=120' : 'no-store');
  }
  if (pair != null) {
    if (!isAddress(pair)) throw new HttpError(400, 'That isn’t a token address.');
    try { return send(res, 200, await pairCheck(pair), 'public, s-maxage=60'); }
    catch (e) {
      if (e.status === 400) return send(res, 200, { ok: false, mint: pair, reason: e.message }, 'no-store');
      throw e;
    }
  }
  const m = query(req, 'm');
  if (!isAddress(m)) throw new HttpError(400, 'That isn’t a coin address.');
  const v = await tokenInfo(m);
  send(res, 200, v || { mint: m }, v && v.name ? 'public, s-maxage=600, stale-while-revalidate=86400' : 'public, s-maxage=30');
});
