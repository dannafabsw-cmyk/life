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
    quoteUsd,                    // USD price of the quote asset (the SOL price for SOL-paired coins)
    price,                       // in the quote asset (SOL unless `quote` says otherwise)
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

// ---------- pulse ----------
// Coins that get traded: the `maxCoins` biggest by market cap that pass the rules, biggest first.
export function eligible(coins, rules) {
  const ok = coins.filter((c) => status(c, rules) === 'ok').sort((a, b) => b.marketCap - a.marketCap);
  return rules.maxCoins > 0 ? ok.slice(0, rules.maxCoins) : ok;
}

// Every coin's status, where 'ok' now also means "in the top maxCoins". The rest of the passing coins are 'not-top'.
export function statuses(coins, rules) {
  const top = new Set(eligible(coins, rules).map((c) => c.mint));
  return coins.map((c) => {
    const s = status(c, rules);
    return { ...c, status: s === 'ok' && !top.has(c.mint) ? 'not-top' : s };
  });
}

// A number picked at random between lo and hi (either order). `rand` is Math.random unless a test passes its own.
export function between(lo, hi, rand = Math.random) {
  const a = Math.min(lo, hi), b = Math.max(lo, hi);
  return a + (b - a) * rand();
}

// One beat's buys: a random share (pctMin..pctMax %) of the free SOL, split equally across `coins` coins.
// Returns { count, sol }: how many coins get bought and how much SOL each. No buy is under minSol or over
// maxSol. If the share is too small to give every coin a buy of minSol, fewer coins are bought this beat.
// count 0 means wait: there isn't enough for even one buy plus its costs.
export function splitBudget({ freeSol, pctMin, pctMax, coins, maxSol, minSol, costSol = 0, rand = Math.random }) {
  if (!(coins > 0) || !(freeSol > 0)) return { count: 0, sol: 0 };
  const budget = freeSol * between(pctMin, pctMax, rand) / 100;
  let count = Math.floor(coins), sol = Math.min(maxSol, budget / count);
  if (sol < minSol) { sol = minSol; count = Math.max(1, Math.min(count, Math.floor(budget / minSol + 1e-9))); }
  count = Math.min(count, Math.floor(freeSol / (sol + costSol) + 1e-9));   // never more than the wallet can cover
  if (count <= 0) return { count: 0, sol: 0 };
  return { count, sol: Math.floor(sol * 1e4) / 1e4 };
}

// One coin picked at random from the list, every coin equally likely. `rand` is Math.random unless a test passes its own.
export function pickCoin(list, rand = Math.random) {
  return list.length ? list[Math.min(list.length - 1, Math.floor(rand() * list.length))] : null;
}

// `n` different coins picked at random from the list (all of them, in random order, if n covers the list).
export function pickCoins(list, n, rand = Math.random) {
  const pool = [...list], out = [];
  while (pool.length && out.length < n) out.push(pool.splice(Math.min(pool.length - 1, Math.floor(rand() * pool.length)), 1)[0]);
  return out;
}

// How many tokens to sell back from a buy that received `received` tokens.
// Rounded down to the token's decimals so it never asks for more than was bought.
export function sellBackAmount(received, pct, decimals) {
  if (!(received > 0) || !(pct > 0)) return 0;
  const f = 10 ** decimals;
  return Math.floor(received * Math.min(pct, 100) / 100 * f) / f;
}
