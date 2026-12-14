/* Server settings, all from Vercel environment variables (never from the page):
   RESET_KEY        reset's own wallet, as a private key (base58 like Phantom exports it, or a [1,2,…] array).
                    It co-creates every launch, takes the block0 tax, holds the rename rights on Stake coins and
                    pays the small fees for those steps. Keep a little SOL in it (0.1 is plenty to start).
   RESET_TREASURY   optional: where the block0 tax goes. Defaults to RESET_KEY's own address.
   GITHUB_TOKEN     a GitHub token with Contents: Read and write on this repo (pictures, coin list, proposals).
   GITHUB_REPO      optional "owner/name"; Vercel fills it in when the repo is linked.
   RPC_URL          optional Solana RPC (a Helius or similar link). Defaults to the free publicnode one.
   RPC_URL_2 … RPC_URL_9  optional spare RPC links (more Helius keys). When one runs out of credits or is rate
                    limited, every call moves on to the next by itself (rpcFetch below).
   PROPOSALS_KEY    optional: the wallet that holds proposal deposits and sends them back, as a private key. Without
                    it, RESET_KEY's wallet does.
   RESET_DEPLOY_KEY optional: the wallet $RESET is launched from, as a private key. Only used to claim $RESET's creator
                    fees from the admin panel (they stay in that wallet).
   OPEN             set to 1 to let anyone launch. Until then only ALLOWED_WALLETS can.
   ALLOWED_WALLETS  wallet addresses allowed to launch and upload while OPEN isn't 1, separated by commas.
   HOUSE_MINT       optional: $RESET's address once it's live, for the Explore page.

   This file loads nothing heavy. The Solana and Meteora libraries live in sol.js, and only the routes that build or
   send transactions load them, through solana() below. So the coin list, uploads and the RPC pass-through keep
   working even if those libraries ever fail to load, and when they do, the error says why. */
import crypto from 'crypto';
import { HttpError } from './http.js';

/* ---------- RPC links, with failover ----------
   RPC_URL, then RPC_URL_2 … RPC_URL_9. Every call goes to the first link that isn't resting. A link that answers
   "out of credits", "rate limited", "not allowed" or a server error rests for a while (a minute for a rate limit, ten
   for the rest) and the same call is sent to the next one, so a key running out never stops the site. */
export const PUBLIC_RPC = 'https://solana-rpc.publicnode.com';
export const RPC_NAMES = ['RPC_URL', ...Array.from({ length: 8 }, (_, i) => `RPC_URL_${i + 2}`)];
/* every RPC variable, set or not: { name, url } (url '' when unset, or not a link) */
export const rpcSlots = (env = process.env) => RPC_NAMES.map(name => {
  const v = String(env[name] || '').trim();
  return { name, url: /^https?:\/\//.test(v) ? v : '', set: !!v };
});
export function rpcLinks(env = process.env) {
  const uniq = [...new Set(rpcSlots(env).map(x => x.url).filter(Boolean))];
  return uniq.length ? uniq : [PUBLIC_RPC];
}
/* a link as the admin panel shows it: the host and the last 4 characters, never the key */
export function maskRpc(url) {
  const s = String(url || '');
  let host = '';
  try { host = new URL(s).host; } catch { return '…' + s.slice(-4); }
  const rest = s.slice(s.indexOf(host) + host.length).replace(/^\/+$/, '');
  return rest.length > 4 ? `${host} …${s.slice(-4)}` : host;
}
/* one link's answer to getSlot, on its own (no failover): for the admin panel */
export async function checkRpc(url, { fetchImpl = fetch, ms = 6000 } = {}) {
  const t0 = Date.now();
  try {
    const r = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSlot', params: [{ commitment: 'confirmed' }] }), signal: AbortSignal.timeout(ms) });
    const text = await r.text();
    if (spent(r.status, text)) return { state: 'bad', text: r.status === 200 || r.status === 429 ? 'Out of credits or rate limited.' : r.status === 401 || r.status === 403 ? `Key refused (HTTP ${r.status}).` : `HTTP ${r.status}.` };
    let j = {};
    try { j = JSON.parse(text); } catch { /* below */ }
    if (j.error) return { state: 'bad', text: String(j.error.message || 'Error').slice(0, 120) };
    if (!(j.result > 0)) return { state: 'bad', text: `Unexpected answer (HTTP ${r.status}).` };
    return { state: 'ok', text: `Answers (${Date.now() - t0} ms).` };
  } catch (e) {
    return { state: 'bad', text: /abort|timeout/i.test(String(e && e.name) + String(e && e.message)) ? 'No answer within 6 seconds.' : `Couldn’t reach it: ${String((e && e.message) || e).slice(0, 100)}` };
  }
}
export const RPC_URLS = rpcLinks();
export const RPC_URL = RPC_URLS[0];
const health = new Map();                                   // link → { until, error, okAt }
const rest = (url, ms, error) => health.set(url, { ...(health.get(url) || {}), until: Date.now() + ms, error });
export const rpcHealth = () => RPC_URLS.map((url, i) => ({ i, url, ...(health.get(url) || {}) }));
/* the links in the order to try: those not resting first, then the one that's been resting longest */
export function rpcOrder(now = Date.now(), links = RPC_URLS) {
  const up = links.filter(u => !((health.get(u) || {}).until > now));
  return up.length ? up : [...links].sort((a, b) => ((health.get(a) || {}).until || 0) - ((health.get(b) || {}).until || 0));
}
/* is this answer the link saying "not me right now"? (a 2xx JSON-RPC error about credits or limits counts too) */
export function spent(status, text) {
  if ([401, 402, 403, 429].includes(status) || status >= 500) return status === 429 ? 60_000 : 10 * 60_000;
  if (status === 200 && text && text[0] === '{') {
    try {
      const e = JSON.parse(text).error;
      if (e && (e.code === -32429 || /credit|rate.?limit|too many requests|quota|max usage|exceeded/i.test(String(e.message || '')))) return 60_000;
    } catch { /* not JSON: pass it on */ }
  }
  return 0;
}
/* POST a JSON-RPC body (a string) to the first working link. Returns a Response, like fetch. */
export async function rpcFetch(body, { fetchImpl = fetch, links = RPC_URLS } = {}) {
  let last = null, lastErr = null;
  for (const url of rpcOrder(Date.now(), links)) {
    try {
      const r = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      const text = await r.text();
      const ms = spent(r.status, text);
      if (ms) { rest(url, ms, `${r.status === 200 ? 'out of credits or rate limited' : `HTTP ${r.status}`}`); last = { status: r.status, text }; continue; }
      health.set(url, { okAt: Date.now() });
      return new Response(text, { status: r.status, headers: { 'Content-Type': 'application/json' } });
    } catch (e) { rest(url, 30_000, String((e && e.message) || e).slice(0, 120)); lastErr = e; }
  }
  if (last) return new Response(last.text, { status: last.status, headers: { 'Content-Type': 'application/json' } });
  throw lastErr || new Error('No Solana RPC answered.');
}

/* Sending a transaction: to every working link at once, and the free public one too, so each send has several ways
   to reach the validator that's producing blocks. Sending the same signed transaction more than once is harmless:
   it can only land once. The first link that takes it answers; when none does, the first refusal is passed on (a
   transaction the RPC refuses after its own test run gets the same answer everywhere). */
export async function rpcBroadcast(body, { fetchImpl = fetch, links = RPC_URLS } = {}) {
  const targets = [...new Set([...rpcOrder(Date.now(), links).filter(u => !((health.get(u) || {}).until > Date.now())), PUBLIC_RPC])];
  if (targets.length < 2) return rpcFetch(body, { fetchImpl, links });
  const answers = targets.map(url => fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(8000) })
    .then(async r => {
      const text = await r.text();
      const ms = spent(r.status, text);
      if (ms && url !== PUBLIC_RPC) rest(url, ms, `${r.status === 200 ? 'out of credits or rate limited' : `HTTP ${r.status}`}`);
      let j = null;
      try { j = JSON.parse(text); } catch { /* below */ }
      return { url, status: r.status, text, took: !ms && r.ok && j && j.result !== undefined && !j.error, said: !ms && r.ok && j && j.error ? 1 : 0 };
    }).catch(() => null));
  // the first link that takes it
  const first = await new Promise(done => {
    let left = answers.length;
    for (const a of answers) a.then(x => { if (x && x.took) done(x); if (--left === 0) done(null); });
  });
  if (first) return new Response(first.text, { status: first.status, headers: { 'Content-Type': 'application/json' } });
  const all = (await Promise.all(answers)).filter(Boolean);
  const said = all.find(x => x.said) || all[0];
  if (said) return new Response(said.text, { status: said.status, headers: { 'Content-Type': 'application/json' } });
  throw new Error('No Solana RPC answered.');
}
const isSend = body => { try { const j = JSON.parse(body); return !Array.isArray(j) && j && j.method === 'sendTransaction'; } catch { return false; } };
/* any JSON-RPC body: a send goes out through every link (rpcBroadcast), anything else to the first working link */
export const rpcAny = (body, opts) => (isSend(body) ? rpcBroadcast(body, opts) : rpcFetch(body, opts));

export async function rpc(method, params) {
  const r = await rpcFetch(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }));
  const j = await r.json().catch(() => ({}));
  if (j.error) throw new Error(`RPC ${method}: ${j.error.message}`);
  return j.result;
}

/* the Solana and Meteora libraries (sol.js), loaded the first time a route needs them */
let solP = null;
export function solana() {
  return (solP ||= import('./sol.js').catch(e => {
    solP = null;
    console.error(e);
    const why = String((e && e.message) || e).split('\n')[0].slice(0, 240);
    throw new HttpError(500, `The server couldn’t load its Solana code (${why}).`);
  }));
}

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function b58decode(s) {
  let n = 0n;
  for (const ch of s) { const i = B58.indexOf(ch); if (i < 0) throw new Error('bad base58'); n = n * 58n + BigInt(i); }
  const bytes = [];
  while (n > 0n) { bytes.unshift(Number(n & 255n)); n >>= 8n; }
  for (const ch of s) { if (ch === '1') bytes.unshift(0); else break; }
  return Uint8Array.from(bytes);
}
export function b58encode(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b === 0) s = '1' + s; else break; }
  return s;
}

/* A Solana address: base58 for exactly 32 bytes (the same test @solana/web3.js's PublicKey makes). */
export const isAddress = s => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s) && (() => { try { return b58decode(s).length === 32; } catch { return false; } })();

/* reset's wallet from RESET_KEY, checked the way Keypair.fromSecretKey checks it: a 64-byte key is the 32-byte seed
   followed by the public key, and the seed has to produce that public key. Returns { secret, address } or null. */
export function parseKey(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  try {
    const bytes = s.startsWith('[') ? Uint8Array.from(JSON.parse(s)) : b58decode(s);
    if (bytes.length !== 64) return null;
    const priv = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(bytes.subarray(0, 32))]), format: 'der', type: 'pkcs8' });
    const pub = crypto.createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(-32);
    return pub.equals(Buffer.from(bytes.subarray(32))) ? { secret: bytes, address: b58encode(pub) } : null;
  } catch { return null; }
}
let _key = { raw: null, v: null };
export function resetKey() {
  const s = String(process.env.RESET_KEY || '').trim();
  if (_key.raw !== s) _key = { raw: s, v: parseKey(s) };
  return _key.v;
}
/* the wallet that holds proposal deposits: PROPOSALS_KEY, or RESET_KEY's when that isn't set */
let _dkey = { raw: null, v: null };
export function depositKey() {
  const s = String(process.env.PROPOSALS_KEY || '').trim();
  if (!s) return resetKey();
  if (_dkey.raw !== s) _dkey = { raw: s, v: parseKey(s) };
  return _dkey.v;
}
/* the wallet $RESET is launched from: RESET_DEPLOY_KEY, or null */
let _hkey = { raw: null, v: null };
export function deployKey() {
  const s = String(process.env.RESET_DEPLOY_KEY || '').trim();
  if (!s) return null;
  if (_hkey.raw !== s) _hkey = { raw: s, v: parseKey(s) };
  return _hkey.v;
}
/* where the block0 tax and your claims go: RESET_TREASURY, or reset's own wallet */
export function treasuryAddress() {
  const t = String(process.env.RESET_TREASURY || '').trim();
  if (isAddress(t)) return t;
  const k = resetKey();
  return k ? k.address : null;
}

/* Who can launch and $RESET's CA, as set in Vercel. The admin panel can replace each of these (settings.js); routes
   pass the result in as `set`. */
export const allowedWallets = () => String(process.env.ALLOWED_WALLETS || '').split(/[\s,]+/).filter(Boolean);
export function envSettings() {
  const house = String(process.env.HOUSE_MINT || '').trim();
  return { open: process.env.OPEN === '1', allowed: allowedWallets(), houseMint: isAddress(house) ? house : '', hidden: [] };
}

/* what's set up. libError: why the Solana code didn't load, if it didn't (config.js passes it in) */
export function status(libError = '', set = envSettings()) {
  const reasons = [];
  if (libError) reasons.push(libError);
  if (!resetKey()) reasons.push(String(process.env.RESET_KEY || '').trim() ? 'RESET_KEY in Vercel isn’t a valid private key. Paste the key exactly as Phantom exports it, then redeploy.' : 'Add RESET_KEY (reset’s wallet private key) in Vercel, then redeploy.');
  if (!process.env.GITHUB_TOKEN) reasons.push('Add GITHUB_TOKEN in Vercel, then redeploy.');
  if (!set.open && !set.allowed.length) reasons.push('Launching isn’t open yet.');
  const keys = !!resetKey() && !!process.env.GITHUB_TOKEN && !libError;
  return { launch: !reasons.length, stake: keys, storage: !!process.env.GITHUB_TOKEN, open: set.open, reason: reasons[0] || '' };
}
export function gate(wallet, set = envSettings()) {
  if (set.open) return;
  if (!set.allowed.length) throw new HttpError(503, 'Launching is closed for now.');
  if (!set.allowed.includes(String(wallet))) throw new HttpError(403, 'Launching isn’t open to everyone yet.');
}

/* how much of a coin a wallet holds right now, in raw units (6 decimals) */
export async function balanceOf(owner, mint) {
  const r = await rpc('getTokenAccountsByOwner', [String(owner), { mint: String(mint) }, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
  return (r && r.value || []).reduce((a, x) => a + BigInt(x.account.data.parsed.info.tokenAmount.amount), 0n);
}
