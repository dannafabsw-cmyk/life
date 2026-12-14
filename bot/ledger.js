/* The bot's claims for holders, written into the shared record (reg/claims.json on the meta branch). The admin panel
   reads that record to work out the owner's part of each pool, so it must never count a holders' claim twice: an
   over-count would let the owner's claim take holders' money. Each claim is added once, by its signature. If the bot
   stops after GitHub saved the record but before it noted that on its own disk, writing the same claims again
   changes nothing. */
export const KEEP_SIGS = 200, KEEP_LOG = 100;

/* cur: the record as read (or null). entries: [{ mint, symbol, sig, amount }]. Returns the new record, or undefined
   when every claim is already in it (nothing to write). */
export function mergeHolderClaims(cur, entries, t = Date.now()) {
  const c = cur || {}, coins = { ...(c.coins || {}) };
  let holderLog = [...(c.holderLog || [])], changed = false;
  for (const e of entries) {
    const m = { ...(coins[e.mint] || {}) }, seen = m.holderSigs || [];
    if (!e.sig || seen.includes(e.sig)) continue;
    const amount = BigInt(e.amount);
    m.partnerClaimed = (BigInt(m.partnerClaimed || 0) + amount).toString();
    m.holders = (BigInt(m.holders || 0) + amount).toString();
    m.holderSigs = [e.sig, ...seen].slice(0, KEEP_SIGS);
    coins[e.mint] = m;
    holderLog = [{ t, mint: e.mint, symbol: e.symbol, lamports: amount.toString(), sig: e.sig }, ...holderLog];
    changed = true;
  }
  return changed ? { ...c, coins, holderLog: holderLog.slice(0, KEEP_LOG) } : undefined;
}

/* what's still to be added for one coin: its claims the record doesn't have yet */
export function notRecorded(pending, recorded) {
  const seen = new Set((recorded && recorded.holderSigs) || []);
  return pending.filter(x => !seen.has(x.sig));
}
