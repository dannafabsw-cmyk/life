/* Proposals: changes to a coin's name, ticker and picture.
   GET  /api/proposals?m=<mint>                                   the coin's proposals
   POST /api/proposals { action: 'create', payload, signature, picture? }
        propose a change, with a reason: any of a new name, ticker and picture (an uploaded picture as base64 in
        `picture`, bound by pictureHash in the payload). kind 'vamp' also names a coin (source: any Solana CA) as the
        proof of what the change follows, and can take that coin's picture (pictureFromSource); kind 'custom' has no
        coin behind it. At least one of the three has to change.
   POST /api/proposals { action: 'paid', mint, id, sig? }         the deposit for it has been sent
   POST /api/proposals { action: 'decide', payload, signature }   the dev approves or rejects one
   Anyone can propose. A proposal goes to the dev once its deposit lands in the proposals wallet (api/_lib/deposit.js),
   and the dev has 24 hours to approve it (reset applies it on-chain) or reject it. The deposit goes back to the wallet
   that paid it either way, also if the dev doesn't decide. A proposal not paid for within 20 minutes is dropped. Each proposal lists its look-alikes (coins with the same ticker or name) for the dev. */
import crypto from 'crypto';
import { route, send, readBody, query, HttpError, signedPayload } from './_lib/http.js';
import { solana, resetKey, depositKey, isAddress, b58decode } from './_lib/env.js';
import { RULES, cleanReason } from './_lib/core.js';
import { readJson, update, coinPath, propsPath, saveCoin } from './_lib/store.js';
import { vampOf, customOf, findLookalikes, applyRename } from './_lib/vamp.js';
import { depositLamports, payMemo, verifyDeposit, refund, mirror } from './_lib/deposit.js';
import { settings } from './_lib/settings.js';

const MAX_OPEN = 12;
const PAY_MS = 20 * 60_000;                                // a proposal waits this long for its deposit
const SIG = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
const decode = s => { if (!isAddress(s)) throw new HttpError(400, 'That wallet address isn’t valid.'); return b58decode(s); };

export function statusOf(p, now = Date.now()) {
  if (p.status === 'passed') return 'applied';             // records from before the dev had the final say
  if (p.status === 'ready') return now > p.endsAt ? 'expired' : 'open';   // records from when holders vouched
  if (p.status === 'unpaid' && now > p.createdAt + PAY_MS) return 'dropped';
  if (p.status === 'open' && now > p.endsAt) return 'expired';
  return p.status;
}
export const closed = st => st === 'applied' || st === 'rejected' || st === 'expired';
function view(p, now = Date.now()) {
  const { backers, counted, deposit, ...rest } = p;
  const d = deposit ? { lamports: String(deposit.lamports), state: deposit.state || 'unpaid', paySig: deposit.paySig || null, refundSig: deposit.refundSig || null, toHolders: !!deposit.toHolders, ...(deposit.to ? { to: deposit.to } : {}) } : null;
  return { ...rest, status: statusOf(p, now), deposit: d };
}
export async function stakeCoin(mint) {
  if (!isAddress(mint)) throw new HttpError(400, 'That isn’t a coin address.');
  const { data: coin } = await readJson(coinPath(mint));
  if (!coin) throw new HttpError(404, 'That coin wasn’t launched on reset.');
  return coin;
}
export const findProp = async (mint, id) => (((await readJson(propsPath(mint))).data || {}).proposals || []).find(x => x.id === id) || null;

/* send back the deposits of proposals that have closed and still hold one (at most a couple per request) */
export async function settle(S, coin, list, { most = 2, waitMs = 6000 } = {}) {
  const due = list.filter(p => p.deposit && ['held', 'failed', 'sending'].includes(p.deposit.state) && closed(statusOf(p))).slice(0, most);
  for (const p of due) {
    const why = statusOf(p) === 'applied' ? 'approved' : statusOf(p);
    try { p.deposit = await refund(S, coin, p, why, { waitMs }) || p.deposit; } catch (e) { console.error('refund', p.id, e); }
  }
}

export default route(async (req, res) => {
  if (req.method === 'GET') {
    const m = query(req, 'm');
    if (!isAddress(m)) throw new HttpError(400, 'That isn’t a coin address.');
    const [{ data: coin }, { data: props }] = await Promise.all([readJson(coinPath(m)), readJson(propsPath(m))]);
    if (!coin) throw new HttpError(404, 'That coin wasn’t launched on reset.');
    const raw = (props && props.proposals) || [];
    if (resetKey()) {
      const S = await solana().catch(() => null);          // the list still shows if the Solana code can't load
      if (S && S.authority()) await settle(S, coin, raw);
    }
    const now = Date.now();
    const list = raw.filter(p => statusOf(p, now) !== 'dropped').map(p => view(p, now)).sort((a, b) => b.createdAt - a.createdAt);
    const k = depositKey(), set = await settings();
    return send(res, 200, { depositSol: Number(depositLamports(set)) / 1e9, payTo: k ? k.address : null, windowH: coin.windowH || RULES.windowH, dev: coin.dev, proposals: list }, 'public, s-maxage=3');
  }
  if (req.method !== 'POST') throw new HttpError(405, 'Use GET or POST.');
  const body = await readBody(req);
  if (!resetKey()) throw new HttpError(503, 'Proposals aren’t set up on the server yet.');
  const S = await solana();
  const a = S.authority();

  if (body.action === 'create') {
    const dep = S.depositor();
    if (!dep) throw new HttpError(503, 'Proposals aren’t set up on the server yet.');
    const p = signedPayload(body, 'Propose a change', decode);
    const coin = await stakeCoin(String(p.mint || ''));
    const reason = cleanReason(p.reason);
    const change = { name: p.name, symbol: p.symbol, picture: body.picture, pictureType: p.pictureType, pictureHash: p.pictureHash, pictureFromSource: p.pictureFromSource === true };
    const id = p.kind === 'custom' ? await customOf(coin, change) : await vampOf(S, String(p.source || ''), coin, change);
    const look = await findLookalikes({ name: id.name, symbol: id.symbol, source: id.source || null, skip: [coin.mint] }).catch(() => []);
    const now = Date.now();
    const prop = { id: crypto.randomBytes(5).toString('hex'), ...id, lookalikes: look, reason, by: p.wallet, createdAt: now, endsAt: now + PAY_MS, status: 'unpaid',
      deposit: { lamports: depositLamports(await settings()).toString(), to: dep.publicKey.toBase58(), state: 'unpaid' } };
    await update(propsPath(coin.mint), data => {
      const list = (data && data.proposals) || [];
      const busy = list.filter(x => { const st = statusOf(x, now); return st === 'open' || st === 'unpaid'; }).length;
      if (busy >= MAX_OPEN) throw new HttpError(429, 'There are too many open proposals on this coin. Try again once the dev has decided on some.');
      return { proposals: [prop, ...list].slice(0, 200) };
    }, `Proposal for $${coin.symbol}: ${id.kind === 'custom' ? 'change to' : 'vamp'} $${id.symbol} (waiting for the deposit)`);
    return send(res, 200, { proposal: view(prop), pay: { to: prop.deposit.to, lamports: prop.deposit.lamports, memo: payMemo(prop.id) } });
  }

  if (body.action === 'paid') {
    const coin = await stakeCoin(String(body.mint || ''));
    const pid = String(body.id || ''), sig = body.sig ? String(body.sig) : null;
    if (sig && !SIG.test(sig)) throw new HttpError(400, 'That isn’t a transaction signature.');
    const prop = await findProp(coin.mint, pid);
    if (!prop) throw new HttpError(404, 'That proposal doesn’t exist.');
    if (prop.status !== 'unpaid') return send(res, 200, { proposal: view(prop) });   // already counted
    const v = await verifyDeposit(S, prop, sig);
    if (!v.ok) throw new HttpError(402, v.why);
    const now = Date.now();
    let saved = null;
    await update(propsPath(coin.mint), data => {
      const list = (data && data.proposals) || [];
      const x = list.find(y => y.id === pid);
      if (!x || x.status !== 'unpaid') return undefined;
      Object.assign(x, { status: 'open', paidAt: now, endsAt: now + (coin.windowH || RULES.windowH) * 3600_000,
        deposit: { ...x.deposit, state: 'held', paySig: v.sig, paidAt: now } });
      saved = x;
      return { proposals: list };
    }, `Deposit in for a proposal on $${coin.symbol}: it's the dev's call now`);
    if (saved) await mirror(coin, saved);
    return send(res, 200, { proposal: view(saved || await findProp(coin.mint, pid)) });
  }

  if (body.action === 'back') throw new HttpError(410, 'Vouching was replaced by a deposit. Reload the page.');

  if (body.action === 'decide') {
    const p = signedPayload(body, 'Decide on a change', decode);
    const coin = await stakeCoin(String(p.mint || ''));
    if (p.wallet !== coin.dev) throw new HttpError(403, 'Only the dev decides on proposals.');
    const pid = String(p.id || ''), approve = p.approve === true;
    const { data } = await readJson(propsPath(coin.mint));
    const prop = ((data && data.proposals) || []).find(x => x.id === pid);
    if (!prop) throw new HttpError(404, 'That proposal doesn’t exist.');
    const st = statusOf(prop);
    if (st === 'unpaid' || st === 'dropped') throw new HttpError(409, 'That proposal’s deposit hasn’t come in.');
    if (st !== 'open') throw new HttpError(409, st === 'expired' ? 'That proposal ran out of time. Its deposit goes back to whoever paid it.' : 'That proposal is already closed.');
    const t0 = Date.now();
    let sig = null;
    if (approve) {
      sig = await applyRename(S, coin, prop, a);
      coin.history = [...(coin.history || []), { t: Date.now(), name: prop.name, symbol: prop.symbol, uri: prop.uri, image: prop.image, by: 'stake', kind: prop.kind || 'vamp', source: prop.source || null, reason: prop.reason, proposal: prop.id, sig }];
      Object.assign(coin, { name: prop.name, symbol: prop.symbol, uri: prop.uri, image: prop.image || coin.image });
      await saveCoin(coin, `${prop.kind === 'custom' ? 'Changed' : 'Vamped'} to $${prop.symbol}; the dev approved`);
    }
    await update(propsPath(coin.mint), d => {
      const list = (d && d.proposals) || [];
      const x = list.find(y => y.id === pid);
      if (!x) return undefined;
      Object.assign(x, { status: approve ? 'applied' : 'rejected', decidedAt: Date.now(), ...(sig ? { sig } : {}) });
      return { proposals: list };
    }, approve ? `Applied a proposal on $${coin.symbol}` : `Rejected a proposal on $${coin.symbol}`);
    // the deposit goes back either way; if it hasn't landed by the time this answers, it's checked again later
    let deposit = null;
    const fresh = await findProp(coin.mint, pid);
    if (fresh && fresh.deposit && fresh.deposit.state === 'held') {
      try { deposit = await refund(S, coin, fresh, approve ? 'approved' : 'rejected', { waitMs: Math.max(0, 40_000 - (Date.now() - t0)) }); } catch (e) { console.error('refund', pid, e); }
    }
    return send(res, 200, { applied: approve, rejected: !approve, sig, refund: deposit ? { state: deposit.state, sig: deposit.refundSig || null, toHolders: !!deposit.toHolders, error: deposit.error || null } : null });
  }

  throw new HttpError(400, 'Unknown action.');
});
