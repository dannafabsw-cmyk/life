/* The page scripts' pure parts: number formats, the flap board's text, coin info, prices, DexScreener stats, and that
   every element a script looks up exists on its page. Run: npm test */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { L, PublicKey, named, metadataAccount } from './helpers.mjs';
import * as core from '../api/_lib/core.js';

globalThis.window = globalThis.window || {};             // common.js reads window.RESET_TEST when it loads
const SOL = await import('../js/sol.js');
const { clean } = await import('../js/flap.js');
const C = await import('../js/common.js');
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('money and number formats', () => {
  assert.equal(C.fmtUsd(184000), '$184K');
  assert.equal(C.fmtUsd(31400), '$31.4K');
  assert.equal(C.fmtUsd(4900), '$4.90K');
  assert.equal(C.fmtUsd(2_350_000), '$2.35M');
  assert.equal(C.fmtUsd(NaN), '—');
  assert.equal(C.fmtCap(55.92 * 80), '$4.5K');             // the starting market cap, short
  assert.equal(C.fmtCap(4000), '$4K');
  assert.equal(C.fmtCap(25_300), '$25K');
  assert.equal(C.fmtCap(1_240_000), '$1.2M');
  assert.equal(C.fmtCap(640), '$640');
  assert.equal(C.fmtCap(undefined), '—');
  assert.equal(C.fmtSol(1.59), '1.59 SOL');
  assert.equal(C.fmtSol(0.8), '0.8 SOL');
  assert.equal(C.fmtSol(63.9, 1), '63.9 SOL');
  assert.equal(C.fmtSol(1540), '1,540 SOL');
  assert.equal(C.fmtPrice(0.0000314), '$0.0000314');
  assert.equal(C.fmtPrice(0), '—');
  assert.equal(C.short('So11111111111111111111111111111111111111112'), 'So11…1112');
  assert.ok(C.isAddr('So11111111111111111111111111111111111111112'));
  assert.ok(!C.isAddr('example-1'));
  assert.equal(C.bg('https://x/a"b.png'), 'background-image:url("https://x/a%22b.png")');
  assert.equal(C.bg(''), '');
});

test('the flap board keeps letters, numbers and spaces only', () => {
  assert.equal(clean('night-train $1'), 'NIGHTTRAIN 1');
  assert.equal(clean('Ünïcode'), 'NCODE');
});

test('the page and the server build the same rename instruction', () => {
  const authority = named('dev'), mint = named('mint');
  const acct = metadataAccount({ authority, mint, name: 'Late Again', symbol: 'LATE', uri: 'https://x/a.json', sellerFeeBps: 0 });
  const fromPage = SOL.decodeMetadata(L.w3, acct), fromServer = core.decodeMetadata(L, acct);
  assert.equal(fromPage.name, 'Late Again'); assert.equal(fromServer.symbol, 'LATE');
  const args = { metadata: named('md'), authority, name: 'On Time', symbol: 'ONTIME', uri: 'https://x/b.json' };
  const a = SOL.renameIx(L.w3, { ...args, current: fromPage }), b = core.renameIx(L, { ...args, current: fromServer });
  assert.deepEqual([...a.data], [...b.data]);
  assert.equal(SOL.byteLen('é'), 2);
});

test('price from the pool’s square-root price', () => {
  // a coin at 30 SOL market cap: 30 SOL / 1B coins = 3e-8 SOL each. On-chain, sqrtPrice = sqrt(price in raw units) * 2^64,
  // and raw units shift the price by 10^(9-6) (SOL has 9 decimals, the coin 6).
  const sqrt = BigInt(Math.round(Math.sqrt(3e-8 * 1e3) * 2 ** 64));
  const p = SOL.priceFromSqrt(sqrt);
  assert.ok(Math.abs(p * SOL.SUPPLY - 30) < 1e-6, String(p * SOL.SUPPLY));
});

test('DexScreener stats add up volume and take market cap from the deepest pool', async () => {
  const m1 = 'Mint1111111111111111111111111111111111111111', m2 = 'Mint2222222222222222222222222222222222222222';
  const fake = async url => {
    assert.ok(url.includes(m1) && url.includes(m2));
    return { json: async () => ({ pairs: [
      { chainId: 'solana', baseToken: { address: m1 }, volume: { h24: 1000 }, liquidity: { usd: 5000 }, marketCap: 90000, priceUsd: '0.00009' },
      { chainId: 'solana', baseToken: { address: m1 }, volume: { h24: 500 }, liquidity: { usd: 20000 }, marketCap: 95000, priceUsd: '0.000095' },
      { chainId: 'ethereum', baseToken: { address: m2 }, volume: { h24: 999999 }, liquidity: { usd: 1 } },
    ] }) };
  };
  const s = await SOL.dexStats([m1, m2], fake);
  assert.equal(s.get(m1).vol24Usd, 1500);
  assert.equal(s.get(m1).mcapUsd, 95000);
  assert.equal(s.has(m2), false);
});

test('every element a page script looks up is on its page', () => {
  const pages = { 'index.html': 'home.js', 'launch.html': 'launch.js', 'explore.html': 'explore.js', 'coin.html': 'coin.js', 'how.html': 'how.js' };
  const ids = js => [...js.matchAll(/\$\('#([A-Za-z][\w-]*)'\)/g)].map(m => m[1]);
  const common = ids(fs.readFileSync(path.join(ROOT, 'js/common.js'), 'utf8'));
  for (const [page, script] of Object.entries(pages)) {
    const html = fs.readFileSync(path.join(ROOT, page), 'utf8');
    assert.ok(html.includes(`src="js/${script}"`), `${page} loads js/${script}`);
    for (const id of new Set([...common, ...ids(fs.readFileSync(path.join(ROOT, 'js', script), 'utf8'))])) {
      assert.ok(new RegExp(`id="${id}"`).test(html), `${page} is missing #${id}`);
    }
  }
});

test('example coins exist only in the design preview', () => {
  const cfg = fs.readFileSync(path.join(ROOT, 'js/config.js'), 'utf8');
  assert.match(cfg, /preview:\s*false/);
  assert.doesNotMatch(cfg, /exampleSolUsd\s*:/);           // the example SOL price is for preview builds only
});

test('errors shown on the site: plain words, never a fault in the page’s own code', () => {
  const quiet = console.error; console.error = () => {};
  try {
    const code = 'Something went wrong on this page. Reload it and try again.';
    assert.equal(C.friendly(new TypeError("Cannot set properties of null (setting 'textContent')")), code);
    assert.equal(C.friendly(new ReferenceError('x is not defined')), code);
    assert.equal(C.friendly(new Error("Cannot read properties of undefined (reading 'value')")), code);
    assert.equal(C.friendly(new TypeError('Failed to fetch')), 'Couldn’t reach the server. Check your connection and try again.');
    assert.equal(C.friendly(Object.assign(new Error('User rejected the request.'), { code: 4001 })), 'You cancelled it in your wallet. Nothing was sent.');
    assert.equal(C.friendly(new Error('That coin wasn’t launched on reset.')), 'That coin wasn’t launched on reset.');   // our own messages show as they are
  } finally { console.error = quiet; }
});
