/* Every wallet holding a coin, read straight from Solana: all SPL token accounts of the mint, fetched as just their
   owner and amount (40 bytes each), added up per owner. Checked on mainnet against HEETLA: the slice matches Solana's
   own parsed view byte for byte, a wallet's owner is on the ed25519 curve and the pool vault's owner isn't.
   Helius's paged getProgramAccountsV2 is tried first (1 credit a page of up to 10,000 accounts), then plain
   getProgramAccounts (10 credits), then Helius's getTokenAccounts (DAS). The free public RPCs refuse all three. */
import { b58encode } from '../api/_lib/env.js';

export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const INCINERATOR = '1nc1nerator11111111111111111111111111111111';

/* getProgramAccounts with dataSlice {offset: 32, length: 40} → Map owner → raw amount (only above zero) */
export function parseSlices(result) {
  const out = new Map();
  for (const a of result || []) {
    const b = Buffer.from(a.account.data[0], 'base64');
    if (b.length < 40) continue;
    const amount = b.readBigUInt64LE(32);
    if (amount === 0n) continue;
    const owner = b58encode(b.subarray(0, 32));
    out.set(owner, (out.get(owner) || 0n) + amount);
  }
  return out;
}

/* Helius DAS getTokenAccounts pages → the same map */
export function parseDas(pages) {
  const out = new Map();
  for (const p of pages) for (const t of (p && p.token_accounts) || []) {
    const amount = BigInt(t.amount || 0);
    if (amount > 0n) out.set(t.owner, (out.get(t.owner) || 0n) + amount);
  }
  return out;
}

export async function readHolders({ rpc, mint }) {
  const config = { encoding: 'base64', dataSlice: { offset: 32, length: 40 }, commitment: 'confirmed', filters: [{ dataSize: 165 }, { memcmp: { offset: 0, bytes: mint } }] };
  let v2Error = null;
  try {                                                                // Helius's paged version: 1 credit a page instead of 10
    const out = new Map();
    let key = null;
    for (let page = 0; page < 500; page++) {                           // up to 5,000,000 token accounts
      const r = await rpc('getProgramAccountsV2', [TOKEN_PROGRAM, { ...config, limit: 10_000, ...(key ? { paginationKey: key } : {}) }]);
      for (const [w, v] of parseSlices(r && r.accounts)) out.set(w, (out.get(w) || 0n) + v);
      key = r && r.paginationKey;
      if (!key) return out;
    }
    throw new Error('more pages than expected');
  } catch (e) { v2Error = e; }
  try {
    return parseSlices(await rpc('getProgramAccounts', [TOKEN_PROGRAM, config]));
  } catch (first) {
    try {
      const pages = [];
      for (let page = 1; page <= 500; page++) {                       // up to 500,000 token accounts
        const r = await rpc('getTokenAccounts', { mint, page, limit: 1000 });
        pages.push(r);
        if (!r || !r.token_accounts || r.token_accounts.length < 1000) break;
      }
      return parseDas(pages);
    } catch {
      throw new Error(`Couldn’t list ${mint}’s holders. RPC_URL has to allow getProgramAccounts (a Helius link does): ${first.message}${v2Error ? ` / ${v2Error.message}` : ''}`);
    }
  }
}

/* A reading only counts if it's complete: every token sits in some token account, so all accounts together must add
   up to the coin's supply. A short list (a failed page, a cut-off answer) is thrown away rather than read as people
   having sold. */
export function complete(holders, supply) {
  const sum = [...holders.values()].reduce((a, v) => a + v, 0n);
  return sum * 1000n >= BigInt(supply) * 999n;                    // within 0.1%: a burn can land between the two reads
}

/* Just the people: owners that are wallets (on the curve), minus the ones that never get holder payouts */
export function walletsOnly(holders, { isWallet, exclude = new Set() }) {
  const out = new Map();
  for (const [w, v] of holders) if (!exclude.has(w) && w !== INCINERATOR && isWallet(w)) out.set(w, v);
  return out;
}
