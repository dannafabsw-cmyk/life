/* Buybacks: the owner buys $RESET with the buyback & burn share and burns it, by hand, then pastes the transaction(s)
   in the admin panel. Nothing is typed in: each transaction is read from Solana, and a buyback records what they
   show. SOL spent: the SOL that left the signing wallet, not counting the network fee. $RESET burned: every burn of
   $RESET in them. A buy and its burn can be two transactions, so one buyback takes up to four.
   Kept in reg/buybacks.json; the burn bar counts what's in it. */
import { rpc } from './env.js';

export const BUYBACKS = 'reg/buybacks.json';
export const SIG = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
const keyOf = k => (typeof k === 'string' ? k : k && k.pubkey);

/* one transaction (getTransaction, jsonParsed) → what it shows for this mint */
export function readBuyback(tx, sig, mint) {
  if (!tx || !tx.meta || !tx.transaction) return { error: 'That transaction isn’t confirmed yet, or doesn’t exist.' };
  if (tx.meta.err) return { error: 'That transaction failed on-chain.' };
  const keys = (tx.transaction.message.accountKeys || []).map(keyOf);
  const fee = BigInt(tx.meta.fee || 0);
  const spent = BigInt(tx.meta.preBalances[0]) - BigInt(tx.meta.postBalances[0]) - fee;
  let burned = 0n, decimals = null;
  const all = [...(tx.transaction.message.instructions || []), ...((tx.meta.innerInstructions || []).flatMap(x => x.instructions || []))];
  for (const ix of all) {
    const p = ix && ix.parsed;
    if (!p || (p.type !== 'burn' && p.type !== 'burnChecked') || !p.info || p.info.mint !== mint) continue;
    const amt = p.info.tokenAmount ? p.info.tokenAmount.amount : p.info.amount;
    if (p.info.tokenAmount && p.info.tokenAmount.decimals != null) decimals = p.info.tokenAmount.decimals;
    burned += BigInt(amt || 0);
  }
  if (decimals == null) {
    const tb = [...(tx.meta.preTokenBalances || []), ...(tx.meta.postTokenBalances || [])].find(b => b.mint === mint);
    if (tb) decimals = tb.uiTokenAmount.decimals;
  }
  return { sig, at: tx.blockTime ? tx.blockTime * 1000 : null, by: keys[0], spent: (spent > 0n ? spent : 0n).toString(), burned: burned.toString(), decimals };
}

/* a buyback from its transactions, read on-chain */
export async function makeBuyback(sigs, mint, { get = s => rpc('getTransaction', [s, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]) } = {}) {
  const parts = [];
  for (const s of sigs) {
    const r = readBuyback(await get(s), s, mint);
    if (r.error) throw Object.assign(new Error(`${s.slice(0, 6)}…: ${r.error}`), { status: 400 });
    parts.push(r);
  }
  const spent = parts.reduce((a, p) => a + BigInt(p.spent), 0n);
  const burned = parts.reduce((a, p) => a + BigInt(p.burned), 0n);
  if (burned === 0n) throw Object.assign(new Error(`No $RESET burn in ${sigs.length === 1 ? 'that transaction' : 'those transactions'}. Paste the burn too.`), { status: 400 });
  const decimals = parts.find(p => p.decimals != null)?.decimals ?? 6;
  return {
    id: sigs[0].slice(0, 12), sigs, at: Math.max(...parts.map(p => p.at || 0)) || Date.now(),
    spent: spent.toString(), burned: burned.toString(), decimals,
  };
}

/* the list → totals, newest first */
export function buybackView(data) {
  const list = ((data && data.list) || []).slice().sort((a, b) => b.at - a.at);
  const burned = list.reduce((a, x) => a + Number(x.burned) / 10 ** (x.decimals ?? 6), 0);
  const spent = list.reduce((a, x) => a + BigInt(x.spent || 0), 0n);
  return { list, burned, spent: spent.toString() };
}
