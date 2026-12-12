import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildPlan, fromHeartbeat, status } from './plan.mjs';

const coin = (mint, symbol, marketCap, extra = {}) =>
  ({ mint, symbol, name: symbol, image: '', marketCap, quote: 'SOL', locked: true, main: false, phase: 'curve', ...extra });

const coins = [
  coin('BEAT', 'BEAT', 692448, { main: true }),
  coin('MM', 'MM', 24225),
  coin('SNOW', 'SNOWBALL', 13703),
  coin('DOG', 'BEATDOG', 15000, { quote: 'BEAT' }),
  coin('PEND', 'PACEMAKER', 50000, { locked: false }),
  coin('SCAT', 'SCAT', 6960),
  coin('BIG', 'BIG', 40000),
];
const base = { coins, minMcapUsd: 10000, minBuySol: 0.02, maxBuySol: 0.25 };

// floor, lock, quote and $BEAT rules; biggest first
let plan = buildPlan({ ...base, budgetSol: 0.3 });
assert.deepEqual(plan.map((p) => p.symbol), ['BIG', 'MM', 'SNOWBALL']);
assert.ok(plan.every((p) => p.sol === 0.1));

// $BEAT only when asked for
plan = buildPlan({ ...base, budgetSol: 0.4, includeMain: true });
assert.deepEqual(plan.map((p) => p.symbol), ['BEAT', 'BIG', 'MM', 'SNOWBALL']);

// exclude list ($LIFELINE itself goes here)
plan = buildPlan({ ...base, budgetSol: 0.2, exclude: ['BIG'] });
assert.deepEqual(plan.map((p) => p.symbol), ['MM', 'SNOWBALL']);

// per-coin cap
plan = buildPlan({ ...base, budgetSol: 10 });
assert.ok(plan.every((p) => p.sol === 0.25));

// small budget: biggest coins first, never below the minimum buy
plan = buildPlan({ ...base, budgetSol: 0.05 });
assert.deepEqual(plan.map((p) => p.symbol), ['BIG', 'MM']);
assert.ok(plan.every((p) => p.sol === 0.025));
plan = buildPlan({ ...base, budgetSol: 0.04 });
assert.deepEqual(plan.map((p) => p.symbol), ['BIG', 'MM']);

// nothing to do
assert.deepEqual(buildPlan({ ...base, budgetSol: 0.01 }), []);
assert.deepEqual(buildPlan({ ...base, budgetSol: 0 }), []);
assert.deepEqual(buildPlan({ ...base, coins: [], budgetSol: 1 }), []);

// never spends more than the budget
for (const b of [0.02, 0.07, 0.33, 0.999, 3]) {
  const total = buildPlan({ ...base, budgetSol: b }).reduce((s, p) => s + p.sol, 0);
  assert.ok(total <= b + 1e-9, `overspent at ${b}`);
}

// statuses shown on the site
const opts = { minMcapUsd: 10000 };
assert.equal(status(coins[0], opts), 'excluded');
assert.equal(status(coins[1], opts), 'ok');
assert.equal(status(coins[3], opts), 'not-sol');
assert.equal(status(coins[4], opts), 'not-locked');
assert.equal(status(coins[5], opts), 'below-floor');

// parsing real records captured from https://hrtbt.fun/api/coins on Dec 12, 2026
const sample = JSON.parse(fs.readFileSync(new URL('./test-heartbeat-sample.json', import.meta.url), 'utf8'));
const parsed = sample.map(fromHeartbeat);
const mm = parsed.find((c) => c.mint === 'AnXu9xA4ShbGrPAUoKx4ic91J7hTUxiRcB717chUpump');
assert.ok(mm.marketCap > 20000 && mm.marketCap < 30000, `MM market cap ${mm.marketCap}`);
assert.equal(mm.quote, 'SOL');
assert.equal(mm.locked, true);
const dog = parsed.find((c) => c.symbol === 'BEATDOG');
assert.equal(dog.quote, 'BEAT');
assert.ok(dog.marketCap > 4000 && dog.marketCap < 8000, `BEATDOG market cap ${dog.marketCap}`);
assert.equal(parsed.find((c) => c.mint === '3yEaiiDXzAsvSkEpoksMH6UPMhoMym1bwDTfqyd4pump').main, true);
assert.equal(fromHeartbeat({}).marketCap, 0);
assert.equal(fromHeartbeat(null).mint, '');
assert.equal(fromHeartbeat({ image: 'javascript:alert(1)' }).image, '');

console.log('all plan tests passed');

// ---------- pulse ----------
{
  const { eligible, sellBackAmount } = await import('./plan.mjs');
  const rules = { minMcapUsd: 10000, exclude: [], includeMain: false };
  const list = eligible(coins, rules);
  assert.deepEqual(list.map((c) => c.mint), ['BIG', 'MM', 'SNOW'], 'pulse list: same rules as buys, biggest first');
  assert.equal(sellBackAmount(1000, 60, 6), 600);
  assert.equal(sellBackAmount(123.4567891, 60, 6), 74.074073, 'rounded down to the decimals');
  assert.equal(sellBackAmount(0, 60, 6), 0);
  assert.equal(sellBackAmount(500, 0, 6), 0, '0% sells nothing');
  assert.equal(sellBackAmount(500, 150, 6), 500, 'never more than was bought');
  console.log('all pulse tests passed');
}

// ---------- admin settings ----------
{
  const { cleanSettings } = await import('./settings.mjs');
  let r = cleanSettings({ pulseSeconds: '30', coinPct: 2, sellBackMax: '80', pulseBuySol: 0.02, dryRun: 'false', paused: 'true', junk: 1, PRIVATE_KEY: 'x' });
  assert.deepEqual(r, { values: { paused: true, pulseSeconds: 30, coinPct: 2, sellBackMax: 80 }, errors: [] }, 'known settings only (old ones ignored), strings turned into numbers');
  assert.equal(cleanSettings({ pulseSeconds: 1 }).errors.length, 1, 'a beat faster than 5s is refused');
  assert.equal(cleanSettings({ coinPct: 12 }).errors.length, 1, 'over 10% of the wallet per coin is refused');
  assert.equal(cleanSettings({ coinPct: 0.2 }).errors.length, 1, 'under 0.5% per coin is refused');
  assert.equal(cleanSettings({ sellBackMax: 101 }).errors.length, 1);
  assert.equal(cleanSettings({ sellAfterMax: 2.5 }).errors.length, 1, 'whole beats only');
  assert.equal(cleanSettings({ maxBuySol: '' }).errors.length, 1, 'an empty number is refused, not read as 0');
  assert.equal(cleanSettings({ lifelineMint: 'AnXu9xA4ShbGrPAUoKx4ic91J7hTUxiRcB717chUpump' }).errors.length, 0);
  assert.equal(cleanSettings({ lifelineMint: 'not an address' }).errors.length, 1);
  assert.equal(cleanSettings({ lifelineMint: '' }).values.lifelineMint, '', 'the address can be cleared');
  assert.equal(cleanSettings({ xUrl: 'https://x.com/lifeline' }).errors.length, 0);
  assert.equal(cleanSettings({ xUrl: 'javascript:alert(1)' }).errors.length, 1, 'only x.com links');
  assert.throws(() => cleanSettings({ pulseSeconds: 'abc' }, { strict: true }), /Seconds between beats/);
  console.log('all settings tests passed');
}

// ---------- top coins and random sizing ----------
{
  const { eligible, statuses, between, splitBudget, pickCoins } = await import('./plan.mjs');
  const { checkRanges } = await import('./settings.mjs');
  const many = Array.from({ length: 14 }, (_, i) => coin('C' + i, 'C' + i, 1000 * (i + 1)));
  const r = { minMcapUsd: 0, exclude: [], includeMain: false, maxCoins: 10 };
  const top = eligible(many, r);
  assert.equal(top.length, 10, 'only the top 10');
  assert.equal(top[0].mint, 'C13', 'biggest first'); assert.equal(top[9].mint, 'C4');
  const st = statuses(many, r);
  assert.equal(st.filter((c) => c.status === 'ok').length, 10);
  assert.equal(st.find((c) => c.mint === 'C0').status, 'not-top', 'the 11th and smaller are left out');
  assert.equal(eligible(many, { ...r, minMcapUsd: 12000 }).length, 3, 'the floor still applies on top of the top 10');
  assert.equal(eligible(coins, { ...r, maxCoins: 10 }).some((c) => c.mint === 'DOG' || c.mint === 'BEAT' || c.mint === 'PEND'), false, 'BEAT-paired, unlocked and $BEAT are still left out');
  for (let i = 0; i < 200; i++) { const v = between(40, 80); assert.ok(v >= 40 && v <= 80); }
  assert.equal(between(80, 40, () => 0), 40, 'either order');
  const b = { pctMin: 30, pctMax: 40, maxSol: 0.5, minSol: 0.002, costSol: 0.003 };
  assert.deepEqual(splitBudget({ ...b, coins: 1, freeSol: 1, rand: () => 0 }), { count: 1, sol: 0.3 }, 'one coin: 30% of 1 SOL');
  assert.deepEqual(splitBudget({ ...b, coins: 10, freeSol: 10, rand: () => 0 }), { count: 10, sol: 0.3 }, 'ten coins: 30% of 10 SOL split ten ways');
  assert.deepEqual(splitBudget({ ...b, coins: 10, freeSol: 10, rand: () => 1 }), { count: 10, sol: 0.4 });
  assert.deepEqual(splitBudget({ ...b, coins: 10, freeSol: 5, rand: () => 0 }), { count: 10, sol: 0.15 }, '5 SOL: 0.15 per coin at 30%');
  assert.deepEqual(splitBudget({ ...b, coins: 10, freeSol: 1000, rand: () => 1 }), { count: 10, sol: 0.5 }, 'each buy capped at the largest single buy');
  assert.deepEqual(splitBudget({ ...b, coins: 10, freeSol: 0.04, rand: () => 0 }), { count: 8, sol: 0.002 }, 'a tiny wallet buys as many as it can cover at the smallest size');
  assert.deepEqual(splitBudget({ ...b, coins: 10, freeSol: 0.1, rand: () => 0 }), { count: 10, sol: 0.003 }, 'a small wallet still buys all ten');
  assert.deepEqual(splitBudget({ ...b, coins: 10, freeSol: 0.004 }), { count: 0, sol: 0 }, 'not enough for a buy and its costs: wait');
  assert.deepEqual(splitBudget({ ...b, coins: 0, freeSol: 5 }), { count: 0, sol: 0 });
  for (let i = 0; i < 300; i++) { const f = Math.random() * 20, n = 1 + Math.floor(Math.random() * 10), r = splitBudget({ ...b, coins: n, freeSol: f });
    assert.ok(r.count === 0 || (r.count <= n && r.sol >= 0.002 && r.sol <= 0.5 && r.count * (r.sol + 0.003) <= f + 1e-9), 'within limits ' + f + ' ' + JSON.stringify(r)); }
  const ten = Array.from({ length: 10 }, (_, i) => ({ mint: 'C' + i }));
  assert.equal(new Set(pickCoins(ten, 10).map((c) => c.mint)).size, 10, 'all ten, no repeats');
  assert.equal(new Set(pickCoins(ten, 4).map((c) => c.mint)).size, 4, 'four different coins');
  assert.equal(pickCoins(ten, 25).length, 10); assert.equal(pickCoins([], 3).length, 0);
  assert.deepEqual(checkRanges({ sellBackMin: 40, sellBackMax: 80, sellAfterMin: 1, sellAfterMax: 4 }), []);
  assert.equal(checkRanges({ sellBackMin: 90, sellBackMax: 80, sellAfterMin: 1, sellAfterMax: 4 }).length, 1);
  console.log('all top-coin and sizing tests passed');
}

// ---------- random coin ----------
{
  const { pickCoin } = await import('./plan.mjs');
  const list = Array.from({ length: 10 }, (_, i) => ({ mint: 'C' + i }));
  assert.equal(pickCoin([]), null);
  assert.equal(pickCoin(list, () => 0).mint, 'C0'); assert.equal(pickCoin(list, () => 0.999999).mint, 'C9'); assert.equal(pickCoin(list, () => 1).mint, 'C9');
  const seen = {}; for (let i = 0; i < 5000; i++) { const m = pickCoin(list).mint; seen[m] = (seen[m] || 0) + 1; }
  assert.equal(Object.keys(seen).length, 10, 'every coin gets picked');
  for (const n of Object.values(seen)) assert.ok(n > 350 && n < 650, 'roughly evenly: ' + n);
  console.log('all random-pick tests passed');
}
