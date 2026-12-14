/* GET /api/chart?m=<mint>&r=1m|5m|1h|24h|7d   a coin's price over time, for the line chart on its page (api/_lib/chart.js).
   Kept at Vercel's edge for 2 minutes, so a busy coin page costs the chart's data source one call per range. */
import { route, send, query, HttpError } from './_lib/http.js';
import { isAddress } from './_lib/env.js';
import { readJson, INDEX } from './_lib/store.js';
import { chartOf, athOf, FRAMES } from './_lib/chart.js';

/* the Meteora curve reset launched a coin on, for a coin too new for DexScreener: from the coin list, read at most
   every 3 minutes, so made-up addresses can't run up calls to GitHub */
let index = { at: 0, pools: null, loading: null };
function readIndex() {
  if (!index.loading && Date.now() - index.at > 3 * 60_000) {
    index.loading = readJson(INDEX)
      .then(({ data }) => { index.pools = new Map(((data && data.coins) || []).map(c => [c.mint, c.pool])); }, () => { /* keep the last list */ })
      .finally(() => { index.at = Date.now(); index.loading = null; });
  }
  return index.loading || Promise.resolve();
}
async function launchedPool(mint) {
  await readIndex();
  return (index.pools && index.pools.get(mint)) || null;
}

export default route(async (req, res) => {
  if (req.method !== 'GET') throw new HttpError(405, 'Use GET.');
  const ath = query(req, 'ath');
  if (ath != null) {                                        // ?ath=<mints>: each coin's all-time-high market cap, in $
    const mints = [...new Set(String(ath).split(',').filter(isAddress))].slice(0, 60);
    const out = {};
    for (let i = 0; i < mints.length; i += 3) {              // a few at a time: GeckoTerminal's free API is slow to anger
      await Promise.all(mints.slice(i, i + 3).map(async x => { out[x] = await athOf(x, { launchedPool: () => launchedPool(x) }).catch(() => null); }));
    }
    const all = mints.every(x => out[x] != null);
    return send(res, 200, { ath: out }, all ? 'public, s-maxage=300, stale-while-revalidate=3600' : 'public, s-maxage=30');
  }
  const m = query(req, 'm'), r = query(req, 'r') || '5m';
  if (!isAddress(m)) throw new HttpError(400, 'That isn’t a coin address.');
  if (!FRAMES[r]) throw new HttpError(400, 'Pick 1m, 5m, 1h, 24h or 7d.');
  const v = await chartOf(m, r, { launchedPool: () => launchedPool(m) });
  send(res, 200, v, v.points.length ? 'public, s-maxage=120, stale-while-revalidate=600' : 'public, s-maxage=30');
});
