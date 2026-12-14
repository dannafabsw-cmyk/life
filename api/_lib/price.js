/* Dollar prices, for Stake bars ("a change passes once backers hold $200 of the coin").
   A coin still on its curve is priced by the curve itself, on-chain, times SOL's dollar price. A graduated coin trades
   in its Meteora pool, so its price comes from DexScreener. Prices are cached for a few seconds. */
import { WSOL, priceSolFromSqrt } from './core.js';

const cache = new Map();
async function cached(key, ms, fn) {
  const c = cache.get(key);
  if (c && Date.now() - c.at < ms && c.v != null) return c.v;
  const v = await fn().catch(() => null);
  cache.set(key, { at: Date.now(), v });
  return v;
}
export async function getJson(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 6000);
  try { const r = await fetch(url, { signal: ctl.signal }); return r.ok ? await r.json() : null; }
  catch { return null; }
  finally { clearTimeout(t); }
}

/* DexScreener's price for a token: the deepest Solana pool's, optionally only pools against certain quote symbols. */
export function bestUsd(j, mint, quoteRe = null) {
  const ps = ((j && j.pairs) || []).filter(p => p.chainId === 'solana' && p.baseToken && p.baseToken.address === mint
    && (!quoteRe || quoteRe.test((p.quoteToken && p.quoteToken.symbol) || '')) && Number(p.priceUsd) > 0);
  ps.sort((a, b) => ((b.liquidity && b.liquidity.usd) || 0) - ((a.liquidity && a.liquidity.usd) || 0));
  return ps.length ? Number(ps[0].priceUsd) : null;
}

export function solUsd() {
  return cached('sol', 60_000, async () => {
    const p = bestUsd(await getJson(`https://api.dexscreener.com/latest/dex/tokens/${WSOL}`), WSOL, /^(USDC|USDT)$/);
    if (p) return p;
    const j = await getJson(`https://lite-api.jup.ag/price/v3?ids=${WSOL}`);
    const v = j && j[WSOL] && Number(j[WSOL].usdPrice);
    return v > 0 ? v : null;
  });
}

/* dollars per whole token: SOL's own price for SOL, otherwise Jupiter's price (DexScreener's if Jupiter has none).
   null if there's no price right now. */
export function tokenUsd(mint) {
  if (!mint || mint === WSOL) return solUsd();
  // a lookup that comes back empty is tried once more after a moment: a busy API isn't "no price"
  return cached('token:' + mint, 60_000, async () => (await tokenUsdOnce(mint)) ?? (await new Promise(r => setTimeout(r, 700)), await tokenUsdOnce(mint)));
}
async function tokenUsdOnce(mint) {
    const j = await getJson(`https://lite-api.jup.ag/price/v3?ids=${mint}`);
    if (j && j[mint] && Number(j[mint].usdPrice) > 0) return Number(j[mint].usdPrice);
    // Jupiter's token list prices some tokens its price service leaves out (thinly traded stocks): the same price the
    // launch page's list shows
    const s = await getJson(`https://lite-api.jup.ag/tokens/v2/search?query=${mint}`);
    const t = Array.isArray(s) && s.find(x => x && x.id === mint);
    if (t && Number(t.usdPrice) > 0) return Number(t.usdPrice);
    return bestUsd(await getJson(`https://api.dexscreener.com/latest/dex/tokens/${mint}`), mint);
}

/* client: a DBC client. quote: the coin's pairing token ({ mint, decimals }), SOL when absent. Returns dollars per
   whole coin, or null if no price can be found right now. */
export function coinUsd({ client, pool, mint, quote = null }) {
  return cached('coin:' + mint, 15_000, async () => {
    const r = pool ? await client.state.getPool(pool).catch(() => null) : null;
    const ps = r && (r.poolState || r);
    const migrated = !!(ps && ps.isMigrated && Number(ps.isMigrated));
    if (ps && ps.sqrtPrice && !migrated) {
      const q = quote && quote.mint && quote.mint !== WSOL ? quote : null;
      const usd = await tokenUsd(q ? q.mint : WSOL);
      // the curve's price is in the pairing token (SOL priced with 9 decimals, another token with its own)
      return usd ? priceSolFromSqrt(ps.sqrtPrice) * 10 ** (9 - (q ? q.decimals : 9)) * usd : null;
    }
    return bestUsd(await getJson(`https://api.dexscreener.com/latest/dex/tokens/${mint}`), mint);
  });
}

/* POST JSON to a public API; null on any failure */
export async function postJson(url, body) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 10000);
  try { const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal }); return r.ok ? await r.json() : null; }
  catch { return null; }
  finally { clearTimeout(t); }
}
