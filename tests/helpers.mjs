/* Small stand-ins for @solana/web3.js, so the pure parts of the code can be tested without installing anything or
   touching the network. Only what the tested functions use. */
import crypto from 'crypto';

const ALPHA = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function b58encode(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = '';
  while (n > 0n) { s = ALPHA[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b === 0) s = '1' + s; else break; }
  return s;
}
export function b58decode(s) {
  let n = 0n;
  for (const c of s) { const i = ALPHA.indexOf(c); if (i < 0) throw new Error('bad base58'); n = n * 58n + BigInt(i); }
  const out = [];
  while (n > 0n) { out.unshift(Number(n % 256n)); n /= 256n; }
  for (const c of s) { if (c === '1') out.unshift(0); else break; }
  return Uint8Array.from(out);
}

export class PublicKey {
  constructor(v) {
    if (v instanceof PublicKey) this.b = v.b;
    else if (typeof v === 'string') { const d = b58decode(v); this.b = new Uint8Array(32); this.b.set(d, 32 - d.length); }
    else this.b = Uint8Array.from(v);
  }
  toBytes() { return Uint8Array.from(this.b); }
  toBase58() { return b58encode(this.b); }
  toString() { return this.toBase58(); }
  equals(o) { return this.toBase58() === new PublicKey(o).toBase58(); }
}
export class TransactionInstruction { constructor(o) { Object.assign(this, o); } }
export const w3 = { PublicKey, TransactionInstruction };
export const L = { w3 };

export const randomKey = () => new PublicKey(crypto.randomBytes(32));
export const named = label => new PublicKey(crypto.createHash('sha256').update(label).digest());

export function bstr(s) { const b = new TextEncoder().encode(s); const o = new Uint8Array(4 + b.length); new DataView(o.buffer).setUint32(0, b.length, true); o.set(b, 4); return o; }
export function u64(n) { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(n), true); return b; }
export function cat(...parts) { const n = parts.reduce((a, p) => a + p.length, 0); const o = new Uint8Array(n); let i = 0; for (const p of parts) { o.set(p, i); i += p.length; } return o; }

/* A Metaplex metadata account, laid out the way the chain stores it. */
export function metadataAccount({ authority, mint, name, symbol, uri, sellerFeeBps = 0, mutable = true }) {
  const pad = (s, n) => { const b = new TextEncoder().encode(s); const o = new Uint8Array(4 + n); new DataView(o.buffer).setUint32(0, n, true); o.set(b, 4); return o; };
  return cat(Uint8Array.of(4), authority.toBytes(), mint.toBytes(), pad(name, 32), pad(symbol, 10), pad(uri, 200),
    Uint8Array.of(sellerFeeBps & 255, sellerFeeBps >> 8), Uint8Array.of(0), Uint8Array.of(1), Uint8Array.of(mutable ? 1 : 0),
    Uint8Array.of(1, 254), Uint8Array.of(1, 2), Uint8Array.of(0), Uint8Array.of(0));
}
