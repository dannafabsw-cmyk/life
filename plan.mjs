// Pure logic: which coins get bought this cycle and for how much. No network, no keys.

// One coin from https://hrtbt.fun/api/coins, reduced to what Lifeline needs.
// Heartbeat prices each coin in its quote asset (SOL unless `quote` is set) and
// gives that asset's USD price as `solUsd`, so price x supply x solUsd is the
// market cap in USD for every coin.
export function fromHeartbeat(c) {
  const price = Number(c && c.price) || 0;
  const supply = Number(c && c.supply) || 0;
  const quoteUsd = Number(c && c.solUsd) || 0;
  return {
    mint: String((c && c.mint) || ''),
    symbol: String((c && c.symbol) || ''),
    name: String((c && c.name) || ''),
    image: typeof (c && c.image) === 'string' && /^https:\/\//.test(c.image) ? c.image : '',
    marketCap: price * supply * quoteUsd,
    quote: c && c.quote && c.quote.symbol ? String(c.quote.symbol) : 'SOL',
    locked: Boolean(c && c.lock === 'locked'),
    main: Boolean(c && c.main),
    phase: String((c && c.phase) || ''),
  };
}

// Why a coin is or isn't bought. 'ok' means it gets a share of the fees.
export function status(c, { minMcapUsd, exclude = [], includeMain = false }) {
  if (exclude.includes(c.mint)) return 'excluded';
  if (c.main && !includeMain) return 'excluded';
  if (!c.locked) return 'not-locked';
  if (c.quote !== 'SOL') return 'not-sol';
  if (!(c.marketCap >= minMcapUsd)) return 'below-floor';
  return 'ok';
}

// Every coin that passes gets an equal share, highest market cap first. If the
// budget can't give each one the minimum buy, the biggest coins are bought this
// cycle and the rest wait for the next. No coin gets more than maxBuySol.
export function buildPlan({ coins, budgetSol, minMcapUsd, minBuySol, maxBuySol, exclude = [], includeMain = false }) {
  const eligible = coins
    .filter((c) => status(c, { minMcapUsd, exclude, includeMain }) === 'ok')
    .sort((a, b) => b.marketCap - a.marketCap);
  if (!eligible.length || !(budgetSol > 0)) return [];
  let n = eligible.length;
  if (budgetSol / n < minBuySol) n = Math.floor(budgetSol / minBuySol + 1e-9);
  if (n <= 0) return [];
  const per = Math.floor(Math.min(maxBuySol, budgetSol / n) * 1e6 + 1e-6) / 1e6;
  if (per < minBuySol) return [];
  return eligible.slice(0, n).map((c) => ({ ...c, sol: per }));
}
