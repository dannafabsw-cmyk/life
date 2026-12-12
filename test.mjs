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
  const { eligible, nextCoin, sellBackAmount } = await import('./plan.mjs');
  const rules = { minMcapUsd: 10000, exclude: [], includeMain: false };
  const list = eligible(coins, rules);
  assert.deepEqual(list.map((c) => c.mint), ['BIG', 'MM', 'SNOW'], 'pulse list: same rules as buys, biggest first');
  assert.equal(nextCoin(list, null).mint, 'BIG', 'rotation starts with the biggest');
  assert.equal(nextCoin(list, 'BIG').mint, 'MM');
  assert.equal(nextCoin(list, 'SNOW').mint, 'BIG', 'rotation wraps around');
  assert.equal(nextCoin(list, 'GONE').mint, 'BIG', 'a coin that dropped out restarts the rotation');
  assert.equal(nextCoin([], 'BIG'), null);
  assert.equal(sellBackAmount(1000, 60, 6), 600);
  assert.equal(sellBackAmount(123.4567891, 60, 6), 74.074073, 'rounded down to the decimals');
  assert.equal(sellBackAmount(0, 60, 6), 0);
  assert.equal(sellBackAmount(500, 0, 6), 0, '0% sells nothing');
  assert.equal(sellBackAmount(500, 150, 6), 500, 'never more than was bought');
  console.log('all pulse tests passed');
}
