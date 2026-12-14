/* A fake Solana for the payout bot's end-to-end tests: just enough of @solana/web3.js, Meteora's client and the RPC to
   run real ticks. Transactions really move fake lamports and fake wrapped SOL, all or nothing, so a double payment
   would show up as a wallet paid twice and a wrong sum as a failed transaction. */
import crypto from 'crypto';
import { b58encode, b58decode } from '../api/_lib/env.js';

const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const RENT_TOKEN = 2_039_280;

export function fakeChain({ rentMin = 890_880 } = {}) {
  const lamports = new Map();                      // address → lamports
  const tokens = new Map();                        // token account → { owner, amount, mint } (wSOL accounts have no mint here)
  const tokenPaid = new Map();                     // wallet → [another token received from payouts...]
  const txs = new Map();                           // signature → { ok, err }
  const pools = new Map();                         // pool → { partner, trading, creator }
  const holders = new Map();                       // mint → Map owner → raw amount
  const offCurve = new Set();                      // owners that are programs (pool vaults)
  let height = 1_000;
  const opts = { loseNextPayout: false, dropNextPayout: false, failSends: false, pageSize: 0 };
  const calls = {};
  const transfersTo = new Map();                   // wallet → [wSOL received from payouts...]
  const opened = new Map();                        // wallet → wSOL accounts opened for it by payouts
  const decimals = new Map();                      // a pairing token's decimals (6 unless set)

  class PublicKey {
    constructor(v) {
      if (typeof v === 'string') {
        this.s = v;
        let b = null; try { b = b58decode(v); } catch { /* a test name, not base58 */ }
        this.b = b && b.length === 32 ? Buffer.from(b) : crypto.createHash('sha256').update(v).digest();
      } else { this.b = Buffer.from(v); this.s = b58encode(this.b); }
    }
    toBase58() { return this.s; } toString() { return this.s; }
    toBuffer() { return this.b; }
    toBytes() { return this.b; }
    equals(o) { return !!o && String(o) === this.s; }
    static findProgramAddressSync(seeds) { return [new PublicKey('ata' + crypto.createHash('sha256').update(Buffer.concat(seeds)).digest('hex').slice(0, 20)), 255]; }
    static isOnCurve(bytes) { return !offCurve.has(Buffer.from(bytes).toString('hex')); }
  }
  const keyOf = name => ({ publicKey: new PublicKey(name), secretKey: Buffer.alloc(64) });
  class Transaction {
    constructor() { this.instructions = []; this.signature = null; }
    add(...ix) { this.instructions.push(...ix); return this; }
    sign() { this.signature = crypto.randomBytes(64); }
    serialize() { return Buffer.from(JSON.stringify({ sig: b58encode(this.signature), ix: this.instructions })); }
  }
  const L = {
    w3: {
      PublicKey, Transaction,
      TransactionInstruction: class {
        constructor({ programId, keys, data }) {
          const p = String(programId), d = Buffer.from(data), k = i => String(keys[i].pubkey);
          if (p === TOKEN && d[0] === 3) Object.assign(this, { kind: 'tokenTransfer', from: k(0), to: k(1), amount: Number(d.readBigUInt64LE(1)), signer: k(2) });
          else if ((p === TOKEN || p === TOKEN_2022) && d[0] === 12) Object.assign(this, { kind: 'checked', from: k(0), mint: k(1), to: k(2), signer: k(3), amount: Number(d.readBigUInt64LE(1)), decimals: d[9] });
          else if (p === TOKEN && d[0] === 17) Object.assign(this, { kind: 'sync', account: k(0) });
          else if (p === ATA_PROGRAM && d[0] === 1) Object.assign(this, { kind: 'open', payer: k(0), ata: k(1), owner: k(2), mint: k(3), program: k(5) });
          else Object.assign(this, { kind: 'other' });              // the claim's CloseAccount
        }
      },
      ComputeBudgetProgram: { setComputeUnitLimit: () => ({ kind: 'cu' }), setComputeUnitPrice: () => ({ kind: 'cu' }) },
      SystemProgram: { programId: new PublicKey('11111111111111111111111111111111'), transfer: o => ({ kind: 'transfer', from: String(o.fromPubkey), to: String(o.toPubkey), lamports: Number(o.lamports) }) },
      Keypair: { fromSecretKey: () => keyOf('payer') },
    },
    BN: class { constructor(v) { this.v = String(v); } toString() { return this.v; } },
  };
  const get = a => lamports.get(a) || 0;
  function apply({ sig, ix }) {
    // check everything first, like a real transaction: all or nothing
    const next = new Map(lamports), poolNext = new Map([...pools].map(([k, v]) => [k, { ...v }]));
    const tok = new Map([...tokens].map(([k, v]) => [k, { ...v }]));
    const fail = why => { throw new Error('Transaction simulation failed: ' + why); };
    const move = (from, to, n) => { if ((next.get(from) || 0) < n) fail('insufficient lamports'); next.set(from, next.get(from) - n); next.set(to, (next.get(to) || 0) + n); };
    for (const i of ix) {
      if (i.kind === 'claim') {
        const p = poolNext.get(i.pool); const take = Math.min(p.partner, i.amount); p.partner -= take;
        if (p.quote) {                                   // another pairing token: into the receiver's account for it, which must be open
          const ata = ataAddr(i.to, p.quote.mint, p.quote.program), t = tok.get(ata) || fail('the receiver has no account for that token');
          t.amount += take;
        } else next.set(i.to, (next.get(i.to) || 0) + take);
      }
      if (i.kind === 'transfer') {
        if (!(next.get(i.to) > 0) && i.lamports < rentMin) fail('insufficient funds for rent');
        move(i.from, i.to, i.lamports);
      }
      if (i.kind === 'open' && !tok.has(i.ata)) {
        if (i.mint && i.program && i.ata !== ataAddr(i.owner, i.mint, i.program)) fail('wrong account address');
        move(i.payer, i.ata, RENT_TOKEN); tok.set(i.ata, { owner: i.owner, amount: 0, mint: i.mint });
      }
      if (i.kind === 'checked') {
        const a = tok.get(i.from) || fail('invalid account'), b = tok.get(i.to) || fail('invalid account');
        if (a.owner !== i.signer) fail('owner does not match');
        if (a.mint !== i.mint || b.mint !== i.mint) fail('mint mismatch');
        if (i.decimals !== decimalsOf(i.mint)) fail('wrong decimals');
        if (a.amount < i.amount) fail('insufficient funds');
        a.amount -= i.amount; b.amount += i.amount;
      }
      if (i.kind === 'sync') { const t = tok.get(i.account) || fail('not a token account'); t.amount = (next.get(i.account) || 0) - RENT_TOKEN; }
      if (i.kind === 'tokenTransfer') {
        const a = tok.get(i.from) || fail('invalid account'), b = tok.get(i.to) || fail('invalid account');
        if (a.owner !== i.signer) fail('owner does not match');
        if (a.amount < i.amount) fail('insufficient funds');
        a.amount -= i.amount; b.amount += i.amount; move(i.from, i.to, i.amount);
      }
    }
    for (const [k, v] of next) lamports.set(k, v);
    for (const [k, v] of poolNext) pools.set(k, v);
    for (const i of ix) {
      if (i.kind === 'open' && !tokens.has(i.ata)) opened.set(i.owner, (opened.get(i.owner) || 0) + 1);
      if (i.kind === 'tokenTransfer' && i.signer === 'payer') transfersTo.set(tok.get(i.to).owner, [...(transfersTo.get(tok.get(i.to).owner) || []), i.amount]);
      if (i.kind === 'checked' && i.signer === 'payer') tokenPaid.set(tok.get(i.to).owner, [...(tokenPaid.get(tok.get(i.to).owner) || []), i.amount]);
    }
    for (const [k, v] of tok) tokens.set(k, v);
    txs.set(sig, { ok: true });
  }
  const conn = {
    async getLatestBlockhash() { return { blockhash: 'bh' + height, lastValidBlockHeight: height + 150 }; },
    async getBalance(pk) { return get(String(pk)); },
    async getAccountInfo(pk) { return tokens.has(String(pk)) ? { lamports: get(String(pk)), data: Buffer.alloc(165) } : null; },
    async getMinimumBalanceForRentExemption(n) { return n === 165 ? RENT_TOKEN : rentMin; },
    async sendRawTransaction(raw) {
      const t = JSON.parse(String(raw));
      const payout = t.ix.some(i => i.kind === 'tokenTransfer' || i.kind === 'checked');
      if (opts.failSends) throw new Error('fetch failed');
      if (payout && opts.dropNextPayout) { opts.dropNextPayout = false; throw new Error('fetch failed'); }   // never reached the network
      apply(t);                                                                                    // throws "simulation failed" when it can't run
      if (payout && opts.loseNextPayout) { opts.loseNextPayout = false; throw new Error('fetch failed'); }   // landed, but the answer got lost
      return t.sig;
    },
  };
  const client = {
    state: { async getPool(pk) { const p = pools.get(String(pk)); return p && { poolState: { partnerQuoteFee: p.partner, metrics: { totalTradingQuoteFee: p.trading } } }; } },
    partner: { async claimPartnerTradingFee(o) { return { instructions: [{ kind: 'claim', pool: String(o.pool), amount: Number(o.maxQuoteAmount.toString()), to: String(o.receiver) }] }; } },
  };
  async function rpc(method, params) {
    if (method === 'getProgramAccounts' || method === 'getProgramAccountsV2') {
      const mint = params[1].filters[1].memcmp.bytes;
      const all = [...(holders.get(mint) || [])].map(([owner, amt]) => {
        const b = Buffer.alloc(40); Buffer.from(owner, 'hex').copy(b, 0); b.writeBigUInt64LE(BigInt(amt), 32);
        return { pubkey: 'acct', account: { data: [b.toString('base64'), 'base64'] } };
      });
      if (method === 'getProgramAccounts') return all;
      calls.v2 = (calls.v2 || 0) + 1;
      const from = Number(params[1].paginationKey || 0), limit = opts.pageSize || params[1].limit;   // pages, like Helius's
      return { accounts: all.slice(from, from + limit), paginationKey: from + limit < all.length ? String(from + limit) : null };
    }
    if (method === 'getTokenSupply') return { value: { amount: [...(holders.get(params[0]) || [])].reduce((a, [, v]) => a + BigInt(v), 0n).toString() } };
    if (method === 'getMultipleAccounts') return { value: params[0].map(a => (get(a) > 0 ? { lamports: get(a) } : null)) };
    if (method === 'getTokenAccountBalance') { const t = tokens.get(params[0]); if (!t) throw new Error('could not find account'); return { value: { amount: String(t.amount) } }; }
    if (method === 'getBlockHeight') return (height += 100);
    if (method === 'getSignatureStatuses') return { value: params[0].map(s => (txs.has(s) ? { confirmationStatus: 'confirmed', err: null } : null)) };
    throw new Error('fake rpc: ' + method);
  }
  /* a wallet's token account for a mint, worked out the way the bot does it (core.js ataOf) */
  function ataAddr(owner, mint, program) { return String(PublicKey.findProgramAddressSync([new PublicKey(owner).toBuffer(), new PublicKey(program).toBuffer(), new PublicKey(mint).toBuffer()])[0]); }
  const decimalsOf = mint => (decimals.has(mint) ? decimals.get(mint) : 6);
  /* holders are kept by a hex "owner" so the snapshot's base58 decoding round-trips: wallet(name) gives both forms */
  const wallet = name => { const hex = crypto.createHash('sha256').update(name).digest('hex'); return { hex, addr: b58encode(Buffer.from(hex, 'hex')) }; };
  return {
    L, conn, client, rpc, lamports, txs, pools, holders, offCurve, opts, transfersTo, opened, tokens, tokenPaid, decimals, calls, wallet, keyOf, ataAddr,
    S: { L, conn: () => conn, client: () => client },
    setHolders(mint, map) { holders.set(mint, new Map(Object.entries(map).map(([name, amt]) => [wallet(name).hex, amt]))); },
  };
}
