/* Server logic that needs no network: launch tickets, wallet signatures, the block-0 tax, the co-sign check and the
   Metaplex instructions. Run: npm test */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { signTicket, readTicket, ticketSecret, verifyWallet, signedPayload, sha256hex, HttpError, route, allowHeaders } from '../api/_lib/http.js';
import { block0Inflow, block0Shares, buyIntoVault, checkCosign, swapMaxIn, DISC, DBC_ID, decodeMetadata, renameIx, authorityIx, RULES, PUMP_START_SOL, startMcapSolFor, endMcapSolFor, backingUsd, priceSolFromSqrt, cleanReason, onMeteoraDex, ownerShare } from '../api/_lib/core.js';
import { bestUsd, tokenUsd } from '../api/_lib/price.js';
import { bestPool, toPoints, chartOf, ohlcvUrl, FRAMES, finerFrame, everyNth } from '../api/_lib/chart.js';
import { checkPayment, payMemo, refundMemo, DEPOSIT_LAMPORTS } from '../api/_lib/deposit.js';
import { statusOf } from '../api/proposals.js';
import { tally, snapshot, daily, lastDays, volume24, dayOf } from '../api/_lib/stats.js';
import { decodeGlobal, pumpEndSol, pumpGraduationSol, pumpCurve, PUMP_DEFAULTS } from '../api/_lib/pump.js';
import { readBuyback, makeBuyback, buybackView } from '../api/_lib/buyback.js';
import { tokenInfo, token2022Meta, metaplexMeta, webUrl, fromDex as dexCard, fromInfo, onCurve, findPda, metadataPda, TOKEN_2022 } from '../api/_lib/token.js';
import { resetKey, isAddress, b58encode, b58decode, status as setup, gate, envSettings } from '../api/_lib/env.js';
import { merge } from '../api/_lib/settings.js';
import { makeSession, validSession, passwordOk, parseWallets } from '../api/admin.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { L, PublicKey, named, bstr, u64, cat, metadataAccount } from './helpers.mjs';

/* ---------- launch tickets ---------- */
test('a ticket reads back, and a changed or old one is refused', () => {
  const secret = ticketSecret(Uint8Array.from(crypto.randomBytes(64)));
  const t = signTicket({ v: 2, t: Date.now(), mint: 'M', devLamports: 5 }, secret);
  assert.equal(readTicket(t, secret, 60_000).mint, 'M');
  const [body, mac] = t.split('.');
  const forged = Buffer.from(JSON.stringify({ v: 2, t: Date.now(), mint: 'M', devLamports: 999 })).toString('base64url') + '.' + mac;
  assert.throws(() => readTicket(forged, secret), e => e instanceof HttpError && e.status === 400);
  assert.throws(() => readTicket(body + '.' + mac.slice(1) + 'A', secret), e => e.status === 400);
  assert.throws(() => readTicket(t, ticketSecret(Buffer.from('another key'))), e => e.status === 400);
  const old = signTicket({ t: Date.now() - 2 * 3600e3 }, secret);
  assert.throws(() => readTicket(old, secret, 3600e3), e => e.status === 400 && /expired/.test(e.message));
});

/* ---------- wallet signatures ---------- */
function wallet() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
  return { raw, sign: msg => crypto.sign(null, Buffer.from(msg, 'utf8'), privateKey).toString('base64') };
}
test('a wallet signature checks out, and a wrong one is refused', () => {
  const w = wallet();
  verifyWallet(w.raw, 'hello', w.sign('hello'));
  assert.throws(() => verifyWallet(w.raw, 'hello', w.sign('hullo')), e => e.status === 401);
  assert.throws(() => verifyWallet(w.raw.subarray(1), 'hello', w.sign('hello')), e => e.status === 400);
});
test('signed payloads need the right prefix and a fresh timestamp', () => {
  const w = wallet();
  const make = (prefix, ts) => { const payload = JSON.stringify({ wallet: 'W', ts, mint: 'M' }); return { payload, signature: w.sign(prefix + '\n' + sha256hex(payload)) }; };
  const decode = () => w.raw;
  assert.equal(signedPayload(make('Back a change', Date.now()), 'Back a change', decode).mint, 'M');
  assert.throws(() => signedPayload(make('Propose a change', Date.now()), 'Back a change', decode), e => e.status === 401);
  assert.throws(() => signedPayload(make('Back a change', Date.now() - 11 * 60e3), 'Back a change', decode), e => e.status === 401);
});

/* ---------- the block-0 tax ---------- */
const VAULT = named('quote vault').toBase58();
const buyTx = (lamportsIn, extraLogs = []) => ({
  meta: {
    err: null, logMessages: ['Program log: Instruction: Swap', ...extraLogs],
    preTokenBalances: [{ accountIndex: 2, uiTokenAmount: { amount: '1000' } }],
    postTokenBalances: [{ accountIndex: 2, uiTokenAmount: { amount: String(1000n + BigInt(lamportsIn)) } }],
  },
  transaction: { message: { accountKeys: [{ pubkey: 'payer' }, { pubkey: 'pool' }, { pubkey: VAULT }] } },
});
test('a buy is the SOL it put into the vault; sells and failures count as 0', () => {
  assert.equal(buyIntoVault(buyTx(5_000_000_000), VAULT), 5_000_000_000n);
  assert.equal(buyIntoVault(buyTx(-300), VAULT), 0n);
  assert.equal(buyIntoVault({ ...buyTx(9), meta: { ...buyTx(9).meta, err: { x: 1 } } }, VAULT), 0n);
  assert.equal(buyIntoVault(buyTx(9), 'another vault'), 0n);
});
test('the block0 tax: 50% of every block0 buy, less Meteora’s cut, in both fee buckets, leaving out the launch', async () => {
  // DBC takes a 50% fee in block0; Meteora keeps 20% of it, and the rest splits 38 creator / 62 partner (reset is both then).
  const sigs = [
    { signature: 'later', slot: 101 },
    { signature: 'sniper1', slot: 100 },
    { signature: 'launch', slot: 100 },
    { signature: 'failed', slot: 100, err: { InstructionError: [0, 1] } },
    { signature: 'sniper2', slot: 100 },
    { signature: 'prelaunch', slot: 100 },
    { signature: 'older', slot: 99 },
  ];
  const txs = {
    sniper1: buyTx(1_000_000_000),
    sniper2: buyTx(2_500_000_000),
    prelaunch: buyTx(7_000_000_000, ['Program log: Instruction: InitializeVirtualPoolWithSplToken']),
  };
  const asked = [];
  const rpc = async (method, params) => {
    if (method === 'getSignaturesForAddress') return params[1].before ? [] : sigs;
    if (method === 'getTransaction') { asked.push(params[0]); return txs[params[0]]; }
    throw new Error('unexpected ' + method);
  };
  const inflow = await block0Inflow({ rpc, pool: 'pool', quoteVault: VAULT, activationSlot: 100, launchSig: 'launch' });
  assert.equal(inflow, 3_500_000_000n);                  // the two snipers' 3.5 SOL
  const { creator, partner } = block0Shares(inflow);
  assert.equal(creator, 532_000_000n);                   // 3.5 × 50% × 80% × 38%
  assert.equal(partner, 868_000_000n);                   // 3.5 × 50% × 80% × 62%
  assert.equal(creator + partner, 1_400_000_000n);       // 40% of what went in
  assert.deepEqual(asked.sort(), ['prelaunch', 'sniper1', 'sniper2']);
  assert.equal(await block0Inflow({ rpc: async () => [], pool: 'p', quoteVault: VAULT, activationSlot: 1 }), null);
  assert.equal(RULES.taxBps, 5000);
});

/* ---------- the co-sign check ---------- */
const A = named('reset authority'), PAYER = named('dev wallet'), MINT = named('mint'), CONFIG = named('config');
const ticket = { payer: PAYER.toBase58(), mint: MINT.toBase58(), config: CONFIG.toBase58(), name: 'Night Train', symbol: 'NIGHT', uri: 'https://cdn.jsdelivr.net/gh/x/y@abc/coins/1.json', devLamports: 800_000_000 };
const meta = (pk, isSigner = false, isWritable = false) => ({ pubkey: pk, isSigner, isWritable });
const ix = (program, keys, data) => ({ programId: new PublicKey(program), keys, data });
const initIx = (o = {}) => ix(DBC_ID, [
  meta(CONFIG), meta(named('pool authority')), o.authMeta || meta(A, true, false), meta(MINT, true, true), meta(named('wsol')), meta(named('pool'), false, true),
  meta(PAYER, true, true),
], cat(Uint8Array.from(DISC.init), bstr(o.name ?? ticket.name), bstr(ticket.symbol), bstr(ticket.uri)));
const swapIx = amount => ix(DBC_ID, [meta(PAYER, true, true), meta(named('pool'), false, true)], cat(Uint8Array.from(DISC.swap), u64(amount), u64(1)));
const swap2Ix = (a0, a1, mode) => ix(DBC_ID, [meta(PAYER, true, true)], cat(Uint8Array.from(DISC.swap2), u64(a0), u64(a1), Uint8Array.of(mode)));
const budget = ix('ComputeBudget111111111111111111111111111111', [], Uint8Array.of(2, 0, 0, 0, 0));
const tx = (instructions, feePayer = PAYER) => ({ feePayer, instructions });
const refuses = (t, re, tk = ticket) => assert.throws(() => checkCosign(L, { tx: t, ticket: tk, authority: A }), e => e.status === 400 && re.test(e.message));

test('co-signs the launch as prepared', () => {
  assert.equal(checkCosign(L, { tx: tx([budget, initIx(), swapIx(800_000_000)]), ticket, authority: A }), true);
  assert.equal(checkCosign(L, { tx: tx([budget, initIx(), swap2Ix(500_000_000, 1, 0)]), ticket, authority: A }), true);
  assert.equal(checkCosign(L, { tx: tx([initIx()]), ticket: { ...ticket, devLamports: 0 }, authority: A }), true);
});
test('refuses a bigger dev buy than prepared, or a second buy', () => {
  refuses(tx([initIx(), swapIx(800_000_001)]), /bigger/);
  refuses(tx([initIx(), swap2Ix(1, 900_000_000, 2)]), /bigger/);          // exact-out: amount_1 is the most it spends
  refuses(tx([initIx(), swapIx(100), swapIx(100)]), /Only the dev/);
  refuses(tx([initIx(), swapIx(1)]), /bigger/, { ...ticket, devLamports: 0 });
});
test('refuses unknown programs, other pool actions, and reset in any other role', () => {
  refuses(tx([initIx(), ix(named('some router').toBase58(), [meta(PAYER, true, true)], Uint8Array.of(1))]), /program/);
  refuses(tx([initIx(), ix(DBC_ID, [meta(PAYER, true, true)], Uint8Array.of(9, 9, 9, 9, 9, 9, 9, 9))]), /besides/);
  refuses(tx([initIx({ authMeta: meta(A, true, true) })]), /creator/);          // writable: reset would be paying
  refuses(tx([initIx(), ix('11111111111111111111111111111111', [meta(A, true, true), meta(PAYER)], Uint8Array.of(2))]), /shouldn’t/);
  refuses(tx([initIx({ name: 'Other' })]), /changed/);
  refuses(tx([initIx()], A), /fee payer/);
  refuses(tx([initIx()], named('someone else')), /isn’t paid/);
  refuses(tx([budget]), /isn’t a launch/);
});
test('reads the most a swap can spend', () => {
  assert.equal(swapMaxIn(swapIx(123).data), 123n);
  assert.equal(swapMaxIn(swap2Ix(7, 9, 0).data), 7n);
  assert.equal(swapMaxIn(swap2Ix(7, 9, 1).data), 7n);
  assert.equal(swapMaxIn(swap2Ix(7, 9, 2).data), 9n);
});

/* ---------- Metaplex ---------- */
test('reads a metadata account and builds the rename and hand-over instructions', () => {
  const dev = named('dev');
  const acct = metadataAccount({ authority: A, mint: MINT, name: 'Night Train', symbol: 'NIGHT', uri: 'https://x/y.json', sellerFeeBps: 0 });
  const md = decodeMetadata(L, acct);
  assert.equal(md.name, 'Night Train'); assert.equal(md.symbol, 'NIGHT'); assert.equal(md.uri, 'https://x/y.json');
  assert.ok(md.updateAuthority.equals(A)); assert.ok(md.mint.equals(MINT)); assert.equal(md.isMutable, true);
  const r = renameIx(L, { metadata: named('md'), authority: A, current: md, name: 'Last Train', symbol: 'LAST', uri: 'https://x/z.json' });
  assert.deepEqual([...r.data.subarray(0, 2)], [15, 1]);
  assert.deepEqual([...r.data.subarray(-6)], [0, 0, 0, 0, 0, 0]);  // no creators, collection or uses; authority, sale flag, mutability kept
  assert.equal(r.keys[1].isSigner, true);
  const h = authorityIx(L, { metadata: named('md'), authority: A, newAuthority: dev });
  assert.equal(h.data.length, 37);
  assert.deepEqual([...h.data.subarray(0, 3)], [15, 0, 1]);
  assert.deepEqual([...h.data.subarray(3, 35)], [...dev.toBytes()]);
  assert.deepEqual([...h.data.subarray(35)], [0, 0]);
});

/* ---------- the rules and Stake bars ---------- */
test('the launch rules', () => {
  assert.equal(RULES.devMaxPct, 4);
  assert.equal(RULES.feeBps, 100);                             // 1% on every trade
  assert.equal(RULES.protocolPct, 20);                         // Meteora's cut of every fee
  assert.equal(RULES.creatorPct, 38);                          // whole percents only: the closest to 30% of the whole fee
  assert.equal((100 - RULES.protocolPct) * RULES.creatorPct / 100, 30.4);   // the dev's share of the whole fee
  assert.equal(RULES.holdersPct, 40);
  assert.ok(Math.abs(100 - RULES.protocolPct - (100 - RULES.protocolPct) * RULES.creatorPct / 100 - RULES.holdersPct - 9.6) < 1e-9);   // 9.6% buys and burns $RESET
  assert.equal(Math.round(PUMP_START_SOL * 100) / 100, 27.96); // pump.fun: 30 SOL against 1.073B tokens, for 1B
  assert.equal(RULES.startUsd, 5000);                          // every coin starts at $5K...
  assert.equal(startMcapSolFor(59.15), 85);                    // ...set in whole SOL at launch: 84.5 SOL at $59.15
  assert.equal(startMcapSolFor(200), 25);
  assert.equal(startMcapSolFor(null), null);                   // no price, no launch
  assert.equal(startMcapSolFor(1), 300);                       // kept well inside the curve
  assert.equal(endMcapSolFor(59.15, 410.88), 411);            // graduates where pump.fun's coins do, in whole SOL
  assert.equal(endMcapSolFor(200, 410.88), 411);              // ...whatever SOL's price (pump.fun's is set in SOL too)
  assert.equal(endMcapSolFor(1, 410.88), 600);                // always at least twice the start (300 at a silly price)
  assert.equal(endMcapSolFor(null, 410.88), null);
  assert.equal(RULES.barUsd, 250);
  assert.equal(RULES.windowH, 24);
});
test('every change needs a reason', () => {
  assert.equal(cleanReason('  the   meta moved  '), 'the meta moved');
  assert.equal(cleanReason('x'.repeat(300)).length, 140);
  assert.throws(() => cleanReason(' a '), e => e.status === 400);
  assert.throws(() => cleanReason(null), e => e.status === 400);
});
test('a vamp source has to be on Meteora', () => {
  const mint = 'Coin111111111111111111111111111111111111111';
  const pair = (dexId, chainId = 'solana', base = mint) => ({ chainId, dexId, baseToken: { address: base }, quoteToken: { address: 'So11111111111111111111111111111111111111112' } });
  assert.ok(onMeteoraDex({ pairs: [pair('meteora')] }, mint));
  assert.ok(onMeteoraDex({ pairs: [pair('pumpswap'), pair('meteoradbc')] }, mint));
  assert.ok(!onMeteoraDex({ pairs: [pair('pumpswap'), pair('raydium')] }, mint));
  assert.ok(!onMeteoraDex({ pairs: [pair('meteora', 'base')] }, mint));
  assert.ok(!onMeteoraDex({ pairs: [pair('meteora', 'solana', 'Other11111111111111111111111111111111111111')] }, mint));
  assert.ok(!onMeteoraDex(null, mint));
});
test('look-alikes: same ticker or same name on Solana, biggest first; a hint, never a block', async () => {
  const { lookalikes, normTicker } = await import('../api/_lib/vamp.js');
  const ME = 'Mine1111111111111111111111111111111111111111', OG = 'Og111111111111111111111111111111111111111111', CP = 'Copy1111111111111111111111111111111111111111', NM = 'Name1111111111111111111111111111111111111111';
  const pair = (address, symbol, name, mcap, at, chainId = 'solana') => ({ chainId, baseToken: { address, symbol, name }, marketCap: mcap, pairCreatedAt: at });
  const j = { pairs: [pair(OG, 'ABC', 'abc', 2_000_000, 5_000), pair(OG, 'ABC', 'abc', 1_900_000, 4_000), pair(CP, '$abc', 'abc bcd', 40_000, 9_000),
    pair(NM, 'BCD', 'abc', 9_000, 8_000), pair('Base11111', 'ABC', 'abc', 9e9, 1, 'base'), pair(ME, 'ABC', 'abc', 1, 1), pair('Other111', 'XYZ', 'xyz', 5e6, 1)] };
  assert.equal(normTicker('$abc '), 'ABC');
  const list = lookalikes(j, { name: 'abc', symbol: 'ABC', source: CP, skip: [ME] });
  assert.deepEqual(list.map(x => x.mint), [OG, CP, NM]);                 // biggest first; other chains and this coin left out
  assert.equal(list[0].biggest, true);
  assert.equal(list[0].at, 4_000);                                       // its first pool
  assert.equal(list[1].source, true);                                    // the proposal's own coin is marked
  assert.deepEqual(list.map(x => x.same), ['both', 'ticker', 'name']);
  assert.deepEqual(lookalikes(null, { name: 'abc', symbol: 'ABC' }), []);
});
test('any Solana coin can be copied: a Token-2022 coin’s own info is read too', async () => {
  const { token2022Meta } = await import('../api/_lib/vamp.js');
  const bstr = v => { const b = Buffer.from(v); const n = Buffer.alloc(4); n.writeUInt32LE(b.length); return Buffer.concat([n, b]); };
  const value = Buffer.concat([Buffer.alloc(64), bstr('Pump Coin'), bstr('PUMPY'), bstr('https://ipfs.io/ipfs/x'), Buffer.alloc(4)]);
  const tlv = (type, v) => { const h = Buffer.alloc(4); h.writeUInt16LE(type); h.writeUInt16LE(v.length, 2); return Buffer.concat([h, v]); };
  const mint = Buffer.concat([Buffer.alloc(165), Buffer.from([1]), tlv(18, Buffer.alloc(64)), tlv(19, value)]);
  assert.deepEqual(token2022Meta(mint), { name: 'Pump Coin', symbol: 'PUMPY', uri: 'https://ipfs.io/ipfs/x' });
  assert.equal(token2022Meta(Buffer.alloc(82)), null);                   // a plain mint has none
  assert.equal(token2022Meta(Buffer.concat([Buffer.alloc(165), Buffer.from([1]), tlv(18, Buffer.alloc(64))])), null);
});
test('a custom change: name and ticker checked, and the picture must be the one the wallet signed', async () => {
  const { customOf } = await import('../api/_lib/vamp.js');
  const crypto = await import('crypto');
  const coin = { mint: 'M', symbol: 'OLD', name: 'Old', image: 'https://x/y.png' };
  await assert.rejects(customOf(coin, { name: 'New', symbol: '$$' }), /ticker needs/);
  await assert.rejects(customOf(coin, { name: 'Old', symbol: 'OLD' }), /Nothing would change/);
  await assert.rejects(customOf(coin, {}), /Nothing would change/);                 // everything left empty
  const { vampOf } = await import('../api/_lib/vamp.js');
  await assert.rejects(vampOf({}, 'nope', coin, { symbol: 'NEW' }), /CA of the coin behind this change/);   // "from a coin" needs its proof
  const M2 = 'So11111111111111111111111111111111111111112';
  await assert.rejects(vampOf({}, M2, { ...coin, mint: M2 }, { symbol: 'NEW' }), /That’s this coin/);
  const pic = Buffer.from([0x89, 0x50, 1, 2, 3]);
  await assert.rejects(customOf(coin, { name: 'New', symbol: 'NEW', picture: pic.toString('base64'), pictureType: 'image/svg+xml', pictureHash: 'x' }), /PNG, JPG/);
  await assert.rejects(customOf(coin, { name: 'New', symbol: 'NEW', picture: pic.toString('base64'), pictureType: 'image/png', pictureHash: 'not-it' }), /doesn’t match what you signed/);
  await assert.rejects(customOf(coin, { name: 'New', symbol: 'NEW', picture: Buffer.alloc(2_000_001).toString('base64'), pictureType: 'image/png',
    pictureHash: crypto.createHash('sha256').update(Buffer.alloc(2_000_001)).digest('hex') }), /under 2 MB/);
});
test('backing is priced in dollars', () => {
  // 2,000,000 coins (6 decimals) at $0.0001 each = $200
  assert.equal(backingUsd(2_000_000n * 10n ** 6n, 0.0001), 200);
  assert.equal(backingUsd(1234567n, 1), 1.23);
  assert.equal(backingUsd(10n ** 12n, null), null);           // no price, no pass
  // a coin at 30 SOL market cap is 3e-8 SOL each
  const sqrt = BigInt(Math.round(Math.sqrt(3e-8 * 1e3) * 2 ** 64));
  assert.ok(Math.abs(priceSolFromSqrt(sqrt) * 1e9 - 30) < 1e-6);
});
test('dollar prices come from the deepest pool', () => {
  const mint = 'Coin111111111111111111111111111111111111111';
  const j = { pairs: [
    { chainId: 'solana', baseToken: { address: mint }, quoteToken: { symbol: 'SOL' }, priceUsd: '0.00011', liquidity: { usd: 900 } },
    { chainId: 'solana', baseToken: { address: mint }, quoteToken: { symbol: 'SOL' }, priceUsd: '0.0001', liquidity: { usd: 25000 } },
    { chainId: 'bsc', baseToken: { address: mint }, quoteToken: { symbol: 'BNB' }, priceUsd: '9', liquidity: { usd: 1e9 } },
  ] };
  assert.equal(bestUsd(j, mint), 0.0001);
  assert.equal(bestUsd(j, mint, /^(USDC|USDT)$/), null);
  assert.equal(bestUsd(null, mint), null);
});

/* ---------- what works without the Solana libraries (env.js) ---------- */
test('RESET_KEY is read and checked without the Solana libraries', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
  const seed = Buffer.from(privateKey.export({ format: 'jwk' }).d, 'base64url');
  const secret = Buffer.concat([seed, pub]);
  const before = process.env.RESET_KEY;
  try {
    process.env.RESET_KEY = b58encode(secret);                       // the way Phantom exports it
    assert.equal(resetKey().address, b58encode(pub));
    assert.deepEqual([...resetKey().secret], [...secret]);
    process.env.RESET_KEY = JSON.stringify([...secret]);            // the [1,2,...] form
    assert.equal(resetKey().address, b58encode(pub));
    const wrong = Buffer.from(secret); wrong[40] ^= 1;               // a public half that doesn't match the seed
    process.env.RESET_KEY = b58encode(wrong);
    assert.equal(resetKey(), null);
    assert.match(setup().reason, /isn’t a valid private key/);
    process.env.RESET_KEY = 'not a key';
    assert.equal(resetKey(), null);
    process.env.RESET_KEY = '';
    assert.equal(resetKey(), null);
    assert.match(setup().reason, /Add RESET_KEY/);
  } finally { if (before === undefined) delete process.env.RESET_KEY; else process.env.RESET_KEY = before; }
});

test('an address is base58 for exactly 32 bytes', () => {
  assert.ok(isAddress('So11111111111111111111111111111111111111112'));
  assert.ok(isAddress(b58encode(crypto.randomBytes(32))));
  assert.ok(!isAddress(b58encode(crypto.randomBytes(31))));
  assert.ok(!isAddress('So1111111111111111111111111111111111111111O'));   // O isn't base58
  assert.ok(!isAddress(42));
});

test('when the Solana code fails to load, that is the first thing setup says', () => {
  const st = setup('The server couldn’t load its Solana code (boom).');
  assert.equal(st.launch, false);
  assert.equal(st.stake, false);
  assert.match(st.reason, /boom/);
});

test('the coin list, uploads and the RPC pass-through never load the Solana libraries', () => {
  const api = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'api');
  const seen = new Set();
  const walk = file => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = fs.readFileSync(file, 'utf8');
    for (const [, spec] of src.matchAll(/^import\s[^;]*?from\s+'([^']+)'/gm)) {
      if (spec.startsWith('.')) { assert.ok(!/sol\.js$/.test(spec), `${path.basename(file)} imports ${spec}`); walk(path.join(path.dirname(file), spec)); }
      else assert.ok(['crypto', 'fs', 'path', 'url'].includes(spec), `${path.basename(file)} imports ${spec}`);
    }
  };
  for (const r of ['coins.js', 'meta.js', 'rpc.js', 'config.js', 'launch.js', 'proposals.js', 'admin.js', 'token.js', 'chart.js']) walk(path.join(api, r));
  assert.ok(seen.size > 6);
});

/* ---------- the admin panel ---------- */
function withEnv(vars, fn) {
  const before = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return fn(); } finally { for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}

test('the admin password and sessions', () => withEnv({ ADMIN_PASSWORD: 'correct horse battery', SESSION_SECRET: undefined }, () => {
  assert.ok(passwordOk('correct horse battery'));
  assert.ok(!passwordOk('correct horse batter'));
  assert.ok(!passwordOk(''));
  const now = Date.now(), tok = makeSession(now);
  assert.ok(validSession(tok, now + 60_000));
  assert.ok(!validSession(tok, now + 13 * 3600_000), 'a session ends after 12 hours');
  assert.ok(!validSession(tok.slice(0, -2) + 'AA', now), 'a changed token is refused');
  assert.ok(!validSession('', now));
  process.env.ADMIN_PASSWORD = 'a new password';
  assert.ok(!validSession(tok, now + 60_000), 'changing the password logs everyone out');
  delete process.env.ADMIN_PASSWORD;
  assert.ok(!passwordOk(''), 'no password set means no log-in at all');
  assert.ok(!validSession(makeSession(now), now));
}));

test('wallet lists from the panel', () => {
  const a = b58encode(crypto.randomBytes(32)), b = b58encode(crypto.randomBytes(32));
  assert.deepEqual(parseWallets(`${a}\n${b}, ${a}\n\n`), [a, b]);
  assert.deepEqual(parseWallets(''), []);
  assert.throws(() => parseWallets(`${a}\nnope`), e => e.status === 400 && /nope/.test(e.message));
});

function solanaKey() {                                   // a real key in Phantom's export format
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return b58encode(Buffer.concat([Buffer.from(privateKey.export({ format: 'jwk' }).d, 'base64url'), Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url')]));
}
test('settings saved in the panel replace Vercel’s, one by one', () => withEnv({ OPEN: undefined, ALLOWED_WALLETS: undefined, HOUSE_MINT: undefined, RESET_KEY: solanaKey(), GITHUB_TOKEN: 't' }, () => {
  const a = b58encode(crypto.randomBytes(32)), m = b58encode(crypto.randomBytes(32));
  process.env.ALLOWED_WALLETS = a;
  let set = merge({});
  assert.deepEqual([set.open, set.allowed, set.houseMint, set.from.open], [false, [a], '', 'vercel']);
  set = merge({ open: true });
  assert.equal(set.open, true);
  assert.deepEqual(set.allowed, [a], 'the list still comes from Vercel');
  set = merge({ allowed: [], houseMint: m, hidden: [m, 'junk'] });
  assert.deepEqual([set.allowed, set.houseMint, set.hidden, set.from.allowed], [[], m, [m], 'panel']);
  assert.equal(setup('', set).launch, false);
  assert.match(setup('', set).reason, /isn’t open yet/);
  assert.throws(() => gate(a, set), e => e.status === 503);
  assert.doesNotThrow(() => gate(b58encode(crypto.randomBytes(32)), merge({ open: true })));
  process.env.OPEN = '1';
  assert.equal(envSettings().open, true);
  assert.equal(merge({ open: false }).open, false, 'closing it in the panel wins over OPEN=1');
}));

/* ---------- calls from the pages on GitHub Pages ---------- */
function preflight(handler, asked) {
  return new Promise(resolve => {
    const headers = {};
    const res = { statusCode: 200, setHeader: (k, v) => { headers[k.toLowerCase()] = v; }, end: () => resolve({ status: res.statusCode, headers }) };
    handler({ method: 'OPTIONS', url: '/', headers: { 'access-control-request-headers': asked } }, res);
  });
}
test('the pages on another domain may send web3.js’s own header', async () => {
  const api = route(async () => { throw new Error('not reached'); });
  const r = await preflight(api, 'content-type,solana-client');
  assert.equal(r.status, 204);
  assert.equal(r.headers['access-control-allow-origin'], '*');
  assert.equal(r.headers['access-control-allow-headers'], 'content-type, solana-client');
  assert.equal(r.headers['access-control-max-age'], '7200');
  assert.equal(allowHeaders(''), 'Content-Type, solana-client');
  assert.equal(allowHeaders('x-ok, bad header\r\nInjected: 1'), 'x-ok');
  const admin = route(async () => {}, { cors: false });
  const a = await preflight(admin, 'content-type');
  assert.equal(a.headers['access-control-allow-origin'], undefined, 'the admin panel only answers its own page');
});

/* ---------- the owner's buyback & burn share ---------- */
test('the owner’s share is 9.6% of every fee, and the holders’ 40% is never touched', () => {
  // HEETLA on Dec 7: fees of 40,497,001 lamports in all (Meteora 8,099,399; trading 32,397,602)
  const heetla = { partnerNow: 20_086_515n, totalTrading: 32_397_602n };
  let s = ownerShare(heetla);
  assert.equal(s.yours, 3_887_713n);                          // 9.6% of 40,497,001, to the lamport
  assert.equal(s.reserved, 16_198_802n);                      // the holders' 40%
  // after claiming it, nothing more is the owner's, even though reset's side still holds the holders' part
  s = ownerShare({ partnerNow: 16_198_802n, totalTrading: 32_397_602n, partnerClaimed: 3_887_713n });
  assert.equal(s.yours, 0n);
  // the same if the record of that claim was lost: the pool's own running total covers it, give or take Meteora's
  // rounding (under a lamport per trade)
  s = ownerShare({ partnerNow: 16_198_802n, totalTrading: 32_397_602n, partnerClaimed: 0n });
  assert.ok(s.yours <= 1n, `${s.yours}`);
  // more trading after the claim: only 12/62 of the new partner fees are the owner's
  s = ownerShare({ partnerNow: 16_198_802n + 6_200n, totalTrading: 32_397_602n + 10_000n, partnerClaimed: 3_887_713n });
  assert.equal(s.yours, 1_200n);
  // reset's side of a block0 tax is all the owner's
  s = ownerShare({ partnerNow: 1_000_000n + 6_200n, totalTrading: 1_000_000n * 100n / 62n + 10_000n, block0Partner: 1_000_000n });
  assert.equal(s.yours, 1_000_000n + 1_200n);
  // never more than what's in the bucket, never below zero
  assert.equal(ownerShare({ partnerNow: 0n, totalTrading: 0n }).yours, 0n);
  assert.equal(ownerShare({ partnerNow: 5n, totalTrading: 1_000_000n }).yours, 0n);
});

test('the price chart: the deepest Solana pool, closing prices oldest first', () => {
  const M = 'ChartMint1111111111111111111111111111111111';
  const pair = (pairAddress, usd, side = 'base', chainId = 'solana') => ({ chainId, pairAddress, liquidity: { usd },
    baseToken: { address: side === 'base' ? M : 'Other' }, quoteToken: { address: side === 'quote' ? M : 'Other' } });
  assert.equal(bestPool({ pairs: [pair('small', 10), pair('deep', 900, 'quote'), pair('evm', 1e6, 'base', 'base'), pair('unrelated', 1e7, 'none')] }, M), 'deep');
  assert.equal(bestPool({ pairs: [] }, M), null);
  assert.equal(bestPool(null, M), null);
  const list = [[300, 1, 1, 1, 0.3, 5], [100, 1, 1, 1, 0.1, 5], [200, 1, 1, 1, 0, 5], ['x', 1, 1, 1, 1, 1], 'junk'];
  assert.deepEqual(toPoints({ data: { attributes: { ohlcv_list: list } } }), [[100, 0.1], [300, 0.3]]);
  assert.equal(toPoints({ errors: [{ status: '429' }] }), null);
  assert.equal(toPoints(null), null);
  assert.equal(ohlcvUrl('POOL', M, FRAMES['5m']),
    `https://api.geckoterminal.com/api/v2/networks/solana/pools/POOL/ohlcv/minute?aggregate=5&limit=144&currency=usd&token=${M}`);
  assert.deepEqual(Object.keys(FRAMES), ['1m', '5m', '1h', '24h', '7d', '6h']);
  // 7d: every 7th daily close, counted back from the newest
  assert.deepEqual(everyNth([[1, 1], [2, 2], [3, 3], [4, 4], [5, 5], [6, 6], [7, 7], [8, 8], [9, 9]], 7), [[2, 2], [9, 9]]);
  assert.deepEqual(everyNth([[1, 1]], undefined), [[1, 1]]);
});

test('the price chart: kept for 2 minutes, the last answer when the data source is busy, never an error', async () => {
  let t = 1_000_000_000_000;
  const now = () => t, MIN = 60_000;
  const M = 'ChartMint2222222222222222222222222222222222';
  const calls = { dex: 0, candles: [] };
  let answer = { status: 200, json: { data: { attributes: { ohlcv_list: [[2, 0, 0, 0, 3, 0], [1, 0, 0, 0, 2, 0]] } } } };
  const get = async () => { calls.dex++; return { pairs: [{ chainId: 'solana', pairAddress: 'POOL', baseToken: { address: M }, liquidity: { usd: 5 } }] }; };
  const getCandles = async url => { calls.candles.push(url); return answer; };
  const a = await chartOf(M, '1m', { get, getCandles, now });
  assert.deepEqual(a.points, [[1, 2], [2, 3]]);
  assert.equal(a.pool, 'POOL');
  assert.match(calls.candles[0], /\/pools\/POOL\/ohlcv\/minute\?aggregate=1&limit=180&/);
  t += MIN;
  assert.deepEqual(await chartOf(M, '1m', { get, getCandles, now }), a);           // kept: no second call
  assert.equal(calls.candles.length, 1);
  answer = { status: 429, json: null };
  t += 2 * MIN;
  assert.deepEqual((await chartOf(M, '1m', { get, getCandles, now })).points, a.points);   // busy: the last answer
  assert.equal(calls.candles.length, 2);
  assert.equal(calls.dex, 1);                                                      // the pool is kept for 10 minutes
  t += 2 * 60 * MIN;
  const busy = await chartOf(M, '1m', { get, getCandles, now });
  assert.deepEqual(busy.points, []);
  assert.match(busy.reason, /busy/);
  // a pool GeckoTerminal doesn't follow yet, a fetch that throws, and a coin no one trades: no error, just a reason
  answer = { status: 404, json: null };
  assert.equal((await chartOf(M, '5m', { get, getCandles, now })).reason, 'No trades yet.');
  assert.match((await chartOf(M, '24h', { get, getCandles: async () => { throw new Error('down'); }, now })).reason, /busy/);
  const N = 'ChartMint3333333333333333333333333333333333';
  let asked = 0;
  const none = await chartOf(N, '24h', { get: async () => { throw new Error('down'); }, getCandles, now, launchedPool: async () => { asked++; return null; } });
  assert.deepEqual(none, { points: [], range: '24h', reason: 'No trades yet.' });
  assert.equal(asked, 1);
});

test('the price chart: a coin too new for DexScreener is read on the curve reset launched it on', async () => {
  const M = 'ChartMint4444444444444444444444444444444444';
  const urls = [];
  const v = await chartOf(M, '7d', { get: async () => ({ pairs: [] }), launchedPool: async () => 'CURVE',
    getCandles: async url => { urls.push(url); return { status: 200, json: { data: { attributes: { ohlcv_list: [[1, 0, 0, 0, 1e-6, 0]] } } } }; } });
  assert.equal(v.pool, 'CURVE');
  assert.deepEqual(v.points, [[1, 1e-6]]);
  assert.match(urls[0], /\/pools\/CURVE\/ohlcv\/day\?aggregate=1&limit=364&currency=usd&token=ChartMint4/);
});

test('the price chart: a young coin is asked for again in finer candles', async () => {
  assert.equal(finerFrame(FRAMES['1m'], 600), null);                                   // 1-minute candles are the finest
  assert.deepEqual(finerFrame(FRAMES['24h'], 20 * 60), { timeframe: 'minute', aggregate: 1, limit: 22 });
  assert.deepEqual(finerFrame(FRAMES['1h'], 5 * 3600), { timeframe: 'minute', aggregate: 5, limit: 62 });
  assert.deepEqual(finerFrame(FRAMES['7d'], 10 * 3600), { timeframe: 'minute', aggregate: 15, limit: 42 });
  assert.deepEqual(finerFrame(FRAMES['7d'], 3 * 86400), { timeframe: 'hour', aggregate: 1, limit: 74 });
  const M = 'ChartMint5555555555555555555555555555555555';
  const t0 = 1_800_000_000, urls = [];
  const coarse = [[t0 - 900, 0, 0, 0, 1e-4, 0], [t0, 0, 0, 0, 1.2e-4, 0]];
  const fine = Array.from({ length: 20 }, (_, k) => [t0 - 1140 + k * 60, 0, 0, 0, 1e-4 + k * 1e-6, 0]);
  const v = await chartOf(M, '1h', { now: () => t0 * 1000 + 30_000, get: async () => ({ pairs: [{ chainId: 'solana', pairAddress: 'P', baseToken: { address: M } }] }),
    getCandles: async url => { urls.push(url); return { status: 200, json: { data: { attributes: { ohlcv_list: /hour\?aggregate=1/.test(url) ? coarse : fine } } } }; } });
  assert.equal(v.points.length, 20);
  assert.match(urls[1], /\/ohlcv\/minute\?aggregate=1&limit=\d+&/);
});

/* ---------- coins reset didn't launch: name, ticker and picture from their metadata ---------- */
const le16 = n => Uint8Array.of(n & 255, n >> 8);
const str = t => { const b = new TextEncoder().encode(t); const o = new Uint8Array(4 + b.length); new DataView(o.buffer).setUint32(0, b.length, true); o.set(b, 4); return o; };
/* a Token-2022 mint account with the metadata-pointer and token-metadata extensions, as pump.fun's newer coins have */
function mint2022({ name, symbol, uri }) {
  const meta = cat(new Uint8Array(32), new Uint8Array(32).fill(7), str(name), str(symbol), str(uri), new Uint8Array(4));
  return cat(new Uint8Array(165), Uint8Array.of(1), le16(18), le16(64), new Uint8Array(64), le16(19), le16(meta.length), meta);
}

test('Token-2022 and Metaplex metadata are read by hand, and links are made safe', () => {
  assert.deepEqual(token2022Meta(mint2022({ name: 'BALLHOG', symbol: 'ballhog', uri: 'https://ipfs.io/ipfs/Qm1' })), { name: 'BALLHOG', symbol: 'ballhog', uri: 'https://ipfs.io/ipfs/Qm1' });
  assert.equal(token2022Meta(new Uint8Array(82)), null);                                // a plain mint: nothing there
  const md = metadataAccount({ authority: named('a'), mint: named('m'), name: 'Night Train', symbol: 'NIGHT', uri: 'https://x.test/n.json' });
  assert.deepEqual(metaplexMeta(md), { name: 'Night Train', symbol: 'NIGHT', uri: 'https://x.test/n.json' });
  assert.equal(webUrl('ipfs://bafy123/img.png'), 'https://ipfs.io/ipfs/bafy123/img.png');
  assert.equal(webUrl('ar://abc'), 'https://arweave.net/abc');
  assert.equal(webUrl('http://plain.test/x.png'), null);
  assert.equal(webUrl('javascript:alert(1)'), null);
  assert.deepEqual(fromInfo({ image: 'https://i.test/a.png', description: 'hi', twitter: '@ballhogpf', website: 'ballhog.club', telegram: 'https://t.me/bh' }),
    { image: 'https://i.test/a.png', description: 'hi', links: { x: 'https://x.com/ballhogpf', tg: 'https://t.me/bh', web: 'https://ballhog.club' } });
});

test('program addresses: points on the curve are told apart, and a PDA is never one', () => {
  for (let i = 0; i < 20; i++) {                                                        // real ed25519 keys are on the curve
    const k = crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
    assert.equal(onCurve(k), true);
  }
  const pda = metadataPda('3fWp9A3QXU5kkCSGPNazezMJ7ze99W15NKTbiST8pump');
  assert.match(pda, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  assert.equal(onCurve(b58decode(pda)), false);
  assert.equal(findPda([Buffer.from('x')], 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s'), findPda([Buffer.from('x')], 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s'));
});

test('a coin reset didn’t launch: its metadata on Solana wins, DexScreener fills the gaps, never an error', async () => {
  const M = 'TokenMint111111111111111111111111111111111';
  const calls = [];
  const rpc = async (method, params) => {
    calls.push(method);
    if (method === 'getAsset') throw new Error('RPC getAsset: Method not found');      // the free RPC has no getAsset
    if (method === 'getAccountInfo' && params[0] === M) return { value: { owner: TOKEN_2022, data: [Buffer.from(mint2022({ name: 'BALLHOG', symbol: 'ballhog', uri: 'https://ipfs.io/ipfs/Qm1' })).toString('base64'), 'base64'] } };
    return { value: null };
  };
  const dex = { pairs: [{ chainId: 'solana', pairAddress: 'P', baseToken: { address: M, name: 'Ballhog (dex)', symbol: 'BH' }, liquidity: { usd: 5 },
    info: { imageUrl: 'https://cdn.dexscreener.com/img.png', socials: [{ type: 'twitter', url: 'https://x.com/Ballhogpf' }] } }] };
  const jup = [{ id: 'Other', icon: 'https://jup.test/no.webp' }, { id: M, name: 'Ballhog (jup)', symbol: 'BJ', icon: 'https://jup.test/icon.webp' }];
  const get = async url => (url.startsWith('https://api.dexscreener.com/') ? dex : url.startsWith('https://lite-api.jup.ag/') ? jup : url === 'https://ipfs.io/ipfs/Qm1' ? { image: 'https://ipfs.io/ipfs/img', description: 'a ball hog', telegram: 'bhtg' } : null);
  const v = await tokenInfo(M, { rpc, get });
  assert.deepEqual(v, { mint: M, name: 'BALLHOG', symbol: 'ballhog', image: 'https://ipfs.io/ipfs/img', description: 'a ball hog',
    images: ['https://ipfs.io/ipfs/img', 'https://cdn.dexscreener.com/img.png', 'https://jup.test/icon.webp'],
    links: { x: 'https://x.com/Ballhogpf', web: null, tg: 'https://t.me/bhtg' } });
  assert.deepEqual(calls, ['getAsset', 'getAccountInfo']);
  // remembered: no second lookup
  await tokenInfo(M, { rpc, get });
  assert.equal(calls.length, 2);
  // nothing anywhere: null, quickly, without throwing
  const none = await tokenInfo('NoSuchMint11111111111111111111111111111111', { rpc: async () => { throw new Error('down'); }, get: async () => { throw new Error('down'); } });
  assert.equal(none, null);
  // a classic coin: Metaplex metadata at its program address
  const N = named('a classic coin').toBase58();
  const md = metadataAccount({ authority: named('a'), mint: named('m'), name: 'Old Coin', symbol: 'OLD', uri: '' });
  const v2 = await tokenInfo(N, { get: async () => null, rpc: async (method, params) => (method === 'getAccountInfo' && params[0] === metadataPda(N) ? { value: { owner: 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s', data: [Buffer.from(md).toString('base64'), 'base64'] } } : method === 'getAccountInfo' ? { value: { owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', data: ['', 'base64'] } } : null) });
  assert.equal(v2.name, 'Old Coin');
  assert.equal(v2.symbol, 'OLD');
  // a coin whose own file has no picture (and DexScreener none either): Jupiter's copy of it
  const J = 'JupOnlyMint11111111111111111111111111111111';
  const v3 = await tokenInfo(J, { rpc: async () => null, get: async url => (url.startsWith('https://lite-api.jup.ag/') ? [{ id: J, name: 'Buckazoids', symbol: 'BUCKAZOIDS', icon: 'https://static.datapi.jup.ag/token-icons/x.webp' }] : null) });
  assert.deepEqual([v3.name, v3.symbol, v3.image], ['Buckazoids', 'BUCKAZOIDS', 'https://static.datapi.jup.ag/token-icons/x.webp']);
  assert.deepEqual(dexCard(dex, M).links, { x: 'https://x.com/Ballhogpf', tg: null, web: null });
});

/* ---------- proposals: the 3.5 SOL deposit ---------- */
test('a proposal deposit counts only when the proposer paid 3.5 SOL into reset’s wallet with its memo', () => {
  const from = 'Proposer1111111111111111111111111111111111', to = 'ResetWallet11111111111111111111111111111111';
  const want = { from, to, lamports: DEPOSIT_LAMPORTS.toString(), id: 'abc123' };
  const tx = (over = {}) => ({
    transaction: { message: { accountKeys: over.keys || [from, to, '11111111111111111111111111111111'] } },
    meta: { err: over.err || null, preBalances: [10e9, 1e9, 1], postBalances: [10e9 - 3.5e9 - 5000, 1e9 + (over.paid ?? 3.5e9), 1],
      logMessages: over.logs || ['Program log: Memo (len 21): "reset proposal abc123"'] },
  });
  assert.equal(DEPOSIT_LAMPORTS, 3_500_000_000n);
  assert.equal(payMemo('abc123'), 'reset proposal abc123');
  assert.equal(refundMemo('abc123'), 'reset refund abc123');
  assert.equal(checkPayment(tx(), want), '');
  assert.match(checkPayment(tx({ paid: 3.4e9 }), want), /paid 3.4 SOL, not 3.5/);
  assert.match(checkPayment(tx({ keys: [to, from] }), want), /wasn’t sent from the wallet that proposed/);
  assert.match(checkPayment(tx({ keys: [from, 'Someone'] }), want), /didn’t pay reset’s wallet/);
  assert.match(checkPayment(tx({ logs: ['Program log: Memo (len 21): "reset proposal zzz999"'] }), want), /memo/);
  assert.match(checkPayment(tx({ err: { InstructionError: [0, 'x'] } }), want), /failed/);
  assert.match(checkPayment(null, want), /isn’t confirmed/);
});

test('a proposal: unpaid for 20 minutes it’s dropped; paid, the dev has until it ends', () => {
  const t = 1_000_000;
  assert.equal(statusOf({ status: 'unpaid', createdAt: t, endsAt: t + 1 }, t + 19 * 60_000), 'unpaid');
  assert.equal(statusOf({ status: 'unpaid', createdAt: t, endsAt: t + 1 }, t + 21 * 60_000), 'dropped');
  assert.equal(statusOf({ status: 'open', endsAt: t + 10 }, t), 'open');
  assert.equal(statusOf({ status: 'open', endsAt: t + 10 }, t + 11), 'expired');
  assert.equal(statusOf({ status: 'ready', endsAt: t + 10 }, t), 'open');            // from when holders vouched
  assert.equal(statusOf({ status: 'passed' }, t), 'applied');
});

/* ---------- stats ---------- */
test('stats: every pool’s fee totals, split the way each coin’s config splits them', () => {
  const t = tally([{ trading: 800, protocol: 200, block0: 0, migrated: false }, { trading: 1600, protocol: 400, block0: 62, migrated: true }]);
  assert.equal(t.total, '3000');                          // 1,000 + 2,000 lamports of fees
  assert.equal(t.meteora, '600');                         // 20%
  assert.equal(t.dev, String(2400 - 1488));               // 38% of the rest: 30.4% of the whole
  assert.equal(t.holders, String((1488 - 62) * 50 / 62)); // 40% of the whole, the block0 tax left out
  assert.equal(BigInt(t.holders) + BigInt(t.burn) + BigInt(t.dev) + BigInt(t.meteora), 3000n);
  assert.equal(t.graduated, 1);
  assert.deepEqual(tally([]), { total: '0', holders: '0', dev: '0', burn: '0', meteora: '0', block0: '0', graduated: 0 });
});

test('stats: daily fees from one snapshot a day', () => {
  const D = 86400_000, t0 = Date.UTC(2026, 11, 1, 12);
  let r = snapshot(null, '100', t0);
  assert.deepEqual(r.days, { '2026-12-01': '100' });
  assert.equal(snapshot(r, '100', t0 + 60_000), undefined);            // unchanged, just saved: nothing to write
  r = snapshot(r, '130', t0 + 60_000);                                  // later the same day: the day's total moves up
  r = snapshot(r, '180', t0 + D);
  r = snapshot(r, '180', t0 + 3 * D);                                   // a quiet day, and a day nobody looked
  assert.deepEqual(daily(r), [['2026-12-02', '50'], ['2026-12-04', '0']]);   // the first day is only the starting point
  assert.equal(lastDays(r, '200', 30, t0 + 3 * D), '70');               // nothing saved 30 days back: from the first day
  assert.equal(lastDays(r, '200', 1, t0 + 3 * D), '20');
  assert.equal(lastDays(null, '200', 30), null);
  assert.equal(dayOf(t0), '2026-12-01');
  assert.equal(volume24({ pairs: [{ chainId: 'solana', baseToken: { address: 'A' }, volume: { h24: 10 } }, { chainId: 'solana', baseToken: { address: 'A' }, volume: { h24: 5 } },
    { chainId: 'solana', baseToken: { address: 'Z' }, volume: { h24: 99 } }] }, ['A', 'B']), 15);
});

test('signed requests: the wallet can sign the request as readable text, or its hash (pages from before)', () => {
  const w = crypto.generateKeyPairSync('ed25519');
  const pub = w.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const wallet = b58encode(pub);
  const payload = JSON.stringify({ wallet, ts: Date.now(), mint: 'M' }, null, 1);
  const sign = text => crypto.sign(null, Buffer.from(text), w.privateKey).toString('base64');
  const decode = s => b58decode(s);
  assert.equal(signedPayload({ payload, signature: sign('Propose a change\n' + payload), plain: true }, 'Propose a change', decode).mint, 'M');
  assert.equal(signedPayload({ payload, signature: sign('Propose a change\n' + sha256hex(payload)) }, 'Propose a change', decode).mint, 'M');
  assert.throws(() => signedPayload({ payload, signature: sign('Propose a change\n' + payload) }, 'Propose a change', decode), /didn’t check out/);
  assert.throws(() => signedPayload({ payload, signature: sign('Decide on a change\n' + payload), plain: true }, 'Propose a change', decode), /didn’t check out/);
});

test('buybacks: read from their transactions on Solana, never typed in', async () => {
  const M = 'ResetMint1111111111111111111111111111111111', me = 'Owner11111111111111111111111111111111111111';
  const tx = ({ spent = 0, burns = [], err = null, other = false } = {}) => ({
    blockTime: 1_765_000_000,
    transaction: { message: { accountKeys: [{ pubkey: me }, { pubkey: 'Pool' }], instructions: burns.filter(b => b.top).map(b => ({ parsed: { type: 'burnChecked', info: { mint: other ? 'Other' : M, tokenAmount: { amount: String(b.amount), decimals: 6 } } } })) } },
    meta: { err, fee: 5000, preBalances: [10e9, 0], postBalances: [10e9 - spent - 5000, 0],
      innerInstructions: [{ index: 0, instructions: burns.filter(b => !b.top).map(b => ({ parsed: { type: 'burn', info: { mint: M, amount: String(b.amount) } } })) }],
      preTokenBalances: [{ mint: M, uiTokenAmount: { decimals: 6 } }] },
  });
  const buy = tx({ spent: 6.872e9 });
  const burn = tx({ burns: [{ amount: 394_280e6, top: true }] });
  assert.deepEqual(readBuyback(buy, 'S1', M), { sig: 'S1', at: 1_765_000_000_000, by: me, spent: '6872000000', burned: '0', decimals: 6 });
  assert.equal(readBuyback(burn, 'S2', M).burned, String(394_280e6));
  assert.equal(readBuyback(tx({ burns: [{ amount: 5e6 }] }), 'S3', M).burned, '5000000');     // a burn inside another program's call
  assert.equal(readBuyback(tx({ burns: [{ amount: 5e6, top: true }], other: true }), 'S4', M).burned, '0');   // another coin's burn doesn't count
  assert.match(readBuyback(tx({ err: { x: 1 } }), 'S5', M).error, /failed/);
  const txs = { S1: buy, S2: burn, S6: tx({ spent: 1e9 }) };
  const bb = await makeBuyback(['S1', 'S2'], M, { get: async s => txs[s] });
  assert.deepEqual([bb.spent, bb.burned, bb.decimals, bb.sigs], ['6872000000', String(394_280e6), 6, ['S1', 'S2']]);
  await assert.rejects(makeBuyback(['S6'], M, { get: async s => txs[s] }), /No \$RESET burn/);    // a buy alone isn't a buyback yet
  const v = buybackView({ list: [{ ...bb, at: 1 }, { ...bb, id: 'b', at: 2 }] });
  assert.equal(v.burned, 788_560);
  assert.equal(v.list[0].id, 'b');                                                               // newest first
});

test('graduation: read from pump.fun’s own settings on Solana', async () => {
  assert.equal(Math.round(pumpEndSol(PUMP_DEFAULTS) * 100) / 100, 410.88);   // 30 SOL, 1.073B virtual tokens, 793.1M for sale
  const c = pumpCurve(PUMP_DEFAULTS);
  assert.deepEqual([Math.round(c.startSol * 100) / 100, Math.round(c.fillSol * 100) / 100], [27.96, 85.01]);   // starts at ~28 SOL, ~85 SOL fills it
  const acct = (vt, vs, rt, sup) => {
    const b = Buffer.alloc(129);
    b.writeBigUInt64LE(vt, 73); b.writeBigUInt64LE(vs, 81); b.writeBigUInt64LE(rt, 89); b.writeBigUInt64LE(sup, 97);
    return b;
  };
  assert.deepEqual(decodeGlobal(acct(1_073_000_000_000_000n, 30_000_000_000n, 793_100_000_000_000n, 1_000_000_000_000_000n)), PUMP_DEFAULTS);
  assert.equal(decodeGlobal(acct(1n, 2n, 3n, 4n)), null);                       // a layout we don't know is ignored
  assert.equal(decodeGlobal(Buffer.alloc(40)), null);
  // if pump.fun changed its curve (say 40 SOL to start), reset would follow
  const b64 = acct(1_073_000_000_000_000n, 40_000_000_000n, 793_100_000_000_000n, 1_000_000_000_000_000n).toString('base64');
  const got = await pumpGraduationSol({ read: async () => ({ value: { data: [b64, 'base64'] } }), now: 1e15 });
  assert.equal(Math.round(got), 548);
});

/* ---------- pairing tokens (stocks and anything else) ---------- */
import { extensionVerdict, readQuote, curveIn, SOL_QUOTE } from '../api/_lib/quote.js';
import { jupToken, search, pairs, kindOf, decodeQuoteControl, QC_DISC, checked, listedMints } from '../api/token.js';
import { badgedMints, BADGE_DISC } from '../api/_lib/quote.js';
import { rates, asLamports } from '../api/stats.js';

test('pairing: which Token-2022 tokens can pair, need Meteora’s badge, or can’t', async () => {
  assert.equal(extensionVerdict([{ extension: 'metadataPointer' }, { extension: 'tokenMetadata' }]), '');
  assert.equal(extensionVerdict([{ extension: 'transferFeeConfig', state: { newerTransferFee: { transferFeeBasisPoints: 0 }, olderTransferFee: { transferFeeBasisPoints: 0 } } }]), '');
  assert.equal(extensionVerdict([{ extension: 'permanentDelegate' }]), 'badge');
  // anything else is Meteora's call: approved with a badge, it pairs (xStocks carry confidential transfers, a permanent delegate…)
  for (const x of ['transferHook', 'confidentialTransferMint', 'pausableConfig', 'scaledUiAmountConfig', 'defaultAccountState']) assert.equal(extensionVerdict([{ extension: x, state: {} }]), 'badge', x);
  const xStock = [{ extension: 'confidentialTransferMint' }, { extension: 'permanentDelegate' }, { extension: 'metadataPointer' }];
  const T22b = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', acct = async () => ({ value: { owner: T22b, data: { parsed: { type: 'mint', info: { decimals: 8, extensions: xStock } } } } });
  assert.equal((await readQuote('M', { rpc: acct, info: async () => ({ symbol: 'METAx' }), badge: async () => true })).symbol, 'METAx');
  await assert.rejects(readQuote('M', { rpc: acct, info: async () => ({ symbol: 'METAx' }), badge: async () => false }), /Meteora hasn’t approved METAx/);
  assert.match(extensionVerdict([{ extension: 'transferFeeConfig', state: { newerTransferFee: { transferFeeBasisPoints: 50 } } }]), /fee on every transfer/);
  const mintAcct = (owner, extensions) => async () => ({ value: { owner, data: { parsed: { type: 'mint', info: { decimals: 8, extensions } } } } });
  const T22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', info = async () => ({ symbol: 'TSLAx', name: 'Tesla xStock' });
  const q = await readQuote('Mint1', { rpc: mintAcct(T22, [{ extension: 'permanentDelegate' }]), info, badge: async () => true });
  assert.deepEqual([q.symbol, q.decimals, q.program], ['TSLAx', 8, T22]);
  await assert.rejects(readQuote('Mint1', { rpc: mintAcct(T22, [{ extension: 'permanentDelegate' }]), info, badge: async () => false }), /Meteora hasn’t approved TSLAx/);
  await assert.rejects(readQuote('Mint1', { rpc: async () => ({ value: null }), info }), /No token was found/);
  assert.equal((await readQuote(SOL_QUOTE.mint)).symbol, 'SOL');
});

test('pairing: the curve keeps its dollar start and graduation in the pairing token', () => {
  const sol = curveIn(null, { startSol: 33.3, endSol: 411, solUsd: 150 });
  assert.deepEqual([sol.start, sol.end, sol.usd], [33.3, 411, 150]);
  const t = curveIn({ mint: 'X', symbol: 'TSLAx' }, { startSol: 33.3, endSol: 411, solUsd: 150, quoteUsd: 361.58 });
  assert.deepEqual([t.start, t.end], [13.8, 171]);                       // $5K and pump.fun's graduation, in TSLAx
  assert.throws(() => curveIn({ mint: 'X', symbol: 'TSLAx' }, { startSol: 33.3, endSol: 411, solUsd: 150, quoteUsd: null }), /Couldn’t get TSLAx’s price from Jupiter or DexScreener just now/);
});

test('pairing: Meteora’s approved tokens are read from its token badges, named by Jupiter, stocks first', async () => {
  // the badge accounts: 168 bytes, TokenBadge's discriminator, the mint read from bytes 8–40
  const mints = ['Stock1', 'Plain1', 'Unknown1'].map(n => named(n).toBase58());
  let asked;
  const rpc = async (method, params) => { asked = { method, params }; return mints.map(m => ({ pubkey: 'b', account: { data: [Buffer.from(b58decode(m)).toString('base64'), 'base64'] } })); };
  assert.deepEqual(await badgedMints(rpc), mints);
  assert.equal(asked.method, 'getProgramAccounts');
  assert.deepEqual(asked.params[1].filters, [{ dataSize: 168 }, { memcmp: { offset: 0, bytes: b58encode(BADGE_DISC) } }]);
  assert.deepEqual(BADGE_DISC, crypto.createHash('sha256').update('account:TokenBadge').digest().subarray(0, 8));
  assert.equal(jupToken({ id: 'x', name: 'Apple (Ondo Tokenized)', tags: [] }).stock, true);
  assert.deepEqual(await search('x', async () => null), []);
});

test('pairing: pump.fun’s pair list is read from its quote-control account', () => {
  const m1 = named('pumpPair1'), m2 = named('pumpPair2'), buf = k => Buffer.from(b58decode(k.toBase58()));
  const u64le = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  const len = Buffer.alloc(4); len.writeUInt32LE(2);
  const acct = Buffer.concat([QC_DISC, Buffer.alloc(96), len, buf(m1), u64le(5), buf(m2), u64le(6)]);
  assert.deepEqual(decodeQuoteControl(acct), [m1.toBase58(), m2.toBase58()]);
  assert.equal(decodeQuoteControl(Buffer.concat([Buffer.alloc(8), acct.subarray(8)])), null);   // not that account
  assert.equal(decodeQuoteControl(acct.subarray(0, 150)), null);                                  // cut short
});

test('stats: fees in another pairing token count in SOL at today’s price; no price leaves the coin out', async () => {
  const coins = [{ mint: 'A' }, { mint: 'B', quote: { mint: 'TSLA', decimals: 8 } }, { mint: 'C', quote: { mint: 'NOPE', decimals: 6 } }];
  const r = await rates(coins, 150, async m => (m === 'TSLA' ? 300 : null));
  assert.deepEqual([...r.keys()], ['B']);
  assert.equal(asLamports('100000000', r.get('B')), '2000000000');      // 1 TSLAx at $300, SOL at $150 = 2 SOL
  assert.equal(asLamports('5', null), '5');
});

test('price: a token Jupiter’s price service leaves out is priced from its token list, like the launch page’s list', async () => {
  const real = globalThis.fetch;
  const M = 'VRTXmint11111111111111111111111111111111111';
  globalThis.fetch = async url => ({ ok: true, json: async () => (String(url).includes('/price/v3') ? {} : String(url).includes('tokens/v2/search') ? [{ id: M, usdPrice: 455.1 }] : { pairs: [] }) });
  try { assert.equal(await tokenUsd(M), 455.1); } finally { globalThis.fetch = real; }
});

test('admin: taking a coin’s holders’ share leaves Yours as it was and the bot nothing to pay from', () => {
  // the PUMP test coin: 1,642.0317 PUMP in reset's side, no block0 tax, nothing claimed yet (6 decimals)
  const before = ownerShare({ partnerNow: 1_642_031_700n, totalTrading: 2_648_438_226n, partnerClaimed: 0n, holdersPaid: 0n });
  const took = before.reserved;
  const after = ownerShare({ partnerNow: 1_642_031_700n - took, totalTrading: 2_648_438_226n, partnerClaimed: took, holdersPaid: took });
  assert.equal(after.reserved, 0n);                                   // the bot sees nothing left for holders
  assert.equal(after.yours, before.yours);                            // your share is untouched
});

test('pairing: a token needs a pool of its own — GILDx only sat in its own launch’s curve', async () => {
  const { unhealthy, assertHealthy, hasPool } = await import('../api/_lib/quote.js');
  const GILD = 'XsmAFboVqfDwGPgXfd7oCunvYAYSzzkuKE2BDRzwjGy', SOLM = 'So11111111111111111111111111111111111111112';
  const curveOnly = { pairs: [{ chainId: 'solana', dexId: 'meteoradbc', baseToken: { address: 'BLACKmint' }, quoteToken: { address: GILD } }] };
  assert.equal(hasPool(curveOnly, GILD), false);                                   // BLACK/GILDx doesn't count
  assert.equal(hasPool({ pairs: [{ chainId: 'solana', baseToken: { address: GILD }, quoteToken: { address: SOLM }, liquidity: { usd: 40 } }] }, GILD), true);   // tiny is fine
  assert.equal(hasPool({ pairs: [{ chainId: 'solana', baseToken: { address: SOLM }, quoteToken: { address: GILD } }] }, GILD), true);   // SOL/GILDx counts
  assert.match(unhealthy({ symbol: 'GILDx', usd: 342195.41 }, 171.65, false), /GILDx has no pool on Solana/);
  assert.match(unhealthy({ symbol: 'XYZx', usd: 342195.41 }, 171.65, true), /far from the real share price \(\$172\)/);
  assert.equal(unhealthy({ symbol: 'TSLAx', usd: 361.58 }, 355.2, true), '');
  const get = async url => (url.includes('dexscreener') ? curveOnly : url.includes('/price/v3') ? { [GILD]: { stockData: { price: 171.65 } } } : [{ id: GILD, usdPrice: 342195.41, liquidity: 6.57 }]);
  await assert.rejects(assertHealthy({ mint: GILD, symbol: 'GILDx' }, { get }), e => e.status === 400 && /no pool on Solana/.test(e.message));
  assert.equal(await assertHealthy({ mint: SOLM, symbol: 'SOL' }, { get }), undefined);
});

test('pairing: a failed pool lookup never blocks a token (FLOAT), but a definite "no pool" still does (GILDx)', async () => {
  const { poolStatus, assertHealthy } = await import('../api/_lib/quote.js');
  const FLOAT = 'Bv1a7cEj5aRnJQhMw4kRQqAFesMSd5LwcDnUzq52BMmr', GILD = 'XsmAFboVqfDwGPgXfd7oCunvYAYSzzkuKE2BDRzwjGy', SOLM = 'So11111111111111111111111111111111111111112';
  const floatDs = { pairs: [{ chainId: 'solana', dexId: 'raydium', baseToken: { address: FLOAT }, quoteToken: { address: SOLM }, liquidity: { usd: 191142.8 } }] };
  assert.equal(await poolStatus(FLOAT, async () => floatDs), true);
  // DexScreener rate-limited (getJson gives null), GeckoTerminal has its pool
  const gtPools = { data: [{ relationships: { base_token: { data: { id: `solana_${FLOAT}` } }, quote_token: { data: { id: `solana_${SOLM}` } } } }] };
  assert.equal(await poolStatus(FLOAT, async url => (url.includes('geckoterminal') ? gtPools : null)), true);
  // both down: don't know, so it isn't blocked
  assert.equal(await poolStatus(FLOAT, async () => null), null);
  await assertHealthy({ mint: FLOAT, symbol: 'FLOAT' }, { get: async url => (url.includes('/price/v3') ? {} : url.includes('tokens/v2/search') ? [{ id: FLOAT, usdPrice: 0.001, liquidity: 120990.27 }] : null) });
  // GILDx: both answered, and the only pair is a launch's curve using it
  const curveOnly = { pairs: [{ chainId: 'solana', dexId: 'meteoradbc', baseToken: { address: 'BLACKmint' }, quoteToken: { address: GILD } }] };
  assert.equal(await poolStatus(GILD, async url => (url.includes('geckoterminal') ? { data: [] } : curveOnly)), false);
});

test('pairing: real EURC has its pools; GeckoTerminal alone can never say "no pool"; the message names the address', async () => {
  const { poolStatus, unhealthy } = await import('../api/_lib/quote.js');
  const EURC = 'HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr', USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const ds = { pairs: [{ chainId: 'solana', dexId: 'orca', baseToken: { address: EURC }, quoteToken: { address: USDC }, liquidity: { usd: 418439.68 } }] };
  assert.equal(await poolStatus(EURC, async url => (url.includes('dexscreener') ? ds : null)), true);
  // DexScreener down, GeckoTerminal's answer shows nothing we can read: unknown, so not blocked
  assert.equal(await poolStatus(EURC, async url => (url.includes('geckoterminal') ? { data: [{ id: 'odd shape' }] } : null)), null);
  // a copycat ticker: the message says which token it is
  assert.match(unhealthy({ symbol: 'EURC', mint: 'HNgmdjQLmz9ntmxzugVy5rbz17ycUKVnbvCWJ4ae3UZd', usd: 0.0000041 }, null, false), /^EURC \(HNgm…3UZd\) has no pool on Solana/);
});


test('pairing: the list is pump.fun’s pairs and Float’s, and only those that work on a Meteora curve', async () => {
  const { FLOAT_PAIRS } = await import('../api/_lib/floatpairs.js');
  const T = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', T22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
  const SOLM = 'So11111111111111111111111111111111111111112', FARTCOIN = '9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump';
  const XS = FLOAT_PAIRS.xstock[0], SUN = FLOAT_PAIRS.sunrise[0], MEME = FLOAT_PAIRS.custom[0];
  assert.ok(FLOAT_PAIRS.crypto.includes(SOLM) && FLOAT_PAIRS.crypto.includes(FARTCOIN));
  const j = (id, symbol, name, o = {}) => ({ id, symbol, name, decimals: 6, tokenProgram: T, usdPrice: 1, mcap: 1e6, liquidity: 1e4, isVerified: true, tags: [], ...o });
  const verified = [
    j(SOLM, 'SOL', 'Wrapped SOL', { mcap: 35e9, tags: ['major'] }),
    j(FARTCOIN, 'FARTCOIN', 'Fartcoin', { mcap: 9e8 }),
    j(XS, 'ABCx', 'Abc xStock', { tokenProgram: T22, mcap: 5e7, tags: ['stocks'] }),            // Meteora badged
    j(SUN, 'TKO', 'TKO Group Holdings', { tokenProgram: T22, mcap: 4e7 }),                    // metadata only: pairs freely
    j(MEME, 'MEME', 'A meme', { mcap: 3e6, liquidity: 0 }),                                    // no liquidity: out
    j('BONKmint11111111111111111111111111111111111', 'BONK', 'Bonk', { mcap: 2e9 }),          // nobody lists it: out
    j('PUMPPAIR111111111111111111111111111111111', 'GOLDx', 'Gold xStock', { tokenProgram: T22, mcap: 6e7, tags: ['stocks'] }),   // pump.fun's, not badged, extensions: out
  ];
  const exts = async mints => new Map(mints.map(m => [m, m === SUN ? [{ extension: 'tokenMetadata' }] : [{ extension: 'permanentDelegate' }]]));
  const get = async url => (url.includes('tag?query=verified') ? verified : url.includes('/price/v3') ? {} : []);
  const v = await pairs({ badges: async () => [XS], pump: async () => ['PUMPPAIR111111111111111111111111111111111', XS], get, exts, now: 5 + 40 * 60_000 });
  assert.deepEqual(v.tokens.map(t => [t.symbol, t.kind]), [['SOL', 'crypto'], ['FARTCOIN', 'crypto'], ['ABCx', 'stock'], ['TKO', 'stock']]);
  assert.deepEqual(v.pump, { listed: 2, here: 1 });
  assert.equal(v.float.listed, Object.values(FLOAT_PAIRS).reduce((n, l) => n + l.length, 0));
  assert.equal(v.float.here, 4);
});

test('price: an empty lookup is tried once more, so a busy API doesn’t read as "no price"', async () => {
  const real = globalThis.fetch;
  const M = 'RetryMint1111111111111111111111111111111111';
  let calls = 0;
  globalThis.fetch = async url => { calls++; return calls <= 3 ? { ok: false, json: async () => ({}) } : { ok: true, json: async () => (String(url).includes('/price/v3') ? { [M]: { usdPrice: 2.5 } } : {}) }; };
  try { assert.equal(await tokenUsd(M), 2.5); } finally { globalThis.fetch = real; }
});

test('pairing: an empty list (lookups failed) is never kept; the last good one is served and the next call rebuilds', async () => {
  const T = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', SOLM = 'So11111111111111111111111111111111111111112';
  const sol = [{ id: SOLM, symbol: 'SOL', name: 'Wrapped SOL', decimals: 9, tokenProgram: T, usdPrice: 60, mcap: 35e9, liquidity: 7e8, isVerified: true, tags: ['major'] }];
  const base = 9e12, ok = async url => (url.includes('tag?query=verified') ? sol : url.includes('/price/v3') ? {} : []), down = async () => null;
  const deps = { badges: async () => [], pump: async () => [], exts: async () => new Map() };
  const good = await pairs({ ...deps, get: ok, now: base });
  assert.equal(good.tokens.length, 1);
  const during = await pairs({ ...deps, get: down, now: base + 11 * 60_000 });      // cache expired, Jupiter down
  assert.equal(during.tokens.length, 1);                                            // the last good list, not an empty one
  let asked = 0;
  await pairs({ ...deps, get: async u => { asked++; return ok(u); }, now: base + 11 * 60_000 + 1000 });
  assert.ok(asked > 0);                                                             // and the failure wasn't kept: it built again
});

test('pairing: the checkmark is xStocks, Backpack stocks, and pump.fun’s or Float’s pairs only', async () => {
  const listed = await listedMints({ pump: async () => ['PumpListed11111111111111111111111111111111'], now: 1 });
  const j = (id, name, tags = []) => jupToken({ id, symbol: 'X', name, tags, isVerified: true });
  assert.equal(checked(j('a', 'Tesla xStock', ['stocks']), listed), true);
  assert.equal(checked(j('b', 'Circle Internet Group - Backpack Securities'), listed), true);
  assert.equal(checked(j('PumpListed11111111111111111111111111111111', 'Some coin'), listed), true);
  assert.equal(checked(j('HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr', 'EURC'), listed), true);         // on Float's list
  assert.equal(checked(j('c', 'Verified on Jupiter only'), listed), false);
  assert.equal(checked(j('d', 'Apple (Ondo Tokenized)', ['stocks']), listed), false);                     // a stock, but not xStock or Backpack
});

/* ---------- spare RPC links, the proposal deposit, and starting over ---------- */
import { rpcFetch, spent, maskRpc, rpcSlots, rpcLinks } from '../api/_lib/env.js';
import { depositLamports } from '../api/_lib/deposit.js';
import { clearRegistry } from '../api/_lib/store.js';

test('rpc: a link out of credits or rate limited is skipped and rests; the next one answers', async () => {
  const A = 'https://a.example/?api-key=AAAA1111', B = 'https://b.example/?api-key=BBBB2222', C = 'https://c.example/?api-key=CCCC3333';
  const asked = [];
  const answer = { [A]: [429, '{}'], [B]: [200, '{"jsonrpc":"2.0","id":1,"error":{"code":-32429,"message":"max usage reached"}}'], [C]: [200, '{"jsonrpc":"2.0","id":1,"result":42}'] };
  const fetchImpl = async url => { asked.push(url); const [status, text] = answer[url]; return { status, text: async () => text }; };
  const r = await rpcFetch('{}', { fetchImpl, links: [A, B, C] });
  assert.equal((await r.json()).result, 42);
  assert.deepEqual(asked, [A, B, C]);
  asked.length = 0;
  await rpcFetch('{}', { fetchImpl, links: [A, B, C] });
  assert.deepEqual(asked, [C], 'the two spent links rest, so the next call goes straight to the working one');
  assert.equal(spent(401, ''), 600_000);
  assert.equal(spent(200, '{"result":1}'), 0);
});

test('rpc: the panel never shows a key, and RPC_URL_2 … 9 are read in order', () => {
  const key = 'abcd-1234-secret-key-wxyz';
  const m = maskRpc(`https://mainnet.helius-rpc.com/?api-key=${key}`);
  assert.equal(m, 'mainnet.helius-rpc.com …wxyz');
  assert.ok(!m.includes('secret'));
  assert.equal(maskRpc('https://solana-rpc.publicnode.com'), 'solana-rpc.publicnode.com');
  const env = { RPC_URL: 'https://one.example', RPC_URL_3: 'https://three.example', RPC_URL_9: 'nope', RPC_URL_4: 'https://one.example' };
  const slots = rpcSlots(env);
  assert.equal(slots.length, 9);
  assert.equal(slots[8].set && slots[8].url, '');                       // set, but not a link
  assert.deepEqual(rpcLinks(env), ['https://one.example', 'https://three.example']);
  assert.deepEqual(rpcLinks({}), ['https://solana-rpc.publicnode.com']);
});

test('the proposal deposit: set in the panel, 0.001 to 1000 SOL, else 3.5', () => {
  assert.equal(depositLamports({ depositSol: 0.01 }), 10_000_000n);
  assert.equal(depositLamports({}), DEPOSIT_LAMPORTS);
  assert.equal(depositLamports({ depositSol: 0 }), DEPOSIT_LAMPORTS);
  assert.equal(depositLamports({ depositSol: 5000 }), DEPOSIT_LAMPORTS);
  const env = { open: false, allowed: [], houseMint: '' };
  assert.equal(merge({ depositSol: 0.5 }, env).depositSol, 0.5);
  assert.equal(merge({ depositSol: 'x' }, env).depositSol, 3.5);
  assert.equal(merge({ houseDev: 'not an address' }, env).houseDev, '');
  assert.equal(merge({ houseDev: '8LnWY3AaTEAcGELfptjfXf6yfxpXRDsz7jtawr8N1sKA' }, env).houseDev, '8LnWY3AaTEAcGELfptjfXf6yfxpXRDsz7jtawr8N1sKA');
  assert.equal(merge({ resetAt: 123 }, env).resetAt, 123);
  assert.equal(merge({}, env).resetAt, 0);
});

test('start over: reg/ is moved to backups/ in one commit, settings stay', async () => {
  const real = globalThis.fetch, posted = [], was = { t: process.env.GITHUB_TOKEN, r: process.env.GITHUB_REPO };
  process.env.GITHUB_TOKEN = 't'; process.env.GITHUB_REPO = 'me/site';
  const files = ['index.json', 'settings.json', 'configs.json', 'coins/M1.json', 'props/M1.json'];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url).replace('https://api.github.com/repos/me/site', ''), body = opts.body ? JSON.parse(opts.body) : null;
    const ok = j => ({ ok: true, status: 200, json: async () => j });
    if (u === '/git/ref/heads/meta') return ok({ object: { sha: 'head1' } });
    if (u === '/git/commits/head1') return ok({ tree: { sha: 'root1' } });
    if (u === '/git/trees/root1') return ok({ tree: [{ path: 'coins', type: 'tree', sha: 'c' }, { path: 'reg', type: 'tree', sha: 'reg1' }] });
    if (u === '/git/trees/reg1?recursive=1') return ok({ truncated: false, tree: [{ path: 'coins', type: 'tree', sha: 'x' }, ...files.map(p => ({ path: p, type: 'blob', mode: '100644', sha: `s-${p}` }))] });
    if (u === '/git/trees' && opts.method === 'POST') { posted.push(body); return ok({ sha: 'tree2' }); }
    if (u === '/git/commits' && opts.method === 'POST') { assert.deepEqual(body.parents, ['head1']); return ok({ sha: 'commit2' }); }
    if (u === '/git/refs/heads/meta' && opts.method === 'PATCH') { assert.equal(body.sha, 'commit2'); assert.equal(body.force, false); return ok({}); }
    throw new Error(`unexpected ${opts.method || 'GET'} ${u}`);
  };
  try {
    const r = await clearRegistry({ keep: ['reg/settings.json'], stamp: 'T' });
    assert.equal(r.removed, 4);
    assert.equal(r.backup, 'backups/T');
    const t = posted[0];
    assert.equal(t.base_tree, 'root1');
    assert.ok(!t.tree.some(e => e.path.includes('settings.json')), 'settings are left alone');
    assert.ok(t.tree.some(e => e.path === 'reg/index.json' && e.sha === null), 'the coin list goes');
    assert.ok(t.tree.some(e => e.path === 'backups/T/reg/coins/M1.json' && e.sha === 's-coins/M1.json'), 'a copy is kept');
    assert.ok(!t.tree.some(e => e.path.startsWith('coins/')), 'pictures stay');
  } finally {
    globalThis.fetch = real;
    for (const [k, v] of [['GITHUB_TOKEN', was.t], ['GITHUB_REPO', was.r]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

/* ---------- the hand-over to the dev happens even if the launch tab closes ---------- */
import { finishPending } from '../api/_lib/handover.js';

test('hand-over: pending launches are finished by the bot; ones that never landed are dropped later', async () => {
  const now = 10_000_000;
  const pending = {
    LANDED: { t: { mint: 'LANDED', symbol: 'A', pool: 'P1' }, at: now - 60_000 },
    FRESH: { t: { mint: 'FRESH', symbol: 'B', pool: 'P2' }, at: now - 5_000 },                    // the launch tab is still on it
    GONE: { t: { mint: 'GONE', symbol: 'C', pool: 'P3' }, at: now - 30 * 60_000 },               // the wallet popup was closed
    SLOW: { t: { mint: 'SLOW', symbol: 'D', pool: 'P4' }, at: now - 30 * 60_000 },               // landed, but the RPC isn't answering
    EARLY: { t: { mint: 'EARLY', symbol: 'E', pool: 'P5' }, at: now - 60_000 },                  // not on-chain yet
  };
  const dropped = [], finished = [];
  const S = { L: { w3: { PublicKey: class { constructor(s) { this.s = s; } } } },
    conn: () => ({ getAccountInfo: async pk => (pk.s === 'P3' ? null : pk.s === 'P4' ? Promise.reject(new Error('rpc down')) : {}) }) };
  const notLanded = () => Object.assign(new Error('The launch hasn’t landed yet.'), { status: 425, code: 'not_landed' });
  const r = await finishPending(S, {
    now, read: async () => pending, drop: async m => dropped.push(m),
    finish: async (_S, t) => { if (t.mint === 'LANDED') { finished.push(t.mint); return { coin: {} }; } throw notLanded(); },
  });
  assert.deepEqual(finished, ['LANDED']);
  assert.deepEqual(dropped.sort(), ['GONE', 'LANDED']);
  assert.deepEqual(r, { done: 1, waiting: 3, dropped: 1 });
});

/* ---------- $RESET's creator fees, claimed by its deployer ---------- */
import { houseFees, claimHouseCreator } from '../api/_lib/house.js';

function fakeHouse({ creator, creatorFee = 5_000_000n, quote = 'So11111111111111111111111111111111111111112', deployer = 'DEPLOY' } = {}) {
  const sent = [];
  class PK { constructor(s) { this.s = String(s); } toBase58() { return this.s; } }
  const big = v => ({ toString: () => String(v) });
  const S = {
    L: { w3: { PublicKey: PK, Transaction: class { constructor() { this.ix = []; } add(...x) { this.ix.push(...x); return this; } sign() { this.signed = true; } },
      ComputeBudgetProgram: { setComputeUnitLimit: () => ({ programId: new PK('ComputeBudget111111111111111111111111111111') }), setComputeUnitPrice: () => ({ programId: new PK('ComputeBudget111111111111111111111111111111') }) } },
      BN: class { constructor(v) { this.v = v; } } },
    client: () => ({
      state: {
        getPoolByBaseMint: async m => (m.s === 'RESETMINT' ? { publicKey: new PK('HOUSEPOOL'), account: {} } : null),
        getPool: async p => ({ config: new PK('CFG'), creator: new PK(creator || deployer), creatorQuoteFee: big(creatorFee), partnerQuoteFee: big(7), metrics: { totalTradingQuoteFee: big(80_000_000n) } }),
        getPoolConfig: async () => ({ quoteMint: new PK(quote) }),
      },
      creator: { claimCreatorTradingFee: async a => { sent.push(a); return { instructions: [{ programId: new PK('dbc') }] }; } },
    }),
    deployer: () => (deployer ? { publicKey: new PK(deployer) } : null),
    conn: () => ({ getLatestBlockhash: async () => ({ blockhash: 'b', lastValidBlockHeight: 1 }) }),
    sendAndConfirm: async () => 'SIG',
  };
  return { S, sent };
}

test('$RESET launched somewhere else: its pool is found by CA, and lifetime revenue is every fee it made', async () => {
  const { S } = fakeHouse();
  const h = await houseFees(S, 'RESETMINT', []);
  assert.equal(h.pool, 'HOUSEPOOL');
  assert.equal(h.trading, '80000000');
  assert.equal(h.sol, true);
  assert.equal(await houseFees(S, 'NOPOOL', []), null);
});

test('$RESET creator fees: claimed by the deployer into its own wallet, and only by it', async () => {
  const ok = fakeHouse();
  const r = await claimHouseCreator(ok.S, 'RESETMINT', []);
  assert.deepEqual(r, { sig: 'SIG', lamports: '5000000' });
  assert.equal(ok.sent[0].receiver.toBase58(), 'DEPLOY');
  assert.equal(ok.sent[0].creator.toBase58(), 'DEPLOY');
  await assert.rejects(claimHouseCreator(fakeHouse({ creator: 'SOMEONEELSE' }).S, 'RESETMINT', []), /creator is SOMEONEELSE/);
  await assert.rejects(claimHouseCreator(fakeHouse({ deployer: null }).S, 'RESETMINT', []), /RESET_DEPLOY_KEY/);
  await assert.rejects(claimHouseCreator(fakeHouse({ creatorFee: 0n }).S, 'RESETMINT', []), /Nothing to claim/);
  await assert.rejects(claimHouseCreator(fakeHouse({ quote: 'USDCmint' }).S, 'RESETMINT', []), /isn’t paired with SOL/);
});

/* ---------- the launch is test-run before the wallet is asked, and its info link is short ---------- */
import { dryRun, whyFailed, unitsFor } from '../api/_lib/dryrun.js';
import { infoPrefix, INFO_ID } from '../api/_lib/store.js';

test('dry run: a launch that passes gets room for the wallet’s own checks; one that would fail says why', async () => {
  const calls = [];
  const good = await dryRun('TX', { rpc: async (m, p) => { calls.push([m, p]); return { value: { err: null, unitsConsumed: 231_456, logs: [] } }; } });
  assert.deepEqual(good, { ok: true, units: 231_456 });
  assert.equal(calls[0][0], 'simulateTransaction');
  assert.equal(calls[0][1][1].sigVerify, false);                    // nobody has signed yet
  assert.equal(unitsFor(good, true), 440_000);                      // what it used, rounded up, plus 200,000
  assert.equal(unitsFor(null, true), 600_000);                      // no test run: fixed limits
  assert.equal(unitsFor(null, false), 300_000);
  assert.equal(unitsFor({ ok: true, units: 5_000_000 }, true), 1_200_000);

  // a failure only counts if it's still failing a moment later (the RPC can be a beat behind a swap that just landed)
  let n = 0;
  const late = await dryRun('TX', { sleep: async () => {}, rpc: async () => (++n < 3 ? { value: { err: { InstructionError: [4, { Custom: 1 }] }, logs: ['Program log: Error: insufficient funds'] } } : { value: { err: null, unitsConsumed: 1000 } }) });
  assert.equal(late.ok, true);
  const bad = await dryRun('TX', { sleep: async () => {}, rpc: async () => ({ value: { err: { InstructionError: [7, { Custom: 6005 }] }, logs: ['Program log: AnchorError occurred. Error Code: ExceededSlippage. Error Number: 6005. Error Message: Exceeded slippage tolerance.'] } }) });
  assert.deepEqual([bad.ok, bad.reason], [false, 'Exceeded slippage tolerance']);
  assert.equal(whyFailed({ x: 1 }, ['Transfer: insufficient lamports 5, need 9']), 'your wallet doesn’t have enough SOL for it');

  // the RPC not answering is not a failed launch
  assert.equal(await dryRun('TX', { rpc: async () => { throw new Error('down'); } }), null);
});

test('the info link written on-chain is short on Vercel, and the long jsDelivr one anywhere else', () => {
  const was = { ...process.env };
  try {
    delete process.env.PUBLIC_API_URL; delete process.env.VERCEL_PROJECT_PRODUCTION_URL; delete process.env.VERCEL;
    assert.equal(infoPrefix({ headers: { host: 'localhost:3000' } }), '');
    process.env.VERCEL = '1';
    assert.equal(infoPrefix({ headers: { host: 'reset-delta-bay.vercel.app' } }), 'https://reset-delta-bay.vercel.app/api/meta?i=');
    process.env.VERCEL_PROJECT_PRODUCTION_URL = 'reset-delta-bay.vercel.app';
    assert.equal(infoPrefix({ headers: { host: 'reset-abc123-preview.vercel.app' } }), 'https://reset-delta-bay.vercel.app/api/meta?i=');
    const uri = infoPrefix({}) + 'mit0abcd1f2e';
    assert.equal(uri.length, 58);                                   // the pinned jsDelivr link was about 122
    assert.ok(INFO_ID.test('mit0abcd1f2e') && !INFO_ID.test('../x') && !INFO_ID.test('a?b=c'));
  } finally {
    for (const k of ['PUBLIC_API_URL', 'VERCEL_PROJECT_PRODUCTION_URL', 'VERCEL']) { if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k]; }
  }
});

/* ---------- sending: every link at once; "expired" only when it truly didn't land ---------- */
import { rpcBroadcast, rpcAny } from '../api/_lib/env.js';
import { waitFor } from '../js/sol.js';

test('a send goes out through every RPC link (and the public one); the first that takes it answers', async () => {
  const A = 'https://sa.example/?k=1', B = 'https://sb.example/?k=2', hit = [];
  const fetchImpl = async (url, o) => {
    hit.push(url);
    if (url === A) return { status: 429, text: async () => '{}' };                 // out of credits
    if (url === B) { await new Promise(r => setTimeout(r, 30)); return { status: 200, ok: true, text: async () => '{"jsonrpc":"2.0","id":1,"result":"SIG"}' }; }
    return { status: 200, ok: true, text: async () => '{"jsonrpc":"2.0","id":1,"result":"SIG"}' };
  };
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sendTransaction', params: ['x'] });
  const r = await rpcBroadcast(body, { fetchImpl, links: [A, B] });
  assert.equal((await r.json()).result, 'SIG');
  assert.ok(hit.includes(A) && hit.includes(B) && hit.includes('https://solana-rpc.publicnode.com'), 'all three were sent to');

  // a refusal everywhere (the RPC's own test run failed) is passed on, not swallowed
  const refuse = async () => ({ status: 200, ok: true, text: async () => '{"jsonrpc":"2.0","id":1,"error":{"code":-32002,"message":"Transaction simulation failed"}}' });
  const rr = await rpcBroadcast(body, { fetchImpl: refuse, links: ['https://sc.example/?k=3'] });
  assert.match((await rr.json()).error.message, /simulation failed/);

  // anything else still goes to one link
  const one = [];
  await rpcAny(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSlot' }), { links: ['https://sd.example/?k=4', 'https://se.example/?k=5'], fetchImpl: async u => { one.push(u); return { status: 200, ok: true, text: async () => '{"result":1}' }; } });
  assert.equal(one.length, 1);
});

test('waiting for a transaction: resends every 2 seconds, and one that lands at the very end isn’t called expired', async () => {
  const realTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn) => realTimeout(fn, 0);                     // no real waiting in the test
  try {
    // lands only on the last look after its blockhash ran out
    let looks = 0, sends = 0, histLooks = 0;
    const conn = {
      getSignatureStatuses: async (_s, o) => { looks++; if (o && o.searchTransactionHistory) histLooks++; return { value: [histLooks >= 2 ? { confirmationStatus: 'confirmed' } : null] }; },
      getBlockHeight: async () => (looks >= 3 ? 200 : 100),
      sendRawTransaction: async () => { sends++; },
    };
    await waitFor(conn, 'SIG', 'RAW', 150);
    assert.equal(histLooks, 2);
    assert.ok(sends >= 2, 'resent while waiting');

    // never lands: expired, marked so the launch page can ask once more
    const never = { getSignatureStatuses: async () => ({ value: [null] }), getBlockHeight: async () => 999, sendRawTransaction: async () => {} };
    await assert.rejects(waitFor(never, 'SIG', 'RAW', 150), e => e.expired === true && /expired/.test(e.message));
  } finally { globalThis.setTimeout = realTimeout; }
});
