/* The launchpad's numbers, for the Stats page (api/stats.js). Everything is read, nothing is estimated:
   - each coin's Meteora pool keeps running totals of the trading fees it has taken (Meteora's part and the rest), and
     how each fee is split is fixed in the coin's config: of the part that isn't Meteora's, 62% is reset's side
     (holders' 40% of the whole fee plus the 9.6% buyback & burn) and 38% the dev's (30.4% of the whole fee);
     the block0 tax lands in reset's side too, outside the holders' share (core.js ownerShare does the same sums)
   - what holders have been paid: the payout bot's report (reg/payouts.json), counting sends that went out
   - what the owner has claimed for buyback & burn: reg/claims.json
   - $RESET burned: its supply on Solana against the billion it started with
   - 24h volume: DexScreener's data (numbers only, never its chart)
   Daily fees come from a snapshot of the lifetime total taken once a day (and whenever the page is read), saved in
   reg/stats.json: a day's fees are its total minus the day before's. */

export const STATS = 'reg/stats.json';
const big = v => BigInt(v || 0), max0 = v => (v > 0n ? v : 0n);

/* pools → lifetime totals in lamports. rows: [{ trading, protocol, block0, migrated }] (trading: the pool's
   totalTradingQuoteFee, protocol: totalProtocolQuoteFee, block0: reset's side of the coin's block0 tax) */
export function tally(rows) {
  let trading = 0n, protocol = 0n, block0 = 0n, graduated = 0;
  for (const r of rows) {
    trading += big(r.trading); protocol += big(r.protocol); block0 += big(r.block0);
    if (r.migrated) graduated++;
  }
  const resetSide = trading * 62n / 100n;
  const holders = max0(resetSide - block0) * 50n / 62n;
  return {
    total: (trading + protocol).toString(),                  // every fee traders paid, the block0 tax included
    holders: holders.toString(),                             // the holders' 40%
    dev: (trading - resetSide).toString(),                   // the devs' 30.4%
    burn: (resetSide - holders).toString(),                  // the 9.6% buyback & burn, plus reset's side of the block0 tax
    meteora: protocol.toString(),                            // Meteora's 20%
    block0: block0.toString(),
    graduated,
  };
}

/* the day (UTC) a moment falls on: "2026-12-08" */
export const dayOf = ms => new Date(ms).toISOString().slice(0, 10);

/* save today's lifetime total. Returns the new record, or undefined when nothing needs saving (saved within the last
   half hour and unchanged). */
export function snapshot(rec, total, now = Date.now()) {
  const r = rec && rec.days ? rec : { days: {}, at: 0 };
  const d = dayOf(now);
  if (r.days[d] === total && now - (r.at || 0) < 30 * 60_000) return undefined;
  const days = { ...r.days, [d]: total };
  const keep = Object.keys(days).sort().slice(-400);         // a bit over a year
  return { days: Object.fromEntries(keep.map(k => [k, days[k]])), at: now };
}

/* the saved totals → fees per day, oldest first: [[day, lamports], …]. The first saved day is only the starting
   point, so it isn't a day of its own. A day nobody looked (no snapshot) folds into the next one that has one. */
export function daily(rec) {
  const days = Object.keys((rec && rec.days) || {}).sort();
  const out = [];
  for (let i = 1; i < days.length; i++) out.push([days[i], max0(big(rec.days[days[i]]) - big(rec.days[days[i - 1]])).toString()]);
  return out;
}

/* fees over the last n days: today's total minus the total n days back (or the first saved, if that's later) */
export function lastDays(rec, total, n, now = Date.now()) {
  const days = Object.keys((rec && rec.days) || {}).sort();
  if (!days.length) return null;
  const from = dayOf(now - n * 86400_000);
  const base = days.filter(d => d <= from).pop() || days[0];
  return max0(big(total) - big(rec.days[base])).toString();
}

/* DexScreener's answer for many coins → their 24h volume in dollars, all pools added up */
export function volume24(j, mints) {
  const want = new Set(mints);
  return ((j && j.pairs) || []).filter(p => p && p.chainId === 'solana' && p.baseToken && want.has(p.baseToken.address))
    .reduce((a, p) => a + (Number(p.volume && p.volume.h24) || 0), 0);
}
