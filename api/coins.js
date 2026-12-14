/* GET /api/coins            every coin launched here (Explore)
   GET /api/coins?m=<mint>   one coin, its rename history, and what its holders have been paid (hidden coins still open by their link)
   Coins change through proposals (/api/proposals): holders propose and back a vamp, and the dev approves it. */
import { route, send, query, HttpError } from './_lib/http.js';
import { isAddress } from './_lib/env.js';
import { readJson, INDEX, PAYOUTS, coinPath } from './_lib/store.js';
import { settings } from './_lib/settings.js';

export default route(async (req, res) => {
  if (req.method !== 'GET') throw new HttpError(405, 'Use GET.');
  const m = query(req, 'm');
  if (m) {
    if (!isAddress(m)) throw new HttpError(400, 'That isn’t a coin address.');
    const [{ data }, payouts] = await Promise.all([readJson(coinPath(m)), payoutsOf(m)]);
    if (!data) throw new HttpError(404, 'That coin wasn’t launched on reset.');
    return send(res, 200, { coin: data, history: data.history || [], payouts }, 'public, s-maxage=5, stale-while-revalidate=30');
  }
  const [{ data }, set] = await Promise.all([readJson(INDEX), settings()]);
  const hidden = new Set(set.hidden);                      // coins hidden from Explore in the admin panel
  return send(res, 200, { coins: ((data && data.coins) || []).filter(c => !hidden.has(c.mint)) }, 'public, s-maxage=10, stale-while-revalidate=60');
});

/* what this coin's holders have been paid, from the payout bot's report (reg/payouts.json, read at most once a minute
   per server). null when there's nothing to show; a missing or unreadable report never stops the coin page. */
let report = { at: 0, data: null };
async function payoutsOf(mint) {
  try {
    if (Date.now() - report.at > 60_000) report = { at: Date.now(), data: (await readJson(PAYOUTS)).data };
    const r = report.data, c = r && r.coins && r.coins[mint];
    if (!c) return null;
    const on = r.mode === 'on', paid = String(c.paid || '0');
    if (!on && BigInt(paid) === 0n) return null;
    const fresh = r.at && Date.now() - r.at < 75 * 60_000;      // the bot reported within the last 75 minutes
    return {
      on, paid,
      next: on && fresh && c.next ? c.next : null,
      recent: (c.recent || []).filter(x => x.mode === 'on' && BigInt(x.sent || 0) > 0n).slice(0, 5)
        .map(x => ({ at: x.at, wallets: x.paidWallets || 0, sent: String(x.sent), sig: (x.sigs || [])[0] || null })),
    };
  } catch { return null; }
}
