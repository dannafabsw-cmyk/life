/* The admin panel's server (admin.html, which the Vercel address opens at /). Log in with ADMIN_PASSWORD, set in Vercel.
   GET  /api/admin                                         the setup checks, the settings and every coin (logged in)
   POST /api/admin { action: 'login', password }           starts a 12-hour session (an HttpOnly cookie)
   POST /api/admin { action: 'logout' }
   POST /api/admin { action: 'launches', open, allowed }   who can launch: everyone, or only the listed wallets
   POST /api/admin { action: 'house', houseMint }          $RESET's CA ('' clears it)
   POST /api/admin { action: 'hide', mint, hidden }        hide a coin from Explore and the home page, or show it again
   POST /api/admin { action: 'claim' }                     claim the owner's buyback & burn share from every pool, to RESET_TREASURY
   POST /api/admin { action: 'payouts', mode }             holder payouts (the bot on Railway): 'off', 'test' or 'on'
   POST /api/admin { action: 'buyback-add', sigs: [..] }  log a $RESET buyback: its transactions, read from Solana
   POST /api/admin { action: 'buyback-remove', id }        take one off the list
   POST /api/admin { action: 'refund', mint, id }          check, or send again, the refund of a closed proposal's deposit
   POST /api/admin { action: 'deposit', sol }              a new proposal's deposit, in SOL (proposals already made keep theirs)
   POST /api/admin { action: 'claimHouse' }               the deployer (RESET_DEPLOY_KEY) claims $RESET's creator fees to itself
   POST /api/admin { action: 'houseDev', address }         the wallet that launches $RESET: an address only ('' clears it)
   POST /api/admin { action: 'resetAll', confirm: 'RESET' } clears every coin, proposal, claim record, payout report, buyback
                                                           and stat (kept in backups/<date>/ on the meta branch); settings stay
   Settings saved here replace OPEN, ALLOWED_WALLETS and HOUSE_MINT from Vercel (settings.js). Two things here move
   money: the owner's claim, which can only go to RESET_TREASURY (or stay in reset's wallet), set in Vercel, not here;
   and sending back a proposal's 3.5 SOL deposit, which can only go to the wallet that paid it. No secret is ever shown: reset's wallet appears by its address only. */
import crypto from 'crypto';
import { route, send, readBody, HttpError, signTicket, readTicket } from './_lib/http.js';
import { solana, rpc, resetKey, depositKey, deployKey, status, isAddress, treasuryAddress, rpcSlots, maskRpc, checkRpc, PUBLIC_RPC } from './_lib/env.js';
import { readJson, update, clearRegistry, INDEX, CLAIMS, PAYOUTS, coinPath, repo } from './_lib/store.js';
import { MIN_CLAIM, ownerShare, buildPartnerClaim } from './_lib/core.js';
import { settings, saveSettings, SETTINGS_PATH } from './_lib/settings.js';
import { houseFees, claimHouseCreator } from './_lib/house.js';
import { DEPOSITS, refund } from './_lib/deposit.js';
import { BUYBACKS, SIG as TX_SIG, makeBuyback, buybackView } from './_lib/buyback.js';
import { settle, findProp, closed, statusOf, stakeCoin } from './proposals.js';

const COOKIE = 'reset_admin';
const HOURS = 12;
const MAX_TRIES = 10, TRY_WINDOW = 15 * 60_000;
const CLAIMS_PER_RUN = 4, LOCK_MS = 2 * 60_000;           // a run stays well inside Vercel's 60 seconds
const tries = new Map();                                    // where log-ins come from → { n, since } (per server instance)

const sessionKey = () => crypto.createHash('sha256').update('reset admin session\n').update(String(process.env.ADMIN_PASSWORD || ''))
  .update('\n').update(String(process.env.SESSION_SECRET || '')).digest();
export const makeSession = (now = Date.now()) => signTicket({ k: 'admin', t: now }, sessionKey());
export function validSession(token, now = Date.now()) {
  if (!process.env.ADMIN_PASSWORD || !token) return false;
  try { const t = readTicket(token, sessionKey()); return t.k === 'admin' && now - t.t >= 0 && now - t.t < HOURS * 3600_000; }
  catch { return false; }
}
export function passwordOk(given) {
  const want = String(process.env.ADMIN_PASSWORD || '');
  if (!want) return false;
  const h = s => crypto.createHash('sha256').update(String(s)).digest();
  return crypto.timingSafeEqual(h(given || ''), h(want));
}
const cookieOf = req => {
  for (const part of String((req.headers && req.headers.cookie) || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return decodeURIComponent(v.join('='));
  }
  return '';
};
const setCookie = (res, value, maxAge) => res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(value)}; Path=/api/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`);
const whereFrom = req => String((req.headers && (req.headers['x-real-ip'] || req.headers['x-forwarded-for'])) || 'here').split(',')[0].trim();

/* wallet addresses from a box: one per line, or separated by commas or spaces */
export function parseWallets(v) {
  const list = (Array.isArray(v) ? v : String(v || '').split(/[\s,]+/)).map(s => String(s).trim()).filter(Boolean);
  const bad = list.filter(s => !isAddress(s));
  if (bad.length) throw new HttpError(400, `${bad.length === 1 ? 'This isn’t a wallet address' : 'These aren’t wallet addresses'}: ${bad.slice(0, 3).join(', ')}`);
  const out = [...new Set(list)];
  if (out.length > 100) throw new HttpError(400, 'That’s more than 100 wallets.');
  return out;
}

/* ---------- the owner's buyback & burn share ---------- */
const b0Cache = new Map();                                  // mint → reset's side of its block0 tax (fixed after settle)
async function block0Partner(c) {
  if (c.block0PartnerLamports != null) return BigInt(c.block0PartnerLamports);
  if (!b0Cache.has(c.mint)) { const { data } = await readJson(coinPath(c.mint)); b0Cache.set(c.mint, BigInt((data && data.block0PartnerLamports) || 0)); }
  return b0Cache.get(c.mint);
}
/* per coin, read live from its pool: what's in reset's side, how much of it is the holders', and what's yours */
async function feeView(S, coins, ledger, house = '') {
  const rows = [], list = coins.filter(c => c.pool);
  for (let i = 0; i < list.length; i += 5) {
    rows.push(...await Promise.all(list.slice(i, i + 5).map(async c => {
      const r = await S.client().state.getPool(new S.L.w3.PublicKey(c.pool));
      const ps = r && (r.poolState || r);
      if (!ps) return { mint: c.mint, symbol: c.symbol, error: 'Pool not found' };
      const mine = (ledger.coins || {})[c.mint] || {};
      const share = c.mint === house ? { reserved: 0n, yours: BigInt(ps.partnerQuoteFee.toString()) }   // $RESET: all of it is yours, holders take no share
        : ownerShare({ partnerNow: ps.partnerQuoteFee.toString(), totalTrading: ps.metrics ? ps.metrics.totalTradingQuoteFee.toString() : 0, partnerClaimed: mine.partnerClaimed || 0, holdersPaid: mine.holders || 0, block0Partner: await block0Partner(c) });
      // amounts are in the coin's pairing token (lamports for SOL); quote says which, when it isn't SOL
      return { mint: c.mint, symbol: c.symbol, pool: c.pool, baseMint: c.mint, inPool: ps.partnerQuoteFee.toString(), forHolders: share.reserved.toString(), yours: share.yours.toString(), claimed: String(mine.yours || '0'), ...(c.quote ? { quote: c.quote } : {}) };
    })));
  }
  return rows;
}
async function feesFor(S, coins) {
  const ledger = (await readJson(CLAIMS).catch(() => ({ data: null }))).data || {};
  const rows = await feeView(S, coins, ledger, (await settings()).houseMint || '');
  const t = String(process.env.RESET_TREASURY || '').trim(), k = resetKey();
  return {
    coins: rows, min: MIN_CLAIM,
    to: treasuryAddress(), toWallet: isAddress(t) && (!k || t !== k.address),           // false: it stays in reset's wallet
    total: rows.filter(r => !r.quote).reduce((a, r) => a + BigInt(r.yours || 0), 0n).toString(),   // SOL only: other pairing tokens are listed per coin
    claimable: rows.filter(worthClaiming).length,
    log: (ledger.log || []).filter(x => x.kind !== 'holders').slice(0, 10),            // the bot's claims for holders show under Holder payouts
  };
}

/* SOL: at least MIN_CLAIM lamports. Another pairing token: anything at all (its own units can't be compared to SOL's) */
const worthClaiming = r => BigInt(r.yours || 0) >= (r.quote ? 1n : BigInt(MIN_CLAIM));

/* The holders' share of one coin, claimed into your wallet instead of paid out: for test coins, or coins whose holders
   you don't mean to pay. Only while payouts are off (the bot claims that share itself when they're on). It's written
   into the record as the holders' money taken, so the bot never counts it as still in the pool, and your own share
   (Yours) stays what it was. */
async function claimHolders(mint) {
  const S = await solana(), a = S.authority();
  if (!a) throw new HttpError(503, 'Add RESET_KEY in Vercel first.');
  if ((await settings()).payouts === 'on') throw new HttpError(409, 'Payouts are on, so the bot is paying this share to holders. Turn payouts off first.');
  const now = Date.now();
  await update(CLAIMS, cur => {
    const c = cur || {};
    if (c.lock && now - c.lock.at < LOCK_MS) throw new HttpError(409, 'A claim is already running. Try again in a minute.');
    return { ...c, lock: { at: now } };
  }, 'Admin: holders’ share claim started');
  try {
    const { data: idx } = await readJson(INDEX);
    const coin = ((idx && idx.coins) || []).find(c => c.mint === mint);
    if (!coin || !coin.pool) throw new HttpError(404, 'That coin isn’t one of reset’s.');
    const fees = await feesFor(S, [coin]);
    const r = fees.coins[0];
    if (!r || r.error) throw new HttpError(502, (r && r.error) || 'Couldn’t read that coin’s pool.');
    const amount = BigInt(r.forHolders || 0);
    if (amount <= 0n) throw new HttpError(400, 'There’s no holders’ share in that pool right now.');
    const to = new S.L.w3.PublicKey(fees.to);
    const { tx, lastValidBlockHeight } = await buildPartnerClaim(S.L, { conn: S.conn(), client: S.client(), authority: a.publicKey, treasury: to, pool: new S.L.w3.PublicKey(r.pool), baseMint: new S.L.w3.PublicKey(r.baseMint), lamports: amount, quote: r.quote || null });
    tx.sign(a);
    const sig = await S.sendAndConfirm(tx, lastValidBlockHeight);
    await update(CLAIMS, cur => {
      const c = cur || {}, coins = { ...(c.coins || {}) }, m = coins[r.mint] || {};
      coins[r.mint] = { ...m, partnerClaimed: (BigInt(m.partnerClaimed || 0) + amount).toString(), holders: (BigInt(m.holders || 0) + amount).toString(), holderSigs: [sig, ...(m.holderSigs || [])].slice(0, 200) };
      return { ...c, coins, log: [{ t: Date.now(), kind: 'holdersToYou', mint: r.mint, symbol: r.symbol, lamports: amount.toString(), sig, to: fees.to, ...(r.quote ? { quote: r.quote } : {}) }, ...(c.log || [])].slice(0, 200) };
    }, `Admin: claimed $${r.symbol}'s holders' share (${amount}) to the owner`);
    return { mint: r.mint, symbol: r.symbol, lamports: amount.toString(), sig, ...(r.quote ? { quote: r.quote } : {}) };
  } finally {
    await update(CLAIMS, cur => ({ ...(cur || {}), lock: { at: 0 } }), 'Admin: claim finished').catch(() => {});
  }
}

/* one claim run: up to CLAIMS_PER_RUN coins, each its own transaction, each written to the record as soon as it lands */
async function claimAll() {
  const S = await solana(), a = S.authority();
  if (!a) throw new HttpError(503, 'Add RESET_KEY in Vercel first.');
  const now = Date.now();
  await update(CLAIMS, cur => {
    const c = cur || {};
    if (c.lock && now - c.lock.at < LOCK_MS) throw new HttpError(409, 'A claim is already running. Try again in a minute.');
    return { ...c, lock: { at: now } };
  }, 'Admin: claim started');
  const done = [];
  let error = '';
  try {
    const { data: idx } = await readJson(INDEX);
    const fees = await feesFor(S, (idx && idx.coins) || []);
    const todo = fees.coins.filter(worthClaiming).slice(0, CLAIMS_PER_RUN);
    if (!todo.length) throw new HttpError(400, 'Nothing to claim yet: no coin has 0.0001 SOL or more for you.');
    const to = new S.L.w3.PublicKey(fees.to);
    if (fees.toWallet) {
      const bal = await S.conn().getBalance(to, 'confirmed');
      const sols = todo.filter(r => !r.quote);
      const smallest = sols.length ? sols.reduce((m, r) => (BigInt(r.yours) < m ? BigInt(r.yours) : m), BigInt(sols[0].yours)) : null;
      if (bal === 0 && smallest != null && smallest < 890_880n) throw new HttpError(400, 'Your wallet (RESET_TREASURY) is empty, and Solana won’t send an empty wallet less than 0.00089 SOL. Put a little SOL in it first.');
    }
    for (const r of todo) {
      const lamports = BigInt(r.yours);
      const { tx, lastValidBlockHeight } = await buildPartnerClaim(S.L, { conn: S.conn(), client: S.client(), authority: a.publicKey, treasury: to, pool: new S.L.w3.PublicKey(r.pool), baseMint: new S.L.w3.PublicKey(r.baseMint), lamports, quote: r.quote || null });
      tx.sign(a);
      const sig = await S.sendAndConfirm(tx, lastValidBlockHeight);
      done.push({ mint: r.mint, symbol: r.symbol, lamports: lamports.toString(), sig, ...(r.quote ? { quote: r.quote } : {}) });
      await update(CLAIMS, cur => {
        const c = cur || {}, coins = { ...(c.coins || {}) }, m = coins[r.mint] || {};
        coins[r.mint] = { ...m, partnerClaimed: (BigInt(m.partnerClaimed || 0) + lamports).toString(), yours: (BigInt(m.yours || 0) + lamports).toString() };
        return { ...c, coins, log: [{ t: Date.now(), mint: r.mint, symbol: r.symbol, lamports: lamports.toString(), sig, to: fees.to, ...(r.quote ? { quote: r.quote } : {}) }, ...(c.log || [])].slice(0, 200) };
      }, `Admin: claimed ${lamports} lamports of $${r.symbol}'s buyback & burn share`);
    }
  } catch (e) {
    if (!done.length) throw e;
    error = e.message || 'A claim failed.';                 // some went through: say which, and what stopped the rest
  } finally {
    await update(CLAIMS, cur => ({ ...(cur || {}), lock: { at: 0 } }), 'Admin: claim finished').catch(() => {});
  }
  return { done, error };
}

/* Start over (for testing): every coin, proposal, claim record, payout report, buyback, stat and launch config goes,
   in one commit, after a copy is kept in backups/<date>/ on the meta branch. Settings stay; the hidden list is emptied
   and resetAt tells the payout bot to forget the old coins. Nothing on Solana changes: pools, fees still in them and
   deposits still held stay where they are. Waits for a running claim, and holds the claim lock while it clears. */
async function resetAll() {
  const now = Date.now();
  await update(CLAIMS, cur => {
    const c = cur || {};
    if (c.lock && now - c.lock.at < LOCK_MS) throw new HttpError(409, 'A claim is running. Try again in a minute.');
    return { ...c, lock: { at: now } };
  }, 'Admin: reset started');
  let r;
  try {
    r = await clearRegistry({ keep: [SETTINGS_PATH], stamp: new Date(now).toISOString().replace(/[:.]/g, '-'), message: 'Admin: reset every coin and stat (backup in backups/)' });
  } catch (e) {
    await update(CLAIMS, cur => ({ ...(cur || {}), lock: { at: 0 } }), 'Admin: reset failed').catch(() => {});
    throw e;
  }
  await saveSettings(s => ({ ...s, hidden: [], resetAt: now }), 'Admin: reset');
  b0Cache.clear();
  return r;
}

/* proposal deposits: what reset's wallet is holding for proposals, and every refund. Deposits of proposals that
   closed are sent back here too, a few per look, in case nobody opened the coin's page since. */
const OWED = ['held', 'sending', 'failed'];
async function depositsView(S) {
  let list = ((await readJson(DEPOSITS)).data || {}).list || [];
  const due = S && S.authority() ? list.filter(r => OWED.includes(r.state) && (r.status !== 'open' || (r.endsAt && Date.now() > r.endsAt))).slice(0, 3) : [];
  for (const r of due) {
    try {
      const coin = await stakeCoin(r.mint);
      const p = await findProp(r.mint, r.id);
      if (p) await settle(S, coin, [p], { most: 1, waitMs: 4000 });
    } catch (e) { console.error('deposit', r.id, e); }
  }
  if (due.length) list = ((await readJson(DEPOSITS)).data || {}).list || [];
  const held = list.filter(r => OWED.includes(r.state)).reduce((a, r) => a + BigInt(r.lamports || 0), 0n);
  return { held: held.toString(), count: list.filter(r => OWED.includes(r.state)).length, rows: list.filter(r => r.state !== 'unpaid').slice(0, 60) };
}

/* everything the panel shows. Each check is read live; none of them is remembered or made up. */
async function overview() {
  const set = await settings(true);
  const checks = [];

  let codeError = '';
  try { await solana(); } catch (e) { codeError = e.message; }
  checks.push({ id: 'code', title: 'Server code', state: codeError ? 'bad' : 'ok', text: codeError || 'The Solana and Meteora code loads.' });

  const k = resetKey();
  let sol = null;
  if (k) sol = await rpc('getBalance', [k.address, { commitment: 'confirmed' }]).then(r => r.value / 1e9).catch(() => null);
  checks.push({
    id: 'wallet', title: 'reset’s wallet', address: k ? k.address : null, sol,
    state: !k ? 'bad' : sol == null ? 'warn' : sol < 0.02 ? 'warn' : 'ok',
    text: !k ? (String(process.env.RESET_KEY || '').trim() ? 'RESET_KEY in Vercel isn’t a valid private key. Paste it exactly as Phantom exports it, then redeploy.' : 'Add RESET_KEY in Vercel, then redeploy.')
      : sol == null ? 'Couldn’t read its balance from Solana right now.'
      : sol < 0.02 ? 'Low on SOL. It pays the small fees after each launch and for each change, so keep about 0.1 SOL in it.'
      : 'It pays the small fees after each launch and for each change.',
  });

  let coins = [], storeError = '';
  if (!process.env.GITHUB_TOKEN) storeError = 'Add GITHUB_TOKEN in Vercel, then redeploy.';
  else {
    try { const { data } = await readJson(INDEX); coins = (data && data.coins) || []; }
    catch (e) { storeError = e.message; }
  }
  let where = '';
  try { where = repo(); } catch { /* the error above says why */ }
  checks.push({ id: 'storage', title: 'Storage', state: storeError ? 'bad' : 'ok', text: storeError || `Pictures, the coin list and proposals are saved in ${where}, on its meta branch.` });

  /* every RPC link, each asked on its own; the panel shows a link only as its host and last 4 characters */
  const slots = rpcSlots(), used = slots.filter(x => x.url);
  const seen = new Set();
  const rpcs = await Promise.all(slots.map(async x => {
    if (!x.set) return { name: x.name, state: 'unset' };
    if (!x.url) return { name: x.name, state: 'bad', text: 'Isn’t a link: it should start with https://' };
    if (seen.has(x.url)) return { name: x.name, link: maskRpc(x.url), state: 'warn', text: 'The same link as one above.' };
    seen.add(x.url);
    return { name: x.name, link: maskRpc(x.url), ...(await checkRpc(x.url)) };
  }));
  const working = rpcs.filter(x => x.state === 'ok').length;
  if (!used.length) {
    const pub = await checkRpc(PUBLIC_RPC);
    checks.push({ id: 'rpc', title: 'Solana RPC', state: pub.state === 'ok' ? 'warn' : 'bad', text: pub.state === 'ok' ? 'Using the free public RPC. Add RPC_URL in Vercel (a Helius link) for steadier launches.' : `The free public RPC: ${pub.text}` });
  } else {
    checks.push({ id: 'rpc', title: 'Solana RPC', state: !working ? 'bad' : working < used.length ? 'warn' : 'ok',
      text: !working ? 'None of your RPC links answers. See RPC links below.' : `${working} of ${seen.size} link${seen.size === 1 ? '' : 's'} answer${working === 1 ? 's' : ''}. When one runs out, calls move to the next by themselves.` });
  }

  const st = status(codeError, set);
  checks.push({
    id: 'launch', title: 'Launching', state: st.launch ? 'ok' : 'bad',
    text: st.launch ? (set.open ? 'Open to everyone.' : `Only ${set.allowed.length === 1 ? 'one wallet' : `${set.allowed.length} wallets`} can launch.`)
      : !set.open && !set.allowed.length && st.reason === 'Launching isn’t open yet.' ? 'Closed. Choose who can launch below.' : st.reason,
  });

  /* holder payouts: the bot on Railway reports to reg/payouts.json after every round (and at least hourly) */
  let report = null;
  if (!storeError) { try { report = (await readJson(PAYOUTS)).data; } catch { /* shown as no report */ } }
  const age = report && report.at ? Math.round((Date.now() - report.at) / 60_000) : null;
  const wallet = report && report.wallet ? ` Paying from ${report.wallet.slice(0, 4)}…${report.wallet.slice(-4)}.` : '';
  checks.push(set.payouts === 'off'
    ? { id: 'payouts', title: 'Holder payouts', state: 'warn', text: 'Off. The holders’ 40% builds up in each pool until you turn payouts on below.' }
    : !report ? { id: 'payouts', title: 'Holder payouts', state: 'bad', text: 'The payout bot hasn’t reported yet. Set it up on Railway (README → Holder payouts); it reports within an hour.' }
    : age > 75 ? { id: 'payouts', title: 'Holder payouts', state: 'bad', text: `No report from the payout bot for ${age} minutes. Check it on Railway.` }
    : report.error ? { id: 'payouts', title: 'Holder payouts', state: 'bad', text: report.error }
    : set.payouts === 'test' ? { id: 'payouts', title: 'Holder payouts', state: 'warn', text: `Test: every hour the bot works out who it would pay, below, and sends nothing.${wallet}` }
    : { id: 'payouts', title: 'Holder payouts', state: 'ok', text: `On: the holders’ 40% is paid out every hour.${wallet}` });

  let fees = null;
  if (!codeError && !storeError) {
    try { fees = await feesFor(await solana(), coins); }
    catch (e) { fees = { error: `Couldn’t read the pools: ${e.message}` }; }
  }

  let buybacks = null;
  if (!storeError) buybacks = buybackView((await readJson(BUYBACKS).catch(() => ({ data: null }))).data);
  let deposits = null;
  if (!storeError) {
    try { deposits = await depositsView(codeError ? null : await solana()); }
    catch (e) { deposits = { error: `Couldn’t read the deposits: ${e.message}` }; }
  }

  /* the wallets, by job. Only addresses: private keys stay in Vercel and Railway. */
  const bal = a => (a ? rpc('getBalance', [a, { commitment: 'confirmed' }]).then(r => r.value / 1e9).catch(() => null) : Promise.resolve(null));
  const t = String(process.env.RESET_TREASURY || '').trim(), dk = depositKey(), ownDeposits = !!String(process.env.PROPOSALS_KEY || '').trim();
  const hk = deployKey(), deployBad = !hk && !!String(process.env.RESET_DEPLOY_KEY || '').trim();
  const roles = [
    { id: 'launch', title: 'Launch wallet', env: 'RESET_KEY', where: 'Vercel and Railway', address: k ? k.address : null,
      text: !k ? 'Not set.' : 'Co-signs every launch and is each pool’s fee claimer: your share and the holders’ share both wait in the pool until claimed. Pays the small fees, so keep about 0.1 SOL in it.' },
    { id: 'fees', title: 'Your 10%', env: 'RESET_TREASURY', where: 'Vercel and Railway (address only)', address: treasuryAddress(),
      text: isAddress(t) ? 'Where your share goes when you press Claim, and the block0 tax.' : 'RESET_TREASURY isn’t set, so your share stays in the launch wallet.' },
    { id: 'holders', title: 'Holder payouts', env: 'PAYOUT_KEY', where: 'Railway', address: (report && report.wallet) || null,
      text: report && report.wallet ? 'The bot claims the holders’ share into this wallet and pays holders from it. Address from the bot’s last report.' : 'Shows once the bot on Railway reports.' },
    { id: 'proposals', title: 'Proposals', env: 'PROPOSALS_KEY', where: 'Vercel', address: dk ? dk.address : null,
      text: !dk ? (ownDeposits ? 'PROPOSALS_KEY in Vercel isn’t a valid private key.' : 'Not set.') : `${ownDeposits ? 'Holds' : 'PROPOSALS_KEY isn’t set, so the launch wallet holds'} proposal deposits and sends them back.${deposits && !deposits.error && BigInt(deposits.held || 0) > 0n ? ` ${(Number(deposits.held) / 1e9).toFixed(3)} SOL of it is deposits.` : ''}` },
    hk ? { id: 'deployer', title: '$RESET deployer', env: 'RESET_DEPLOY_KEY', where: 'Vercel', address: hk.address,
      text: 'The wallet $RESET is launched from. Its key lets you claim $RESET’s creator fees under $RESET below; they stay in this wallet.' }
      : { id: 'deployer', title: '$RESET deployer', env: '', where: 'set below (address only)', address: set.houseDev || null,
        text: deployBad ? 'RESET_DEPLOY_KEY in Vercel isn’t a valid private key.' : set.houseDev ? 'The wallet that launches $RESET. Add its key as RESET_DEPLOY_KEY in Vercel to claim its fees here.' : 'Paste it below, or add its key as RESET_DEPLOY_KEY in Vercel.' },
  ];
  const wallets = await Promise.all(roles.map(async r => ({ ...r, sol: await bal(r.address) })));

  /* $RESET's own pool: what its creator side holds, for the deployer to claim */
  let house = null;
  if (set.houseMint) {
    try {
      const hf = await houseFees(await solana(), set.houseMint, coins);
      house = hf ? { ...hf, deployer: hk ? hk.address : null } : { missing: true };
    } catch (e) { house = { error: `Couldn’t read $RESET’s pool: ${e.message}` }; }
  }

  const hidden = new Set(set.hidden);
  return {
    wallets, rpcs, house,
    checks, fees, deposits, buybacks,
    payouts: { mode: set.payouts, report: report && { at: report.at, mode: report.mode, wallet: report.wallet, walletLamports: report.walletLamports, books: report.books, error: report.error || '', lastRoundAt: report.lastRoundAt || 0,
      coins: Object.entries(report.coins || {}).map(([mint, c]) => ({ mint, symbol: c.symbol, paid: c.paid, waiting: String(BigInt(c.owed || 0) + BigInt(c.pot || 0)), sending: c.sending || 0, error: c.error || '', quiet: !!c.quiet, preview: c.preview || null, last: (c.recent || [])[0] || null }))
        .sort((x, y) => (!!y.error - !!x.error) || (x.quiet - y.quiet) || (BigInt(y.paid || 0) > BigInt(x.paid || 0) ? 1 : BigInt(y.paid || 0) < BigInt(x.paid || 0) ? -1 : 0)) } },   // problems first, then the coins paying most
    settings: { open: set.open, allowed: set.allowed, houseMint: set.houseMint, from: set.from, depositSol: set.depositSol, houseDev: set.houseDev, resetAt: set.resetAt },
    coins: coins.map(c => ({ mint: c.mint, name: c.name, symbol: c.symbol, image: c.image, createdAt: c.createdAt, dev: c.dev, hidden: hidden.has(c.mint) })),
    server: { node: process.version, commit: String(process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7) },
  };
}

export default route(async (req, res) => {
  const ready = !!process.env.ADMIN_PASSWORD;
  if (req.method === 'GET') {
    if (!validSession(cookieOf(req))) return send(res, 401, { error: 'Log in.', ready });
    return send(res, 200, await overview());
  }
  if (req.method !== 'POST') throw new HttpError(405, 'Use GET or POST.');
  const b = await readBody(req);

  if (b.action === 'login') {
    if (!ready) throw new HttpError(503, 'Add ADMIN_PASSWORD in Vercel, then redeploy.');
    const now = Date.now(), from = whereFrom(req), r = tries.get(from);
    if (r && now - r.since < TRY_WINDOW && r.n >= MAX_TRIES) throw new HttpError(429, 'Too many tries. Wait 15 minutes, then try again.');
    if (!passwordOk(b.password)) {
      if (!r || now - r.since >= TRY_WINDOW) tries.set(from, { n: 1, since: now }); else r.n++;
      await new Promise(ok => setTimeout(ok, 400));
      throw new HttpError(401, 'That password isn’t right.');
    }
    tries.delete(from);
    setCookie(res, makeSession(now), HOURS * 3600);
    return send(res, 200, await overview());
  }
  if (b.action === 'logout') { setCookie(res, '', 0); return send(res, 200, { ok: true }); }

  if (!validSession(cookieOf(req))) throw new HttpError(401, 'You were logged out. Log in again.');

  if (b.action === 'launches') {
    const open = b.open === true, allowed = parseWallets(b.allowed);
    await saveSettings(s => ({ ...s, open, allowed }), open ? 'Admin: launching open to everyone' : `Admin: launching for ${allowed.length} wallet(s)`);
  } else if (b.action === 'house') {
    const m = String(b.houseMint || '').trim();
    if (m && !isAddress(m)) throw new HttpError(400, 'That isn’t a coin address.');
    await saveSettings(s => ({ ...s, houseMint: m }), m ? 'Admin: $RESET CA set' : 'Admin: $RESET CA cleared');
  } else if (b.action === 'hide') {
    const m = String(b.mint || '');
    if (!isAddress(m)) throw new HttpError(400, 'That isn’t a coin address.');
    const hide = b.hidden === true;
    await saveSettings(s => {
      const list = new Set(Array.isArray(s.hidden) ? s.hidden : []);
      if (hide) list.add(m); else list.delete(m);
      return { ...s, hidden: [...list] };
    }, hide ? `Admin: hid ${m}` : `Admin: showed ${m} again`);
  } else if (b.action === 'payouts') {
    const mode = String(b.mode || '');
    if (!['off', 'test', 'on'].includes(mode)) throw new HttpError(400, 'Pick Off, Test or On.');
    await saveSettings(s => ({ ...s, payouts: mode }), `Admin: holder payouts ${mode}`);
  } else if (b.action === 'buyback-add') {
    const sigs = [...new Set((Array.isArray(b.sigs) ? b.sigs : String(b.sigs || '').split(/[\s,]+/)).map(x => String(x).trim().replace(/^https?:\/\/\S*\/tx\//, '').replace(/[?#].*$/, '')).filter(Boolean))];
    if (!sigs.length) throw new HttpError(400, 'Paste the transaction (or the buy and the burn).');
    if (sigs.length > 4) throw new HttpError(400, 'At most four transactions per buyback.');
    if (sigs.some(x => !TX_SIG.test(x))) throw new HttpError(400, 'That isn’t a transaction signature (or a Solscan link to one).');
    const mint = (await settings()).houseMint;
    if (!mint) throw new HttpError(409, 'Set $RESET’s CA above first.');
    const have = ((await readJson(BUYBACKS)).data || {}).list || [];
    if (sigs.some(x => have.some(y => y.sigs.includes(x)))) throw new HttpError(409, 'That transaction is already logged.');
    const bb = await makeBuyback(sigs, mint);
    await update(BUYBACKS, cur => {
      const list = (cur && cur.list) || [];
      if (sigs.some(x => list.some(y => y.sigs.includes(x)))) throw new HttpError(409, 'That transaction is already logged.');
      return { list: [bb, ...list].slice(0, 1000) };
    }, `Buyback logged: ${bb.burned} raw $RESET burned`);
    return send(res, 200, { ...(await overview()), added: bb });
  } else if (b.action === 'buyback-remove') {
    const id = String(b.id || '');
    await update(BUYBACKS, cur => {
      const list = (cur && cur.list) || [];
      if (!list.some(x => x.id === id)) return undefined;
      return { list: list.filter(x => x.id !== id) };
    }, `Buyback ${id} taken off the list`);
    return send(res, 200, await overview());
  } else if (b.action === 'refund') {
    const m = String(b.mint || ''), id = String(b.id || '');
    const S = await solana();
    if (!S.authority()) throw new HttpError(503, 'Add RESET_KEY in Vercel first.');
    const coin = await stakeCoin(m);
    const p = await findProp(m, id);
    if (!p || !p.deposit) throw new HttpError(404, 'That proposal has no deposit.');
    if (!closed(statusOf(p))) throw new HttpError(409, 'That proposal is still waiting for the dev. Its deposit goes back once it closes.');
    const d = await refund(S, coin, p, p.deposit.why || 'admin', { waitMs: 20_000 });
    return send(res, 200, { ...(await overview()), refunded: d ? d.state : null });
  } else if (b.action === 'deposit') {
    const v = Number(b.sol);
    if (!(v >= 0.001 && v <= 1000)) throw new HttpError(400, 'Pick an amount from 0.001 to 1000 SOL.');
    const sol = Math.round(v * 1e9) / 1e9;
    await saveSettings(s => ({ ...s, depositSol: sol }), `Admin: proposal deposit ${sol} SOL`);
  } else if (b.action === 'houseDev') {
    const a = String(b.address || '').trim();
    if (a && !isAddress(a)) throw new HttpError(400, 'That isn’t a wallet address.');
    await saveSettings(s => ({ ...s, houseDev: a }), a ? 'Admin: $RESET deployer set' : 'Admin: $RESET deployer cleared');
  } else if (b.action === 'claimHouse') {
    const set = await settings();
    if (!set.houseMint) throw new HttpError(409, 'Set $RESET’s CA first.');
    const { data } = await readJson(INDEX);
    let r;
    try { r = await claimHouseCreator(await solana(), set.houseMint, (data && data.coins) || []); }
    catch (e) { throw e instanceof HttpError ? e : new HttpError(e.status || 502, e.message); }
    return send(res, 200, { ...(await overview()), claimedHouse: r });
  } else if (b.action === 'resetAll') {
    if (b.confirm !== 'RESET') throw new HttpError(400, 'Type RESET to confirm.');
    const r = await resetAll();
    return send(res, 200, { ...(await overview()), reset: r });
  } else if (b.action === 'claimHolders') {
    if (!isAddress(String(b.mint || ''))) throw new HttpError(400, 'That coin address isn’t valid.');
    const r = await claimHolders(String(b.mint));
    return send(res, 200, { ...(await overview()), claimedHolders: r });
  } else if (b.action === 'claim') {
    const r = await claimAll();
    return send(res, 200, { ...(await overview()), claimed: r.done, claimError: r.error });
  } else throw new HttpError(400, 'Unknown action.');

  return send(res, 200, await overview());
}, { cors: false });
