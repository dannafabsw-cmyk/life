/* The holder payout bot. tick() runs every 10 minutes:
   1. Settle anything in flight from earlier ticks (a payout batch or a claim): landed, failed, or, once it can no
      longer land, put back. Nothing is ever sent twice: a batch is only retried after Solana has said it isn't there
      and its blockhash has expired, so the original can never land later.
   2. If payouts are on (or in test), go through every coin. Nothing is read for a coin until its payout is due,
      once an hour; then, if it traded in the last 48 hours or still has money waiting, read who holds it, and again
      3 minutes later (TIMING.holdMs). Each wallet counts the smaller of the two: only what it held for 3 minutes or
      more earns, so a buy sold within 3 minutes gets nothing and its share goes to the others. A wallet gets in once
      it holds $20 or more at a payout, then keeps counting with whatever it holds, even under $20, until it sells out.
   3. Run its round: in test, only work out what would be paid; when on, claim the holders'
      part from the pool to the payout wallet, share it out, and send it in wrapped SOL to every wallet owed $3 or
      more, up to 18 wallets per transaction (fewer when wSOL accounts have to be opened). A coin paired with another
      token (a stock, USDC, anything) is paid the same way in that token, as on Float.
   4. Deposits that went to a coin's holders under an earlier proposal rule (reg/bonus.json, sent to the payout wallet
      by api/_lib/deposit.js; proposals now always refund) are added to that coin's holders' pot, once each. For a coin paired with another token, the SOL is first swapped into that
      token through Jupiter (only when payouts are on), and what the swap gave is what's added.
   Every money move is written to the coin's record before it's sent (state.js), and the payout wallet's balance is
   checked against what the records say it holds before anything is paid out of it. */
import { PAYOUT, PAYOUT_TOKEN, minTokensFor, lamportsFor, unitsFor, allocate, eligible, payable, makeBatches } from './math.js';
import { readHolders, walletsOnly, complete, TOKEN_PROGRAM } from './holders.js';
import { ownerShare, buildPartnerClaim, ataOf, openAtaIx, WSOL } from '../api/_lib/core.js';
import { notRecorded } from './ledger.js';
import { b58encode } from '../api/_lib/env.js';

export const TIMING = { tickMs: 10 * 60_000, roundMs: 60 * 60_000, slackMs: 90_000, holdMs: 3 * 60_000, activeMs: 48 * 3600_000, confirmTries: 20, confirmEveryMs: 3_000, expiryMargin: 30 };
export const CLAIM_MIN = 1_000_000n;            // claim holders' money from a pool once 0.001 SOL or more is waiting
const KEEP_ROUNDS = 48, PRIORITY = 100_000;      // micro-lamports per compute unit, for claims
const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', TX_MAX = 1232;

const str = v => (v == null ? '0' : v.toString());
const sum = (xs, f) => xs.reduce((a, x) => a + f(x), 0n);

export function makeBot(d) {
  const { S, rpc, reset, payer, settings, readIndex, block0Of, ledger, publish, store, coinUsd, solUsd, treasury = '' } = d;
  const tokenUsd = d.tokenUsd || (m => (m === WSOL ? solUsd() : Promise.resolve(null)));
  const readBonus = d.readBonus || (async () => ({}));
  const jsonOf = async r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };
  const jup = d.jup || {
    quote: (out, lamports) => fetch(`https://lite-api.jup.ag/swap/v1/quote?inputMint=${WSOL}&outputMint=${out}&amount=${lamports}&slippageBps=100&restrictIntermediateTokens=true`).then(jsonOf),
    swap: (quoteResponse, user) => fetch('https://lite-api.jup.ag/swap/v1/swap', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ quoteResponse, userPublicKey: user, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, prioritizationFeeLamports: 'auto' }) }).then(jsonOf),
  };
  const now = d.now || Date.now, log = d.log || console.log, sleep = d.sleep || (ms => new Promise(r => setTimeout(r, ms)));
  const { w3 } = S.L;
  const conn = S.conn(), client = S.client();
  const payerAddr = payer.publicKey.toBase58(), resetAddr = reset.publicKey.toBase58();
  const status = { at: 0, mode: 'off', wallet: payerAddr, walletLamports: null, books: '0', error: '', lastPublish: 0, lastRoundAt: 0 };
  const isWallet = w => { try { return w3.PublicKey.isOnCurve(new w3.PublicKey(w).toBytes()); } catch { return false; } };

  async function poolOf(meta) {
    const r = await client.state.getPool(new w3.PublicKey(meta.pool));
    const ps = r && (r.poolState || r);
    if (!ps) throw new Error('The pool wasn’t found.');
    return { partnerNow: BigInt(ps.partnerQuoteFee.toString()), totalTrading: BigInt(ps.metrics ? ps.metrics.totalTradingQuoteFee.toString() : 0) };
  }
  /* ---------- wrapped SOL ---------- */
  const TOKEN = new w3.PublicKey(TOKEN_PROGRAM), ATA = new w3.PublicKey(ATA_PROGRAM), WSOL_MINT = new w3.PublicKey(WSOL);
  const wsolOf = w => ataOf(S.L, new w3.PublicKey(w), WSOL_MINT);
  const payerWsol = wsolOf(payerAddr);
  const acct = (pubkey, isWritable, isSigner = false) => ({ pubkey, isSigner, isWritable });
  const u64 = (tag, v) => { const b = Buffer.alloc(9); b[0] = tag; b.writeBigUInt64LE(BigInt(v), 1); return b; };
  const ix = {
    transfer: (to, amount) => new w3.TransactionInstruction({ programId: TOKEN, data: u64(3, amount),                    // Token: Transfer
      keys: [acct(payerWsol, true), acct(to, true), acct(payer.publicKey, false, true)] }),
    sync: () => new w3.TransactionInstruction({ programId: TOKEN, data: Buffer.from([17]), keys: [acct(payerWsol, true)] }),   // Token: SyncNative
    open: (owner, ata) => new w3.TransactionInstruction({ programId: ATA, data: Buffer.from([1]),                        // create it if it isn't there
      keys: [acct(payer.publicKey, true, true), acct(ata, true), acct(owner, false), acct(WSOL_MINT, false), acct(w3.SystemProgram.programId, false), acct(TOKEN, false)] }),
  };
  /* which of these wallets already have a wSOL account */
  async function withWsol(ws) {
    const have = new Set();
    for (let i = 0; i < ws.length; i += 100) {
      const part = ws.slice(i, i + 100);
      const r = await rpc('getMultipleAccounts', [part.map(w => wsolOf(w).toBase58()), { encoding: 'base64', dataSlice: { offset: 0, length: 0 }, commitment: 'confirmed' }]);
      part.forEach((w, j) => { if (r.value[j]) have.add(w); });
    }
    return have;
  }
  /* Solana's deposits: for a token account (165 bytes), and the least an ordinary wallet can hold */
  async function deposits() {
    const [token, wallet] = await Promise.all([conn.getMinimumBalanceForRentExemption(165, 'confirmed'), conn.getMinimumBalanceForRentExemption(0, 'confirmed')]);
    return { token: BigInt(token), wallet: BigInt(wallet) };
  }
  /* the payout wallet's own wSOL account, opened once (paid from the SOL you put in the wallet, not holders' money) */
  let payerWsolReady = false;
  async function ensurePayerWsol() {
    if (payerWsolReady) return;
    if (await conn.getAccountInfo(payerWsol, 'confirmed')) { payerWsolReady = true; return; }
    const tx = new w3.Transaction().add(ix.open(payer.publicKey, payerWsol));
    const { blockhash } = await conn.getLatestBlockhash('confirmed');
    tx.feePayer = payer.publicKey; tx.recentBlockhash = blockhash; tx.sign(payer);
    const sig = b58encode(tx.signature);
    await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 5 });
    for (let i = 0; i < TIMING.confirmTries; i++) {
      const [st] = await statuses([sig]);
      if (landedOk(st)) { payerWsolReady = true; return; }
      if (st && st.err) break;
      await sleep(TIMING.confirmEveryMs);
    }
    throw new Error('The payout wallet’s wSOL account isn’t open yet, so nothing was paid. It’s tried again next round.');
  }
  /* what the payout wallet should hold for holders: owed, waiting in pots, claimed but not shared yet, and in flight.
     books(): in SOL, for SOL-paired coins. booksFor(mint): in a pairing token's units, for the coins paired with it. */
  const held = c => sum([...c.owed.values()], v => v) + (c.pot > 0n ? c.pot : 0n) + BigInt(c.newMoney || 0) + sum(c.inflight, b => b.gross);
  const isTok = c => !!(c.quote && c.quote.mint && c.quote.mint !== WSOL);
  const books = () => sum(store.all().filter(c => !isTok(c)), held);
  const booksFor = mint => sum(store.all().filter(c => isTok(c) && c.quote.mint === mint), held);

  /* ---------- another pairing token ---------- */
  const pk = a => new w3.PublicKey(a);
  const ataFor = (owner, q) => ataOf(S.L, pk(owner), pk(q.mint), q.program);
  const transferChecked = (q, to, amount) => {
    const data = Buffer.alloc(10); data[0] = 12; data.writeBigUInt64LE(BigInt(amount), 1); data[9] = q.decimals;    // Token: TransferChecked
    return new w3.TransactionInstruction({ programId: pk(q.program), data,
      keys: [acct(ataFor(payerAddr, q), true), acct(pk(q.mint), false), acct(to, true), acct(payer.publicKey, false, true)] });
  };
  /* which of these wallets already have an account for this token */
  async function withAccounts(ws, q) {
    const have = new Set();
    for (let i = 0; i < ws.length; i += 100) {
      const part = ws.slice(i, i + 100);
      const r = await rpc('getMultipleAccounts', [part.map(w => ataFor(w, q).toBase58()), { encoding: 'base64', dataSlice: { offset: 0, length: 0 }, commitment: 'confirmed' }]);
      part.forEach((w, j) => { if (r.value[j]) have.add(w); });
    }
    return have;
  }
  /* how much of the token the payout wallet holds (0 if its account isn't open) */
  async function tokenHeld(q) {
    const r = await rpc('getTokenAccountBalance', [ataFor(payerAddr, q).toBase58(), { commitment: 'confirmed' }]).catch(() => null);
    return r && r.value ? BigInt(r.value.amount) : 0n;
  }

  /* ---------- settling what's in flight ---------- */
  async function statuses(sigs) {
    const out = [];
    for (let i = 0; i < sigs.length; i += 200) out.push(...(await rpc('getSignatureStatuses', [sigs.slice(i, i + 200), { searchTransactionHistory: true }])).value);
    return out;
  }
  const landedOk = s => s && !s.err && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized');
  async function settle(c) {
    let changed = false;
    if (c.inflight.length) {
      const [height, st] = await Promise.all([rpc('getBlockHeight', [{ commitment: 'confirmed' }]), statuses(c.inflight.map(b => b.sig))]);
      const keep = [];
      c.inflight.forEach((b, i) => {
        const s = st[i];
        const back = () => { for (const it of b.items) c.owed.set(it.w, (c.owed.get(it.w) || 0n) + it.gross); };
        if (landedOk(s)) {
          c.paid += b.gross - b.fee; c.fees += b.fee; changed = true;
          const r = c.rounds.find(x => x.at === b.round);
          if (r) { r.sent = str(BigInt(r.sent || 0) + b.gross - b.fee); r.paidWallets = (r.paidWallets || 0) + b.items.length; r.sigs = [...(r.sigs || []), b.sig].slice(0, 25); }
        } else if (s && s.err) {           // landed but failed: nobody was paid; its network fee comes out of the pot
          back(); c.pot -= b.fee; c.fees += b.fee; changed = true;
        } else if (!s && height > b.lastValidBlockHeight + TIMING.expiryMargin) {
          back(); changed = true;          // never landed and now never can: those wallets are owed it again
        } else keep.push(b);
      });
      c.inflight = keep;
    }
    if (c.pendingClaim) {
      const p = c.pendingClaim;
      const [height, [s]] = await Promise.all([rpc('getBlockHeight', [{ commitment: 'confirmed' }]), statuses([p.sig])]);
      if (landedOk(s)) { c.claimed += BigInt(p.amount); c.ledgerPending.push({ sig: p.sig, amount: p.amount }); c.pendingClaim = null; c.newMoney = str(BigInt(c.newMoney || 0) + BigInt(p.amount)); changed = true; }
      else if ((s && s.err) || (!s && height > p.lastValidBlockHeight + TIMING.expiryMargin)) { c.pendingClaim = null; changed = true; }
    }
    return changed;
  }
  /* every coin's landed claims, written to the shared record in one go; each is added once, by its signature */
  async function syncLedger() {
    const due = store.all().filter(c => c.ledgerPending.length);
    if (!due.length) return;
    await ledger.record(due.flatMap(c => c.ledgerPending.map(x => ({ mint: c.mint, symbol: c.symbol, sig: x.sig, amount: x.amount }))));
    for (const c of due) { c.ledgerPending = []; await store.save(c); }
  }

  /* ---------- claiming the holders' part ---------- */
  async function claim(c, meta, amount) {
    const fresh = await poolOf(meta);                               // read again just before: never ask for more than the pool holds
    if (fresh.partnerNow < amount) amount = fresh.partnerNow;
    if (amount < CLAIM_MIN) return false;
    const { tx, lastValidBlockHeight } = await buildPartnerClaim(S.L, { conn, client, authority: reset.publicKey, treasury: payer.publicKey, pool: new w3.PublicKey(meta.pool), baseMint: new w3.PublicKey(meta.mint), lamports: amount, quote: isTok(c) ? c.quote : null, microLamports: PRIORITY });
    tx.sign(reset);
    const sig = b58encode(tx.signature);
    c.pendingClaim = { sig, amount: str(amount), lastValidBlockHeight }; c.lastClaimSig = sig;
    await store.save(c);                                           // written down before it's sent
    await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 5 })
      .catch(async e => { if (/simulation failed|preflight/i.test(String(e && e.message))) { c.pendingClaim = null; await store.save(c); } throw e; });
    for (let i = 0; i < TIMING.confirmTries && c.pendingClaim; i++) { await sleep(TIMING.confirmEveryMs); if (await settle(c)) await store.save(c); }
    return !c.pendingClaim;                                         // false: still settling, it's picked up next tick
  }

  /* ---------- paying out ---------- */
  /* Each transaction wraps exactly what it sends (SOL into the payout wallet's wSOL account, then SyncNative), opens
     wSOL accounts where needed, and pays every wallet in it. All of that happens together or not at all. */
  async function payOut(c, batches, round) {
    let bh = null;
    for (const b of batches) {
      if (!bh || Date.now() - bh.at > 45_000) bh = { ...(await conn.getLatestBlockhash('confirmed')), at: Date.now() };   // one blockhash for a run of sends
      const tx = new w3.Transaction().add(
        w3.ComputeBudgetProgram.setComputeUnitLimit({ units: b.cu }), w3.ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PAYOUT.microLamports }),
        w3.SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: payerWsol, lamports: Number(b.wrap) }), ix.sync());
      for (const it of b.items) {
        const to = wsolOf(it.w);
        if (it.open) tx.add(ix.open(new w3.PublicKey(it.w), to));
        tx.add(ix.transfer(to, it.net));
      }
      tx.feePayer = payer.publicKey; tx.recentBlockhash = bh.blockhash;
      if (typeof tx.serializeMessage === 'function' && tx.serializeMessage().length + 65 > TX_MAX) {   // can't happen with PAYOUT.slots; checked anyway
        round.error = 'A payout transaction came out too big to send, so this round stopped. Nothing was sent for it.';
        break;
      }
      tx.sign(payer);
      const lastValidBlockHeight = bh.lastValidBlockHeight;
      Object.assign(b, { sig: b58encode(tx.signature), lastValidBlockHeight, at: now(), round: round.at });
      for (const it of b.items) { const left = (c.owed.get(it.w) || 0n) - it.gross; if (left > 0n) c.owed.set(it.w, left); else c.owed.delete(it.w); }
      c.inflight.push(b);
      await store.save(c);                                         // written down before it's sent
      try { await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 5 }); }
      catch (e) {
        const m = String((e && e.message) || e);
        if (/simulation failed|preflight/i.test(m)) {               // refused before sending: it never went out
          payerWsolReady = false;                                   // check the payout wallet's wSOL account again next time
          c.inflight = c.inflight.filter(x => x !== b);
          for (const it of b.items) c.owed.set(it.w, (c.owed.get(it.w) || 0n) + it.gross);
          await store.save(c);
          round.error = m.slice(0, 200);
          break;
        }
        log(`payout send for ${c.symbol} may or may not have gone out; it settles on a later tick: ${m}`);
      }
    }                                                               // confirmed at the end of the tick, with every other coin's
  }

  /* Another pairing token: each transaction opens holders' accounts for it where needed and pays every wallet in it
     with transferChecked, straight from the payout wallet's own account for the token (where claims land). The
     payout wallet pays the network fee and any deposit in SOL; what each payment had kept back for them (in the
     token) stays in that account. All of a transaction happens together or not at all. */
  async function payOutToken(c, batches, round) {
    const q = c.quote;
    let bh = null;
    for (const b of batches) {
      if (!bh || Date.now() - bh.at > 45_000) bh = { ...(await conn.getLatestBlockhash('confirmed')), at: Date.now() };
      const tx = new w3.Transaction().add(
        w3.ComputeBudgetProgram.setComputeUnitLimit({ units: b.cu }), w3.ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PAYOUT_TOKEN.microLamports }));
      for (const it of b.items) {
        const to = ataFor(it.w, q);
        if (it.open) tx.add(openAtaIx(S.L, { payer: payer.publicKey, owner: pk(it.w), mint: pk(q.mint), program: q.program }));
        tx.add(transferChecked(q, to, it.net));
      }
      tx.feePayer = payer.publicKey; tx.recentBlockhash = bh.blockhash;
      if (typeof tx.serializeMessage === 'function' && tx.serializeMessage().length + 65 > TX_MAX) {
        round.error = 'A payout transaction came out too big to send, so this round stopped. Nothing was sent for it.';
        break;
      }
      tx.sign(payer);
      Object.assign(b, { sig: b58encode(tx.signature), lastValidBlockHeight: bh.lastValidBlockHeight, at: now(), round: round.at });
      for (const it of b.items) { const left = (c.owed.get(it.w) || 0n) - it.gross; if (left > 0n) c.owed.set(it.w, left); else c.owed.delete(it.w); }
      c.inflight.push(b);
      await store.save(c);                                         // written down before it's sent
      try { await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 5 }); }
      catch (e) {
        const m = String((e && e.message) || e);
        if (/simulation failed|preflight/i.test(m)) {               // refused before sending: it never went out
          c.inflight = c.inflight.filter(x => x !== b);
          for (const it of b.items) c.owed.set(it.w, (c.owed.get(it.w) || 0n) + it.gross);
          await store.save(c);
          round.error = m.slice(0, 200);
          break;
        }
        log(`payout send for ${c.symbol} may or may not have gone out; it settles on a later tick: ${m}`);
      }
    }
  }

  /* ---------- rejected deposits, for holders ---------- */
  async function applyBonuses(index, house, mode) {
    let list;
    try { list = await readBonus(); } catch (e) { log(`couldn't read rejected deposits: ${e.message}`); return; }
    for (const [id, b] of Object.entries(list || {})) {
      if (!b || !b.mint || b.mint === house) continue;
      let c = store.get(b.mint);
      if (c && (c.bonusDone || []).includes(id)) continue;
      const lam = BigInt(b.lamports || 0);
      if (lam <= 0n) continue;
      if (!c) {
        const meta = index.find(m => m.mint === b.mint && m.pool);
        if (!meta) continue;                                        // not a coin this bot pays (yet)
        c = store.add(meta);
      }
      try {
        if (!isTok(c)) {
          c.pot = c.pot + lam;
          c.bonusDone = [...(c.bonusDone || []), id].slice(-200);
          c.bonusIn = str(BigInt(c.bonusIn || 0) + lam);
          await store.save(c);
          log(`added a rejected deposit (${Number(lam) / 1e9} SOL) to $${c.symbol}'s holders`);
        } else if (mode === 'on') await swapBonus(c, id, lam);   // a swap is a real transaction: only when payouts are on
      } catch (e) { log(`rejected deposit ${id} for $${c.symbol} waits: ${e.message}`); }
    }
  }
  /* what a landed swap put in the payout wallet, in the token's raw units */
  async function swapGot(sig, mint) {
    const tx = await conn.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
    if (!tx || !tx.meta) return null;
    const of = list => (list || []).filter(x => x.mint === mint && x.owner === payerAddr).reduce((a, x) => a + BigInt(x.uiTokenAmount.amount), 0n);
    return of(tx.meta.postTokenBalances) - of(tx.meta.preTokenBalances);
  }
  /* one swap at a time per coin, written down before it's sent, so it's never counted or sent twice */
  async function swapBonus(c, id, lam) {
    const q = c.quote, sw0 = c.bonusSwap;
    if (sw0) {
      if (sw0.id !== id) return;                                    // another one is in flight: next tick
      const st = (await conn.getSignatureStatuses([sw0.sig], { searchTransactionHistory: true })).value[0];
      if (st && !st.err && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) {
        const got = await swapGot(sw0.sig, q.mint);
        if (got == null) return;                                    // not readable yet: next tick
        c.pot = c.pot + (got > 0n ? got : 0n);
        c.bonusDone = [...(c.bonusDone || []), id].slice(-200);
        c.bonusSwap = null;
        await store.save(c);
        log(`swapped a rejected deposit into ${got} ${q.symbol} (raw) for $${c.symbol}'s holders`);
        return;
      }
      const h = await conn.getBlockHeight('confirmed');
      if ((st && st.err) || h > sw0.lastValidBlockHeight) { c.bonusSwap = null; await store.save(c); }   // didn't land: tried again next tick
      return;
    }
    const quote = await jup.quote(q.mint, lam.toString());
    if (!quote || !quote.outAmount || quote.error) throw new Error(`Jupiter has no route from SOL into ${q.symbol} right now`);
    const sw = await jup.swap(quote, payerAddr);
    if (!sw || !sw.swapTransaction) throw new Error('Jupiter didn’t build the swap');
    const tx = w3.VersionedTransaction.deserialize(Buffer.from(sw.swapTransaction, 'base64'));
    tx.sign([payer]);
    const sig = b58encode(tx.signatures[0]);
    const lastValidBlockHeight = Number(sw.lastValidBlockHeight) || (await conn.getBlockHeight('confirmed')) + 150;
    c.bonusSwap = { id, sig, lastValidBlockHeight, lamports: str(lam), at: now() };
    await store.save(c);
    await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 3 }).catch(e => log(`swap for $${c.symbol}'s rejected deposit wasn't sent: ${e.message}`));
  }

  /* ---------- a coin's round ---------- */
  async function round(c, meta, pool, mode, t, weights) {
    const tok = isTok(c), q = c.quote;
    const [price, sol, qUsd] = await Promise.all([coinUsd({ client, pool: new w3.PublicKey(meta.pool), mint: meta.mint, quote: tok ? q : null }), solUsd(), tok ? tokenUsd(q.mint) : null]);
    const minTokens = minTokensFor(PAYOUT.minUsd, price);
    const minPay = tok ? unitsFor(PAYOUT.minPayoutUsd, qUsd, q.decimals) : lamportsFor(PAYOUT.minPayoutUsd, sol);
    // in a pairing token: SOL (fees, deposits) → its raw units at today's prices
    const solToUnits = tok && sol > 0 && qUsd > 0 ? l => BigInt(Math.ceil(Number(l) / 1e9 * sol / qUsd * 10 ** q.decimals)) : null;
    const r0 = { at: t, mode, price, solUsd: sol, ...(tok ? { quoteUsd: qUsd } : {}), holders: 0, wallets: 0, opened: 0, sent: '0', sigs: [] };
    if (minTokens == null || minPay == null || (tok && !solToUnits)) { c.rounds = [{ ...r0, skipped: 'No price right now, so the $20 and $3 minimums can’t be checked. It waits for the next round.' }, ...c.rounds].slice(0, KEEP_ROUNDS); return; }
    const led = await ledger.coin(meta.mint);
    const unrecorded = sum(notRecorded(c.ledgerPending, led), x => BigInt(x.amount));   // landed, not in the shared record yet
    const inPool = ownerShare({
      partnerNow: pool.partnerNow, totalTrading: pool.totalTrading, block0Partner: await block0Of(meta),
      partnerClaimed: BigInt(led.partnerClaimed || 0) + unrecorded, holdersPaid: BigInt(led.holders || 0) + unrecorded,
    }).reserved;

    if (mode === 'test') {                                          // what would happen: nothing claimed, nothing sent
      const el = eligible(weights, minTokens, c.qualified || new Set());   // a preview: who qualifies isn't saved
      const r = allocate({ owed: c.owed, pot: c.pot, newMoney: inPool, weights: el.counts, minTokens: 1n });
      const due = [...r.owed].filter(([, v]) => v >= minPay).map(([w]) => w);
      const dep = await deposits(), depUnits = tok ? solToUnits(dep.token) : dep.token;
      const list = payable(r.owed, { min: minPay, hasAccount: tok ? await withAccounts(due, q) : await withWsol(due), deposit: depUnits });
      c.preview = { at: t, price, solUsd: sol, minTokens: str(minTokens), minPay: str(minPay), inPool: str(inPool), holders: r.holders, shared: str(r.shared),
        wallets: list.length, opens: list.filter(x => x[2]).length, sending: str(sum(list, x => x[1])), top: list.slice(0, 5).map(([w, v]) => [w, str(v)]) };
      return;
    }

    if (inPool >= CLAIM_MIN && !c.pendingClaim) await claim(c, meta, inPool);
    const newMoney = BigInt(c.newMoney || 0); c.newMoney = '0';   // whatever landed from claims since the last round
    const el = eligible(weights, minTokens, c.qualified || new Set());
    c.qualified = el.qualified;
    const r = allocate({ owed: c.owed, pot: c.pot, newMoney, weights: el.counts, minTokens: 1n });
    c.owed = r.owed; c.pot = r.pot;
    const rec = { ...r0, holders: r.holders, claimed: str(newMoney), shared: str(r.shared), forfeited: str(r.forfeited) };
    c.rounds = [rec, ...c.rounds].slice(0, KEEP_ROUNDS);
    status.lastRoundAt = t;
    await store.save(c);
    const due = [...c.owed].filter(([, v]) => v >= minPay).map(([w]) => w);
    if (!due.length) return;
    const dep = await deposits();
    if (tok) {
      const depUnits = solToUnits(dep.token);
      const list = payable(c.owed, { min: minPay, hasAccount: await withAccounts(due, q), deposit: depUnits });
      rec.wallets = list.length; rec.opened = list.filter(x => x[2]).length;
      if (!list.length) return;
      const batches = makeBatches(list, { deposit: depUnits, feeOf: solToUnits }, PAYOUT_TOKEN);
      // the payout wallet must hold the token the records say it holds, and the SOL to pay this round's costs
      const [haveTok, haveSol] = await Promise.all([tokenHeld(q), conn.getBalance(payer.publicKey, 'confirmed').then(BigInt)]);
      const owe = booksFor(q.mint);
      const costs = sum(batches, b => b.lamports + dep.token * BigInt(b.items.filter(i => i.open).length)) + books();
      if (haveTok < owe) {
        rec.error = `Payouts paused: the payout wallet holds ${haveTok} of ${q.symbol} (raw) but the records say ${owe}. Nothing is sent until that adds up.`;
        status.error = rec.error;
        return;
      }
      if (haveSol < costs + dep.wallet) {
        rec.error = `Payouts in ${q.symbol} paused: the payout wallet needs about ${Number(costs + dep.wallet - haveSol) / 1e9} more SOL for network fees and new accounts (each payment keeps that back in ${q.symbol}).`;
        status.error = rec.error;
        return;
      }
      await payOutToken(c, batches, rec);
      return;
    }
    const list = payable(c.owed, { min: minPay, hasAccount: await withWsol(due), deposit: dep.token });
    rec.wallets = list.length; rec.opened = list.filter(x => x[2]).length;
    if (!list.length) return;
    const have = BigInt(await conn.getBalance(payer.publicKey, 'confirmed')), owe = books();
    status.walletLamports = str(have); status.books = str(owe);
    if (have < owe + dep.wallet) {                                  // the wallet doesn't hold what the records say it should
      rec.error = `Payouts paused: the payout wallet holds ${Number(have) / 1e9} SOL but the records say ${Number(owe + dep.wallet) / 1e9} SOL. Nothing is sent until that adds up.`;
      status.error = rec.error;
      return;
    }
    await ensurePayerWsol();
    await payOut(c, makeBatches(list, { deposit: dep.token }), rec);
  }

  /* ---------- one coin, every tick: nothing is read until its payout is due ----------
     A payout counts only what each wallet held for at least the last 3 minutes (TIMING.holdMs): holders are read
     once (first look), again 3 minutes later, and each wallet counts the smaller of its two balances. So a buy sold
     within 3 minutes earns nothing (its share goes to everyone who held), and a buy held longer counts in full from
     the next payout on, the same as if it had been bought earlier. */
  const excludeOf = meta => new Set([meta.dev, meta.feeWallet, resetAddr, payerAddr, treasury].filter(Boolean));
  async function readPeople(meta) {
    const [raw, supply] = await Promise.all([readHolders({ rpc, mint: meta.mint }), rpc('getTokenSupply', [meta.mint, { commitment: 'confirmed' }])]);
    if (!complete(raw, supply.value.amount)) throw new Error('The holder list came back incomplete, so this payout waits for the next check.');
    return walletsOnly(raw, { isWallet, exclude: excludeOf(meta) });
  }
  /* is this coin's payout due? Then its first look at the holders: { pool, first } (null when it isn't due) */
  async function firstLook(c, meta, t) {
    // a new coin, or payouts were off (or the bot down) for over an hour: its first payout is an hour from now
    if (!c.nextAt || t - c.nextAt > TIMING.roundMs) { c.nextAt = t + TIMING.roundMs; return null; }
    if (t < c.nextAt - TIMING.slackMs) return null;
    const pool = await poolOf(meta);
    const traded = pool.totalTrading.toString();
    if (traded !== c.lastTrading) { c.lastTrading = traded; c.lastActiveAt = t; }
    const waiting = c.owed.size > 0 || c.pot !== 0n || c.inflight.length > 0 || !!c.pendingClaim;
    if (!waiting && t - c.lastActiveAt > TIMING.activeMs) { c.nextAt = t + TIMING.roundMs; return null; }   // quiet for 48 hours, nothing owed
    return { pool, first: await readPeople(meta) };
  }
  /* 3 minutes later: what each wallet held the whole time, then the payout */
  async function payDue(c, meta, t, mode, look) {
    const now2 = await readPeople(meta);
    const people = new Map();
    for (const [w, v] of now2) { const a = look.first.get(w); if (a) people.set(w, a < v ? a : v); }
    c.nextAt = t + TIMING.roundMs;
    await round(c, meta, look.pool, mode, t, people);
  }

  /* ---------- the public summary (reg/payouts.json) ----------
     One file for every coin, so it's kept small: coins that went quiet (no trades for 48 hours, nothing owed) shrink
     to their total, and coins that never paid anything and went quiet are left out. */
  const lean = r => ({ at: r.at, mode: r.mode, price: r.price, holders: r.holders, wallets: r.wallets, opened: r.opened || 0, paidWallets: r.paidWallets || 0, sent: r.sent,
    claimed: r.claimed, shared: r.shared, forfeited: r.forfeited, skipped: r.skipped, error: r.error, sigs: (r.sigs || []).slice(0, 3) });
  function summary() {
    const coins = {}, t = now();
    for (const c of store.all()) {
      const owed = sum([...c.owed.values()], v => v), pot = (c.pot > 0n ? c.pot : 0n) + BigInt(c.newMoney || 0);
      const live = t - c.lastActiveAt <= TIMING.activeMs || owed > 0n || pot > 0n || c.inflight.length > 0 || !!c.pendingClaim || !!c.error;
      if (!live && c.paid === 0n) continue;
      const qt = isTok(c) ? { quote: { mint: c.quote.mint, symbol: c.quote.symbol, decimals: c.quote.decimals } } : {};   // amounts in that token
      coins[c.mint] = !live ? { symbol: c.symbol, paid: str(c.paid), quiet: true, ...qt } : {
        ...qt, symbol: c.symbol, paid: str(c.paid), owed: str(owed), pot: str(pot), claimed: str(c.claimed), fees: str(c.fees), sending: c.inflight.length, error: c.error || '',
        next: c.nextAt || null,                                   // when this coin's next payout runs
        preview: status.mode === 'test' ? c.preview : null, recent: c.rounds.slice(0, 6).map(lean),
      };
    }
    return { at: status.at, mode: status.mode, wallet: payerAddr, walletLamports: status.walletLamports, books: status.books, error: status.error, lastRoundAt: status.lastRoundAt, coins };
  }

  async function tick() {
    const t = now(), was = status.mode;
    status.at = t; status.error = '';
    let mode = 'off', house = '', resetAt = 0;
    try { const s = await settings(); mode = ['test', 'on'].includes(s.payouts) ? s.payouts : 'off'; house = s.houseMint || ''; resetAt = Number(s.resetAt) || 0; status.mode = mode; }
    catch (e) { status.error = `Couldn’t read the settings, so only what was already in flight was settled: ${e.message}`; }
    let all = null;                                                // the whole coin list, $RESET included (null: not read)
    if (mode !== 'off' || resetAt) {
      try { all = await readIndex(); } catch (e) { status.error = `Couldn’t read the coin list: ${e.message}`; }
    }
    /* after a reset from the admin panel: forget coins that were cleared from the list, once nothing of theirs is in flight */
    if (resetAt && all) {
      const listed = new Set(all.map(m => m.mint));
      for (const c of store.all()) {
        if (!listed.has(c.mint) && (c.seenAt || 0) < resetAt && !c.inflight.length && !c.ledgerPending.length && !c.pendingClaim) await store.drop(c.mint);
      }
    }
    if (all) await applyBonuses(all, house, mode);
    let busy = false;
    for (const c of store.all()) {                                 // whatever the mode: settle what's in flight first
      try { if (await settle(c)) { await store.save(c); busy = true; } } catch (e) { status.error = `Settling ${c.symbol}: ${e.message}`; }
    }
    if (mode !== 'off') {
      // $RESET itself pays no holders: all of its fees are the owner's
      const index = (all || []).filter(m => m.pool && m.mint !== house);
      const due = [];
      for (const meta of index) {                                  // every coin whose payout is due: a first look at its holders
        const c = store.get(meta.mint) || store.add(meta);
        c.symbol = meta.symbol || c.symbol;
        if (meta.quote && !c.quote) c.quote = meta.quote;
        try { const look = await firstLook(c, meta, t); if (look) due.push({ c, meta, look }); else c.error = ''; }
        catch (e) { c.error = String((e && e.message) || e).slice(0, 300); log(`${c.symbol}: ${c.error}`); }
        await store.save(c);
      }
      if (due.length) await sleep(TIMING.holdMs);                  // the 3 minutes a buy has to be held to count
      for (const { c, meta, look } of due) {
        const before = c.rounds.length ? c.rounds[0].at : 0;
        try { await payDue(c, meta, t, mode, look); c.error = ''; }
        catch (e) { c.error = String((e && e.message) || e).slice(0, 300); log(`${c.symbol}: ${c.error}`); }
        if ((c.rounds[0] && c.rounds[0].at !== before) || c.preview && c.preview.at === t) busy = true;
        await store.save(c);
      }
    }
    for (let i = 0; i < TIMING.confirmTries && store.all().some(c => c.inflight.length); i++) {   // this tick's payouts, every coin at once
      await sleep(TIMING.confirmEveryMs);
      for (const c of store.all()) {
        if (!c.inflight.length) continue;
        try { if (await settle(c)) { await store.save(c); busy = true; } } catch (e) { log(`confirming ${c.symbol}: ${e.message}`); }
      }
    }
    try { await syncLedger(); } catch (e) { log(`writing claims to the shared record: ${e.message}`); }
    try { status.walletLamports = str(BigInt(await conn.getBalance(payer.publicKey, 'confirmed'))); status.books = str(books()); } catch { /* shown as unknown */ }
    if (busy || was !== status.mode || status.error || t - status.lastPublish >= TIMING.roundMs) {
      try { await publish(summary()); status.lastPublish = t; } catch (e) { log(`publishing the summary: ${e.message}`); }
    }
    return status;
  }

  return { tick, status: () => ({ ...status }), summary };
}
