/* The holder payout bot: its math, its snapshot parsing and its sending journal. Run: npm test */
import test from 'node:test';
import assert from 'node:assert/strict';
import { PAYOUT, PAYOUT_TOKEN, minTokensFor, lamportsFor, allocate, payable, makeBatches, txCost, balanced } from '../bot/math.js';
import { parseSlices, parseDas, walletsOnly, complete, readHolders, INCINERATOR } from '../bot/holders.js';
import { b58encode } from '../api/_lib/env.js';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fakeChain, RENT_TOKEN } from './botchain.mjs';
import { makeBot, TIMING } from '../bot/run.js';
import { openStore } from '../bot/state.js';
import { ownerShare } from '../api/_lib/core.js';
import { mergeHolderClaims, notRecorded } from '../bot/ledger.js';

const M = obj => new Map(Object.entries(obj).map(([k, v]) => [k, BigInt(v)]));
const plain = m => Object.fromEntries([...m].map(([k, v]) => [k, Number(v)]));

test('$20 worth, in raw units', () => {
  assert.equal(minTokensFor(20, 0.0001), 200_000_000_000n);        // 200,000 coins at $0.0001
  assert.equal(minTokensFor(20, 0), null);                         // no price: no round
});

test('the round shares pro rata among wallets over the minimum; the rest waits in the pot', () => {
  const r = allocate({ owed: new Map(), newMoney: 1_000_000n, weights: M({ a: 100, b: 300, small: 5 }), minTokens: 10n });
  assert.deepEqual(plain(r.owed), { a: 250_000, b: 750_000 });
  assert.equal(r.pot, 0n);
  assert.equal(r.holders, 2);
  const odd = allocate({ owed: new Map(), newMoney: 10n, weights: M({ a: 1, b: 1, c: 1 }), minTokens: 1n });
  assert.deepEqual(plain(odd.owed), { a: 3, b: 3, c: 3 });
  assert.equal(odd.pot, 1n);                                        // rounding stays for next time
});

test('selling forfeits what you were owed, back to the holders who stayed', () => {
  const r = allocate({ owed: M({ gone: 60_000, a: 5_000 }), newMoney: 40_000n, weights: M({ a: 1, b: 1 }), minTokens: 1n });
  assert.equal(r.forfeited, 60_000n);
  assert.deepEqual(plain(r.owed), { a: 5_000 + 50_000, b: 50_000 });
  const none = allocate({ owed: M({ gone: 7 }), pot: 3n, newMoney: 90n, weights: M({ tiny: 1 }), minTokens: 5n });
  assert.equal(none.holders, 0);
  assert.equal(none.pot, 100n);                                     // nobody qualifies: everything waits
  assert.equal(none.owed.size, 0);
});

test('$3 of SOL, in lamports', () => {
  assert.equal(lamportsFor(3, 150), 20_000_000n);                  // 0.02 SOL at $150
  assert.equal(lamportsFor(3, 0), null);                           // no price: no round
});

test('who gets paid now: owed $3 or more; a wallet without a wSOL account also has to cover its deposit', () => {
  const owed = M({ a: 30_000_000, small: 2_900_000, fresh: 3_100_000, freshBig: 9_000_000 });
  const list = payable(owed, { min: 3_000_000n, hasAccount: new Set(['a', 'small']), deposit: 2_039_280n });
  assert.deepEqual(list.map(([w, , opens]) => [w, opens]), [['a', false], ['freshBig', true]]);   // fresh would get almost nothing after its deposit
});

test('up to 18 wallets per transaction, 9 if every one needs a wSOL account; fees split exactly', () => {
  const plainList = Array.from({ length: 40 }, (_, i) => [`w${i}`, 30_000_000n, false]);
  const b = makeBatches(plainList, { deposit: 2_039_280n });
  assert.deepEqual(b.map(x => x.items.length), [18, 18, 4]);
  const { fee } = txCost(18, 0);
  assert.equal(b[0].items[0].net, 30_000_000n - (fee + 17n) / 18n);
  const opening = makeBatches(Array.from({ length: 20 }, (_, i) => [`n${i}`, 30_000_000n, true]), { deposit: 2_039_280n });
  assert.deepEqual(opening.map(x => x.items.length), [9, 9, 2]);
  assert.equal(opening[0].items[0].net, 30_000_000n - (txCost(9, 9).fee + 8n) / 9n - 2_039_280n);
  const mixed = makeBatches([['o1', 9n ** 9n, true], ...Array.from({ length: 17 }, (_, i) => [`p${i}`, 30_000_000n, false])], { deposit: 1n });
  assert.deepEqual(mixed.map(x => x.items.length), [17, 1]);       // 2 + 16 slots, then the last one
  for (const x of [...b, ...opening, ...mixed]) {
    assert.equal(x.gross, x.items.reduce((a, i) => a + i.net + i.deposit, 0n) + x.fee);   // every lamport of every wallet's share is accounted for
    assert.equal(x.wrap, x.items.reduce((a, i) => a + i.net, 0n));
    assert.ok(x.fee >= txCost(x.items.length, x.items.filter(i => i.open).length).fee);   // the fee is always covered
  }
});

test('every lamport stays accounted for through a whole round', () => {
  const c = { claimed: 1_000_000n, paid: 0n, fees: 0n, pot: 0n, owed: new Map(), inflight: [] };
  const r = allocate({ owed: c.owed, pot: c.pot, newMoney: 1_000_000n, weights: M({ a: 1, b: 2, c: 7 }), minTokens: 1n });
  Object.assign(c, { owed: r.owed, pot: r.pot });
  assert.ok(balanced(c));
  const batches = makeBatches(payable(c.owed, { min: 1n, hasAccount: new Set(['a', 'b']), deposit: 50_000n }), { deposit: 50_000n });
  for (const bt of batches) { for (const it of bt.items) c.owed.set(it.w, c.owed.get(it.w) - it.gross); c.inflight.push(bt); }
  for (const [w, v] of c.owed) if (v === 0n) c.owed.delete(w);
  assert.ok(balanced(c));
  for (const bt of c.inflight.splice(0)) { c.paid += bt.gross - bt.fee; c.fees += bt.fee; }   // landed
  assert.ok(balanced(c));
  assert.equal(c.paid + c.fees + c.pot, 1_000_000n);
});

/* ---------- the holder snapshot ---------- */
const key = () => crypto.randomBytes(32);
const slice = (owner, amount) => { const b = Buffer.alloc(40); owner.copy(b, 0); b.writeBigUInt64LE(BigInt(amount), 32); return { pubkey: 'x', account: { data: [b.toString('base64'), 'base64'] } }; };

test('token accounts add up per wallet, and empty ones are skipped', () => {
  const a = key(), b = key();
  const m = parseSlices([slice(a, 5), slice(a, 7), slice(b, 0), slice(b, 9)]);
  assert.deepEqual([...m].map(([w, v]) => [w, Number(v)]).sort(), [[b58encode(a), 12], [b58encode(b), 9]].sort());
  const das = parseDas([{ token_accounts: [{ owner: 'A', amount: 3 }, { owner: 'A', amount: 4 }, { owner: 'B', amount: 0 }] }]);
  assert.deepEqual([...das], [['A', 7n]]);
});

test('only people get paid: no program accounts, no dev, no incinerator', () => {
  const m = new Map([['dev', 5n], ['pool', 900n], ['alice', 7n], [INCINERATOR, 50n]]);
  const out = walletsOnly(m, { isWallet: w => w !== 'pool', exclude: new Set(['dev']) });
  assert.deepEqual([...out.keys()], ['alice']);
});

test('holders are read page by page with Helius’s cheaper lookup, and the old one still works', async () => {
  const ch = fakeChain();
  const names = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`h${i}`, 1000 + i]));
  ch.setHolders('MINTP', names);
  ch.opts.pageSize = 10;
  const all = await readHolders({ rpc: ch.rpc, mint: 'MINTP' });
  assert.equal(all.size, 25);
  assert.equal(ch.calls.v2, 3);                                    // three pages, a credit each
  const old = await readHolders({ rpc: (m, p) => (m === 'getProgramAccountsV2' ? Promise.reject(new Error('Method not found')) : ch.rpc(m, p)), mint: 'MINTP' });
  assert.deepEqual([...old].sort(), [...all].sort());
});

test('a reading that doesn’t add up to the supply is thrown away', () => {
  const m = new Map([['vault', 999_000n], ['a', 600n], ['b', 400n]]);
  assert.ok(complete(m, 1_000_000n));
  assert.ok(!complete(new Map([['a', 600n]]), 1_000_000n));        // a cut-off answer would make everyone look sold
});

/* ---------- the whole bot, against a fake Solana and a fake GitHub ---------- */
test('a holders’ claim is written to the shared record once, however many times it’s sent', () => {
  const owner = { coins: { M: { partnerClaimed: '3000', yours: '0' } }, log: [{ t: 1, mint: 'M', lamports: '3000', sig: 'own' }] };
  const one = mergeHolderClaims(owner, [{ mint: 'M', symbol: 'AAA', sig: 's1', amount: '500' }], 5);
  assert.deepEqual(one.coins.M, { partnerClaimed: '3500', yours: '0', holders: '500', holderSigs: ['s1'] });
  assert.deepEqual(one.log, owner.log);                                       // the owner's claim log is left alone
  assert.equal(mergeHolderClaims(one, [{ mint: 'M', symbol: 'AAA', sig: 's1', amount: '500' }], 6), undefined);   // already there: nothing to write
  const two = mergeHolderClaims(one, [{ mint: 'M', symbol: 'AAA', sig: 's1', amount: '500' }, { mint: 'M', symbol: 'AAA', sig: 's2', amount: '200' }, { mint: 'N', symbol: 'BBB', sig: 's3', amount: '7' }], 7);
  assert.equal(two.coins.M.holders, '700');
  assert.equal(two.coins.M.partnerClaimed, '3700');
  assert.equal(two.coins.N.holders, '7');
  assert.equal(two.holderLog.length, 3);
  assert.deepEqual(notRecorded([{ sig: 's2', amount: '200' }, { sig: 's9', amount: '1' }], two.coins.M), [{ sig: 's9', amount: '1' }]);
});

test('the bot: test mode moves nothing, then real rounds pay each wallet once, through lost answers, drops and a restart', async () => {
  const ch = fakeChain();
  const W = n => ch.wallet(n).addr;
  const MINT = 'MINTA', POOL = 'POOLA';
  ch.pools.set(POOL, { partner: 62_000_000, trading: 100_000_000 });          // reset's side: 50M for holders, 12M yours
  const base = { vault: 900e12, dev: 10e12, alice: 50e12, bob: 30e12, carol: 9e12, dave: 1e11, frank: 20e12 };
  ch.setHolders(MINT, base);
  ch.offCurve.add(ch.wallet('vault').hex);
  for (const [w, l] of [['alice', 1e9], ['bob', 1e9], ['dave', 1e9], ['frank', 1e9], ['eve', 1e9]]) ch.lamports.set(W(w), l);   // carol's wallet is empty
  ch.lamports.set('payer', 10_000_000); ch.lamports.set('reset', 100_000_000);
  const ledger = { coins: {} }, published = [];
  let lostLedgerAnswer = false;
  let mode = 'test', clock = 1_700_000_400_000 - (1_700_000_400_000 % TIMING.tickMs);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reset-bot-'));
  const make = async () => makeBot({
    S: ch.S, rpc: ch.rpc, reset: ch.keyOf('reset'), payer: ch.keyOf('payer'), store: await openStore(dir),
    coinUsd: async () => 0.0001, solUsd: async () => 1000, block0Of: async () => 0n, settings: async () => ({ payouts: mode }),
    readIndex: async () => [{ mint: MINT, pool: POOL, symbol: 'AAA', dev: W('dev') }],
    ledger: {
      coin: async m => ledger.coins[m] || {},
      record: async entries => {
        const next = mergeHolderClaims(ledger, entries); if (next) Object.assign(ledger, next);
        if (next && lostLedgerAnswer) { lostLedgerAnswer = false; throw new Error('GitHub saved it, but the answer was lost'); }
      },
    },
    publish: async s => published.push(s), now: () => clock, sleep: async () => {}, log: () => {},
  });
  let bot = await make();
  const hour = async (during = () => {}) => { for (let i = 0; i < 7; i++) { if (i) clock += TIMING.tickMs; during(i); await bot.tick(); } };
  const coin = () => bot.summary().coins[MINT];

  // hour 1, test mode: a preview, and nothing moves
  await hour();
  const pv = coin().preview;
  assert.equal(pv.inPool, '50000000');
  assert.equal(pv.holders, 4);                                     // alice, bob, carol, frank; not the dev, the vault, or dave ($10)
  assert.equal(pv.minPay, '3000000');                              // $3 at $1,000 a SOL
  assert.equal(pv.opens, pv.wallets);                              // nobody has a wSOL account yet
  assert.equal(ch.txs.size, 0);
  assert.equal(ch.lamports.get('payer'), 10_000_000);
  assert.equal(ch.pools.get(POOL).partner, 62_000_000);

  // hour 2, on: eve buys at minute 20, frank sells at minute 30. Only who holds at payout time counts.
  mode = 'on';
  await hour(i => {
    if (i === 2) ch.setHolders(MINT, { ...base, eve: 40e12 });
    if (i === 3) { const { frank, ...rest } = base; ch.setHolders(MINT, { ...rest, eve: 40e12 }); }
  });
  let c = coin();
  assert.equal(c.claimed, '50000000');
  assert.equal(ch.pools.get(POOL).partner, 12_000_000);           // only the holders' part left the pool
  assert.equal(ledger.coins[MINT].holders, '50000000');
  const share = ownerShare({ partnerNow: 12_000_000n, totalTrading: 100_000_000n, partnerClaimed: 50_000_000n, holdersPaid: 50_000_000n });
  assert.equal(share.yours, 12_000_000n);                          // your 9.6% is untouched
  const got = n => (ch.transfersTo.get(W(n)) || []);
  const weights = 50 + 30 + 9 + 40, each = Math.ceil(Number(txCost(3, 3).fee) / 3);   // one transaction, opening three wSOL accounts
  const expect = n => Math.floor(50_000_000 * n / weights) - each - RENT_TOKEN;
  assert.deepEqual([got('alice'), got('bob'), got('eve')], [[expect(50)], [expect(30)], [expect(40)]]);
  assert.deepEqual(['alice', 'bob', 'eve'].map(n => ch.opened.get(W(n))), [1, 1, 1]);
  assert.equal(got('carol').length, 0);                            // owed about $3.49: not enough yet to also open her wSOL account, so it waits
  assert.ok(BigInt(coin().owed) > 0n);
  for (const n of ['dev', 'vault', 'dave', 'frank']) assert.equal(got(n).length, 0, n);   // frank sold before the payout

  // hour 3: new fees; the payout lands but its answer is lost. It's still settled once, from its status.
  ch.pools.get(POOL).partner += 62_000_000; ch.pools.get(POOL).trading += 100_000_000;   // 50M more for holders
  ch.opts.loseNextPayout = true;
  lostLedgerAnswer = true;                                        // and the record of this hour's claim is saved, but the bot doesn't hear back
  await hour();
  c = coin();
  assert.equal(c.sending, 0);
  assert.deepEqual(['alice', 'bob', 'eve', 'carol'].map(n => got(n).length), [2, 2, 2, 1]);   // carol's two hours added up

  // hour 4: more fees, and the payout never reaches the network. It's put back only once it can no longer land.
  ch.pools.get(POOL).partner += 62_000_000; ch.pools.get(POOL).trading += 100_000_000;
  ch.opts.dropNextPayout = true;
  await hour();
  const afterDrop = ['alice', 'bob', 'eve', 'carol'].map(n => got(n).length);
  assert.deepEqual(afterDrop, [2, 2, 2, 1]);                       // nobody paid this hour, nobody paid twice
  assert.ok(BigInt(coin().owed) > 0n);

  // restart from the records on disk, then hour 5 pays what was owed
  bot = await make();
  await hour();
  assert.deepEqual(['alice', 'bob', 'eve', 'carol'].map(n => got(n).length), [3, 3, 3, 2]);

  // every lamport accounted for, and the payout wallet holds exactly what the records say
  const fin = (await openStore(dir)).get(MINT);
  assert.ok(balanced(fin));
  const sent = [...ch.transfersTo.values()].flat().reduce((a, v) => a + v, 0);
  const opens = [...ch.opened].filter(([w]) => w !== 'payer').reduce((a, [, v]) => a + v, 0);
  assert.equal(ch.opened.get('payer'), 1);                         // the payout wallet's own wSOL account, opened once
  assert.equal(opens, 4);                                          // alice, bob, carol, eve: one wSOL account each, ever
  assert.equal(BigInt(sent) + BigInt(opens * RENT_TOKEN), fin.paid);   // what holders got: wSOL plus their accounts' deposits
  assert.equal(BigInt(ch.lamports.get('payer')), 10_000_000n - BigInt(RENT_TOKEN) + fin.claimed - fin.paid);   // less its own wSOL account, opened once
  const own = [...ch.tokens.values()].find(t => t.owner === 'payer');
  assert.equal(own.amount, 0);                                     // every transaction wrapped exactly what it sent
  assert.equal(ledger.coins[MINT].holders, fin.claimed.toString());   // every claim in the shared record exactly once
  assert.equal(lostLedgerAnswer, false);
  assert.ok(published.length >= 5);

  // payouts off for three hours, then on again: the next payout is an hour from then, not a burst of missed ones
  mode = 'off';
  for (let i = 0; i < 18; i++) { clock += TIMING.tickMs; await bot.tick(); }
  mode = 'on';
  clock += TIMING.tickMs; await bot.tick();
  const resumed = (await openStore(dir)).get(MINT);
  assert.equal(resumed.nextAt, clock + TIMING.roundMs);
  assert.deepEqual(['alice', 'bob', 'eve', 'carol'].map(n => got(n).length), [3, 3, 3, 2]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('$RESET itself pays no holders: all its fees are the owner’s', async () => {
  const ch = fakeChain();
  const MINT = 'HOUSE', POOL = 'POOLH';
  ch.pools.set(POOL, { partner: 62_000_000, trading: 100_000_000 });
  ch.setHolders(MINT, { alice: 50e12 });
  ch.lamports.set('payer', 10_000_000); ch.lamports.set('reset', 100_000_000);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reset-bot-'));
  let clock = 1_700_000_400_000 - (1_700_000_400_000 % TIMING.tickMs);
  const bot = makeBot({
    S: ch.S, rpc: ch.rpc, reset: ch.keyOf('reset'), payer: ch.keyOf('payer'), store: await openStore(dir),
    coinUsd: async () => 0.0001, solUsd: async () => 1000, block0Of: async () => 0n, settings: async () => ({ payouts: 'on', houseMint: MINT }),
    readIndex: async () => [{ mint: MINT, pool: POOL, symbol: 'RESET', dev: 'dev' }],
    ledger: { coin: async () => ({}), record: async () => {} },
    publish: async () => {}, now: () => clock, sleep: async () => {}, log: () => {},
  });
  for (let i = 0; i < 7; i++) { if (i) clock += TIMING.tickMs; await bot.tick(); }
  assert.equal(bot.summary().coins[MINT], undefined);
  assert.equal(ch.pools.get(POOL).partner, 62_000_000);          // nothing claimed for holders
  assert.equal(ch.txs.size, 0);
});

test('a coin paired with another token: holders are paid in that token, and keep back its costs in it', async () => {
  const ch = fakeChain();
  const W = n => ch.wallet(n).addr;
  const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
  const Q = { mint: 'StockMint1111111111111111111111111111111111', symbol: 'TSLAx', decimals: 8, program: TOKEN };
  ch.decimals.set(Q.mint, 8);
  const MINT = 'MINTQ', POOL = 'POOLQ';
  // fees in TSLAx (8 decimals): reset's side holds 6.2 TSLAx of 10 traded, so 5 TSLAx is the holders'
  ch.pools.set(POOL, { partner: 620_000_000, trading: 1_000_000_000, quote: Q });
  ch.setHolders(MINT, { vault: 900e12, dev: 10e12, alice: 60e12, bob: 40e12, dave: 1e11 });
  ch.offCurve.add(ch.wallet('vault').hex);
  ch.lamports.set('payer', 100_000_000); ch.lamports.set('reset', 100_000_000);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reset-bot-'));
  let clock = 1_700_000_400_000 - (1_700_000_400_000 % TIMING.tickMs);
  const ledger = { coins: {} };
  const bot = makeBot({
    S: ch.S, rpc: ch.rpc, reset: ch.keyOf('reset'), payer: ch.keyOf('payer'), store: await openStore(dir),
    coinUsd: async ({ quote }) => (quote && quote.mint === Q.mint ? 0.0001 : null),   // priced through its pairing token
    solUsd: async () => 100, tokenUsd: async m => (m === Q.mint ? 400 : 100),        // TSLAx at $400, SOL at $100
    block0Of: async () => 0n, settings: async () => ({ payouts: 'on' }),
    readIndex: async () => [{ mint: MINT, pool: POOL, symbol: 'QQQ', dev: W('dev'), quote: Q }],
    ledger: { coin: async m => ledger.coins[m] || {}, record: async e => { const n = mergeHolderClaims(ledger, e); if (n) Object.assign(ledger, n); } },
    publish: async () => {}, now: () => clock, sleep: async () => {}, log: () => {},
  });
  for (let i = 0; i < 7; i++) { if (i) clock += TIMING.tickMs; await bot.tick(); }

  const c = bot.summary().coins[MINT];
  assert.equal(c.quote.symbol, 'TSLAx');                            // the site shows amounts in TSLAx
  assert.equal(c.claimed, '500000000');                             // 5 TSLAx claimed for holders
  assert.equal(ch.pools.get(POOL).partner, 120_000_000);            // the 9.6% buyback share stayed in the pool
  // costs kept back in TSLAx at $400 against SOL at $100: a 2,039,280-lamport account deposit is 51 thousand units
  const depUnits = Math.ceil(2_039_280 / 1e9 * 100 / 400 * 1e8);
  const fee = Math.ceil(Math.ceil(Number(txCost(2, 2, PAYOUT_TOKEN).fee) / 1e9 * 100 / 400 * 1e8) / 2);
  const share = n => Math.floor(500_000_000 * n / 100);
  assert.deepEqual([ch.tokenPaid.get(W('alice')), ch.tokenPaid.get(W('bob'))], [[share(60) - fee - depUnits], [share(40) - fee - depUnits]]);
  for (const n of ['dev', 'vault', 'dave']) assert.equal(ch.tokenPaid.get(W(n)), undefined, n);
  assert.equal(ch.transfersTo.size, 0);                             // no wrapped SOL anywhere
  // the payout wallet paid the costs in SOL, and holds what was kept back for them in TSLAx
  const payerTok = ch.tokens.get(ch.ataAddr('payer', Q.mint, TOKEN)).amount;
  assert.equal(payerTok, 500_000_000 - (share(60) - fee - depUnits) - (share(40) - fee - depUnits));
  assert.ok(ch.lamports.get('payer') <= 100_000_000 - 2 * 2_039_280); // it opened alice's and bob's TSLAx accounts with its own SOL
  assert.equal(c.owed, '0');
});

test('after a reset from the admin panel the bot forgets the cleared coins and keeps the rest', async () => {
  const ch = fakeChain();
  for (const [m, p] of [['MINTOLD', 'POOLO'], ['MINTNEW', 'POOLN']]) { ch.pools.set(p, { partner: 0, trading: 0 }); ch.setHolders(m, { alice: 50e12 }); }
  ch.lamports.set('payer', 10_000_000); ch.lamports.set('reset', 100_000_000);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reset-bot-'));
  let clock = 1_700_000_400_000 - (1_700_000_400_000 % TIMING.tickMs);
  let index = [{ mint: 'MINTOLD', pool: 'POOLO', symbol: 'OLD', dev: 'dev' }, { mint: 'MINTNEW', pool: 'POOLN', symbol: 'NEW', dev: 'dev' }];
  let set = { payouts: 'test' };
  const store = await openStore(dir);
  const bot = makeBot({
    S: ch.S, rpc: ch.rpc, reset: ch.keyOf('reset'), payer: ch.keyOf('payer'), store,
    coinUsd: async () => 0.0001, solUsd: async () => 1000, block0Of: async () => 0n, settings: async () => set,
    readIndex: async () => index, ledger: { coin: async () => ({}), record: async () => {} },
    publish: async () => {}, now: () => clock, sleep: async () => {}, log: () => {},
  });
  await bot.tick();
  assert.deepEqual(store.all().map(c => c.mint).sort(), ['MINTNEW', 'MINTOLD']);
  index = index.slice(1);                                          // the old coin was cleared; MINTNEW stands for one launched since
  set = { payouts: 'off' };
  clock += TIMING.tickMs;
  await bot.tick();
  assert.equal(store.all().length, 2, 'without a reset, a coin missing from the list is kept');
  set = { payouts: 'off', resetAt: Date.now() + 1000 };
  clock += TIMING.tickMs;
  await bot.tick();
  assert.deepEqual(store.all().map(c => c.mint), ['MINTNEW']);
  assert.equal(store.get('MINTOLD'), undefined);
  assert.ok(fs.existsSync(path.join(dir, 'coins', 'MINTOLD.json.dropped')), 'its last record is kept aside');
  assert.equal((await openStore(dir)).get('MINTOLD'), undefined, 'and it stays forgotten after a restart');
});

test('a rejected proposal’s deposit goes into that coin’s holders’ pot, once', async () => {
  const ch = fakeChain();
  ch.pools.set('POOLB', { partner: 0, trading: 0 }); ch.setHolders('MINTB', { alice: 50e12 });
  ch.lamports.set('payer', 10_000_000); ch.lamports.set('reset', 100_000_000);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reset-bot-'));
  let clock = 1_700_000_400_000 - (1_700_000_400_000 % TIMING.tickMs);
  const store = await openStore(dir);
  let bonus = { p1: { mint: 'MINTB', lamports: '3500000000' }, p2: { mint: 'GONE', lamports: '1' } };
  const bot = makeBot({
    S: ch.S, rpc: ch.rpc, reset: ch.keyOf('reset'), payer: ch.keyOf('payer'), store,
    coinUsd: async () => 0.0001, solUsd: async () => 1000, block0Of: async () => 0n, settings: async () => ({ payouts: 'test' }),
    readIndex: async () => [{ mint: 'MINTB', pool: 'POOLB', symbol: 'B', dev: 'dev' }], readBonus: async () => bonus,
    ledger: { coin: async () => ({}), record: async () => {} }, publish: async () => {}, now: () => clock, sleep: async () => {}, log: () => {},
  });
  await bot.tick();
  const c = store.get('MINTB');
  assert.equal(c.pot, 3_500_000_000n);                       // waiting to be shared at the next payout
  assert.deepEqual(c.bonusDone, ['p1']);
  assert.equal(store.get('GONE'), undefined);                 // not a coin it pays: left alone
  clock += TIMING.tickMs;
  await bot.tick();
  assert.equal(store.get('MINTB').pot, 3_500_000_000n, 'never added twice');
  assert.equal((await openStore(dir)).get('MINTB').bonusDone[0], 'p1', 'and remembered after a restart');
});

test('a payout counts only what was held for 3 minutes: a quick flip earns nothing, a sell counts the smaller balance', async () => {
  const ch = fakeChain();
  ch.pools.set('POOLH', { partner: 62_000_000, trading: 0 });
  ch.setHolders('MINTH', { alice: 50e12, bob: 50e12 });
  ch.lamports.set('payer', 10_000_000); ch.lamports.set('reset', 100_000_000);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reset-bot-'));
  let clock = 1_700_000_400_000 - (1_700_000_400_000 % TIMING.tickMs);
  const waited = [];
  const bot = makeBot({
    S: ch.S, rpc: ch.rpc, reset: ch.keyOf('reset'), payer: ch.keyOf('payer'), store: await openStore(dir),
    coinUsd: async () => 0.0001, solUsd: async () => 1000, block0Of: async () => 0n, settings: async () => ({ payouts: 'test' }),
    readIndex: async () => [{ mint: 'MINTH', pool: 'POOLH', symbol: 'H', dev: 'dev' }],
    ledger: { coin: async () => ({}), record: async () => {} }, publish: async () => {}, now: () => clock, log: () => {},
    // during the 3 minutes: a flipper buys in, and bob sells half
    sleep: async ms => { if (ms === TIMING.holdMs) { waited.push(ms); ch.setHolders('MINTH', { alice: 50e12, bob: 25e12, flipper: 400e12 }); } },
  });
  for (let i = 0; i < 7; i++) { if (i) clock += TIMING.tickMs; await bot.tick(); }
  assert.equal(waited.length, 1, 'it waited the 3 minutes once, at the payout');
  const pv = bot.summary().coins.MINTH.preview;
  assert.equal(pv.holders, 2);                                       // alice and bob; the flipper wasn't there 3 minutes earlier
  const W = n => ch.wallet(n).addr, top = Object.fromEntries(pv.top);
  assert.equal(top[W('flipper')], undefined);
  const a = BigInt(top[W('alice')]), b = BigInt(top[W('bob')]);
  assert.ok(a - 2n * b <= 1n && 2n * b - a <= 1n, `${a} vs ${b}`);   // bob counts the 25 he still held, alice her 50 (to the lamport)
});

test('$20 to get in; after that, what’s left counts even under $20, until the wallet sells out', async () => {
  const { eligible } = await import('../bot/math.js');
  const M = o => new Map(Object.entries(o).map(([k, v]) => [k, BigInt(v)]));
  // hour 1: ann holds $30 (in), ben $10 (not yet)
  let r = eligible(M({ ann: 300, ben: 100 }), 200n);
  assert.deepEqual([...r.counts.keys()], ['ann']);
  // hour 2: ann sold half ($15) and still counts; ben is still under $20
  r = eligible(M({ ann: 150, ben: 100 }), 200n, r.qualified);
  assert.deepEqual(Object.fromEntries([...r.counts].map(([k, v]) => [k, Number(v)])), { ann: 150 });
  // hour 3: ann sold out: out, and she'd need $20 again to come back
  r = eligible(M({ ben: 100 }), 200n, r.qualified);
  assert.equal(r.counts.size, 0);
  assert.equal(r.qualified.has('ann'), false);
  r = eligible(M({ ann: 150 }), 200n, r.qualified);
  assert.equal(r.counts.size, 0);
});
