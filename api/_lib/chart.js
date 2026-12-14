/* A coin's price history, for our own chart on its page (no DexScreener chart anywhere).
   The numbers: GeckoTerminal's free API, which gives price candles for any Solana pool it follows, Meteora's
   bonding curves included. Which pool: the coin's deepest Solana pool by DexScreener's API (its data only, never its
   chart), or, for a coin too new to be listed there, the Meteora curve reset launched it on.
   GeckoTerminal's free API allows only a few calls a minute, shared by everyone on the same server address, so every
   answer is kept here for 2 minutes (and by Vercel's edge, see api/chart.js), and when GeckoTerminal says no, the last
   answer we had is served instead, for up to an hour. */
import { getJson } from './price.js';

/* a JSON answer and its status (GeckoTerminal says 404 for a pool it doesn't follow yet, 429 when it's busy) */
async function getWithStatus(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 6000);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json' } });
    return { status: r.status, json: r.ok ? await r.json().catch(() => null) : null };
  } catch { return { status: 0, json: null }; }
  finally { clearTimeout(t); }
}

const GT = 'https://api.geckoterminal.com/api/v2';

/* the chart's buttons: how far apart its points are (1m, 5m, 1h, 24h, 7d), as GeckoTerminal candles. Minute candles
   come in 1, 5 or 15, hour candles in 1, 4 or 12, day candles in 1 only, so 7d is every 7th daily close.
   '6h' only answers pages still open from before the buttons changed. */
export const FRAMES = {
  '1m': { timeframe: 'minute', aggregate: 1, limit: 180 },
  '5m': { timeframe: 'minute', aggregate: 5, limit: 144 },
  '1h': { timeframe: 'hour', aggregate: 1, limit: 168 },
  '24h': { timeframe: 'day', aggregate: 1, limit: 120 },
  '7d': { timeframe: 'day', aggregate: 1, limit: 364, group: 7 },
  '6h': { timeframe: 'minute', aggregate: 5, limit: 72 },
};
/* every n-th point, counted back from the newest, so the line still ends on the latest price */
export function everyNth(points, n) {
  if (!n || n < 2 || !points) return points;
  return points.filter((_, i) => (points.length - 1 - i) % n === 0);
}

/* DexScreener's token answer → the address of the deepest Solana pool that trades this coin */
export function bestPool(j, mint) {
  const ps = ((j && j.pairs) || []).filter(p => p && p.chainId === 'solana' && typeof p.pairAddress === 'string'
    && ((p.baseToken && p.baseToken.address === mint) || (p.quoteToken && p.quoteToken.address === mint)));
  ps.sort((a, b) => ((b.liquidity && b.liquidity.usd) || 0) - ((a.liquidity && a.liquidity.usd) || 0));
  return ps.length ? ps[0].pairAddress : null;
}

/* the candles for one coin in one pool, priced in dollars per coin (token=<mint> picks the coin's side of the pool) */
export const ohlcvUrl = (pool, mint, f) =>
  `${GT}/networks/solana/pools/${pool}/ohlcv/${f.timeframe}?aggregate=${f.aggregate}&limit=${f.limit}&currency=usd&token=${mint}`;

/* GeckoTerminal's answer → [[unix seconds, closing price in $], …], oldest first, real prices only */
export function toPoints(j) {
  const list = j && j.data && j.data.attributes && j.data.attributes.ohlcv_list;
  if (!Array.isArray(list)) return null;
  return list
    .map(r => (Array.isArray(r) ? [Number(r[0]), Number(r[4])] : [NaN, NaN]))
    .filter(([t, v]) => Number.isFinite(t) && t > 0 && Number.isFinite(v) && v > 0)
    .sort((a, b) => a[0] - b[0]);
}

/* A young coin has only a few candles in a range (a 20-minute-old coin has two 15-minute candles in "24h"), so its line
   would be a straight stroke. Then the same stretch is asked for again in finer candles: the coarsest size that still
   gives about 24 points, or 1-minute candles. */
const SIZES = [{ timeframe: 'minute', aggregate: 1, s: 60 }, { timeframe: 'minute', aggregate: 5, s: 300 }, { timeframe: 'minute', aggregate: 15, s: 900 }, { timeframe: 'hour', aggregate: 1, s: 3600 }, { timeframe: 'day', aggregate: 1, s: 86400 }];
const stepOf = f => (f.timeframe === 'hour' ? 3600 : f.timeframe === 'day' ? 86400 : 60) * f.aggregate * (f.group || 1);
export function finerFrame(f, ageS) {
  const finer = SIZES.filter(x => x.s < stepOf(f));
  if (!finer.length) return null;
  const pick = finer.filter(x => ageS / x.s >= 24).pop() || finer[0];
  return { timeframe: pick.timeframe, aggregate: pick.aggregate, limit: Math.min(1000, Math.ceil(ageS / pick.s) + 2) };
}

const pools = new Map();                                    // mint → { at, v }
const series = new Map();                                   // mint:range → { at, v }
const POOL_MS = 10 * 60_000, MISS_MS = 60_000, KEEP_MS = 2 * 60_000, STALE_MS = 60 * 60_000, MAX = 2000;
const keep = (m, k, v) => { if (!m.has(k) && m.size >= MAX) m.delete(m.keys().next().value); m.set(k, v); };

async function poolOf(mint, launchedPool, get, now) {
  const c = pools.get(mint);
  if (c && now() - c.at < (c.v ? POOL_MS : MISS_MS)) return c.v;
  let v = null;
  try { v = bestPool(await get(`https://api.dexscreener.com/latest/dex/tokens/${mint}`), mint); } catch { /* try the curve */ }
  if (!v && launchedPool) {
    try { v = (typeof launchedPool === 'function' ? await launchedPool() : launchedPool) || null; } catch { v = null; }
  }
  keep(pools, mint, { at: now(), v });
  return v;
}

/* { points, pool, range, at } or { points: [], reason } — never throws. launchedPool: the curve's address, or a
   function that looks it up (only called when DexScreener doesn't list the coin). */
export async function chartOf(mint, range, { launchedPool = null, get = getJson, getCandles = getWithStatus, now = Date.now } = {}) {
  const f = FRAMES[range] || FRAMES['5m'];
  const key = `${mint}:${range}`;
  const c = series.get(key);
  if (c && now() - c.at < KEEP_MS) return c.v;
  const pool = await poolOf(mint, launchedPool, get, now);
  if (!pool) return { points: [], range, reason: 'No trades yet.' };
  let got = null;
  try { got = await getCandles(ohlcvUrl(pool, mint, f)); } catch { /* counts as busy */ }
  const { status = 0, json = null } = got || {};
  let points = everyNth(toPoints(json), f.group);
  if (points && points.length && points.length < 12) {
    const fine = finerFrame(f, now() / 1000 - points[0][0] + stepOf(f));
    if (fine) {
      let more = null;
      try { more = toPoints(((await getCandles(ohlcvUrl(pool, mint, fine))) || {}).json); } catch { /* keep the coarse ones */ }
      if (more && more.length > points.length) points = more;
    }
  }
  if (!points) {
    if (status === 404) return { points: [], range, pool, reason: 'No trades yet.' };        // a pool nobody follows yet
    if (c && now() - c.at < STALE_MS) return c.v;           // busy or down: the last answer, if it's recent enough
    return { points: [], range, pool, reason: 'The chart’s data source is busy. Try again in a minute.' };
  }
  const v = points.length ? { points, range, pool, at: now() } : { points: [], range, pool, reason: 'No trades yet.' };
  keep(series, key, { at: now(), v });
  return v;
}

/* ---------- all-time high ----------
   A coin's highest price ever, from GeckoTerminal's daily candles (each day's high, so an intraday peak counts), as a
   market cap in dollars (every reset coin has 1 billion). Kept 30 minutes; if GeckoTerminal is busy, the last answer
   is served for up to a day. null when there's no answer yet (the page then uses today's market cap). */
const aths = new Map();                                     // mint → { at, v }
const ATH_MS = 30 * 60_000, ATH_STALE = 24 * 3600_000;
export function highOf(j) {
  const list = j && j.data && j.data.attributes && j.data.attributes.ohlcv_list;
  if (!Array.isArray(list)) return null;
  const hs = list.map(r => (Array.isArray(r) ? Number(r[2]) : NaN)).filter(v => Number.isFinite(v) && v > 0);
  return hs.length ? Math.max(...hs) : 0;
}
export async function athOf(mint, { launchedPool = null, get = getJson, getCandles = getWithStatus, now = Date.now, supply = 1e9 } = {}) {
  const c = aths.get(mint);
  if (c && now() - c.at < ATH_MS) return c.v;
  const pool = await poolOf(mint, launchedPool, get, now);
  if (!pool) return c ? c.v : null;
  let got = null;
  try { got = await getCandles(ohlcvUrl(pool, mint, { timeframe: 'day', aggregate: 1, limit: 1000 })); } catch { /* busy */ }
  const hi = highOf(got && got.json);
  if (hi == null) return c && now() - c.at < ATH_STALE ? c.v : null;
  const v = hi > 0 ? hi * supply : null;
  keep(aths, mint, { at: now(), v });
  return v;
}
