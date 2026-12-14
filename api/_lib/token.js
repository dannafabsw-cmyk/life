/* A coin's name, ticker, picture, description and links, for coins reset didn't launch (like $RESET itself) and the
   $RESET pill on the home page. Each field comes from the first of these that has it:
   1. Helius's getAsset, when RPC_URL is a Helius link (it reads every kind of token);
   2. the coin's own metadata on Solana: pump.fun's newer coins (Token-2022) keep it inside the mint account, older coins
      in a Metaplex account; then the info file that metadata points to (picture, description, links);
   3. DexScreener (its data only; its picture first, as it's served from a fast CDN).
   No Solana libraries: the few bytes needed are read by hand. Answers are kept for 10 minutes. */
import crypto from 'crypto';
import { rpc as defaultRpc, b58decode, b58encode } from './env.js';
import { getJson } from './price.js';

export const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const MPL_ID = 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s';

/* ---------- program addresses: the first bump whose hash isn't a point on the ed25519 curve ---------- */
const P = 2n ** 255n - 19n;
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;   // −121665/121666 mod P
const pow = (b, e) => { let r = 1n; b %= P; while (e > 0n) { if (e & 1n) r = r * b % P; b = b * b % P; e >>= 1n; } return r; };
export function onCurve(bytes) {
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(bytes[i]);
  y = (y & ((1n << 255n) - 1n)) % P;
  const y2 = y * y % P, u = (y2 - 1n + P) % P, v = (D * y2 + 1n) % P;
  if (u === 0n) return true;                               // x = 0
  if (v === 0n) return false;
  return pow(u * pow(v, P - 2n) % P, (P - 1n) / 2n) === 1n;  // x² = u/v has a root
}
export function findPda(seeds, programId) {
  const prog = b58decode(programId);
  for (let bump = 255; bump >= 0; bump--) {
    const h = crypto.createHash('sha256');
    for (const s of seeds) h.update(s);
    const out = h.update(Uint8Array.of(bump)).update(prog).update('ProgramDerivedAddress').digest();
    if (!onCurve(out)) return b58encode(out);
  }
  return null;
}
export const metadataPda = mint => findPda([Buffer.from('metadata'), b58decode(MPL_ID), b58decode(mint)], MPL_ID);

/* ---------- reading the metadata bytes ---------- */
const td = new TextDecoder();
function strings(buf, at, n) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength), out = [];
  for (let k = 0; k < n; k++) {
    if (at + 4 > buf.length) return null;
    const len = dv.getUint32(at, true);
    if (len > 1000 || at + 4 + len > buf.length) return null;
    out.push(td.decode(buf.subarray(at + 4, at + 4 + len)).replace(/\0+$/, '').trim());
    at += 4 + len;
  }
  return out;
}
const triple = s => s && { name: s[0], symbol: s[1], uri: s[2] };

/* a Token-2022 mint account → its TokenMetadata extension (type 19): after the authority and the mint, name, symbol, uri */
export function token2022Meta(data) {
  if (!data || data.length < 170 || data[165] !== 1) return null;   // 165: the account type, 1 = a mint
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let i = 166; i + 4 <= data.length;) {
    const type = dv.getUint16(i, true), len = dv.getUint16(i + 2, true);
    if (type === 0) break;
    if (type === 19) return triple(strings(data.subarray(i + 4, i + 4 + len), 64, 3));
    i += 4 + len;
  }
  return null;
}
/* a Metaplex metadata account (key 4) → name, symbol, uri */
export function metaplexMeta(data) {
  if (!data || data.length < 70 || data[0] !== 4) return null;
  return triple(strings(data, 65, 3));
}

/* a link the page can show: https only, IPFS and Arweave through public gateways */
export function webUrl(u) {
  if (typeof u !== 'string') return null;
  u = u.trim();
  if (/^ipfs:\/\//i.test(u)) u = 'https://ipfs.io/ipfs/' + u.slice(7).replace(/^ipfs\//i, '');
  else if (/^ar:\/\//i.test(u)) u = 'https://arweave.net/' + u.slice(5);
  return /^https:\/\/[^\s"'<>]+$/i.test(u) ? u : null;
}
const cleanSymbol = s => String(s || '').trim().replace(/^\$/, '').slice(0, 16);
const cleanName = s => String(s || '').trim().slice(0, 48);
const handle = (kind, v) => {
  if (typeof v !== 'string' || !v.trim()) return null;
  v = v.trim();
  if (/^https?:\/\//i.test(v)) return webUrl(v.replace(/^http:/i, 'https:'));
  if (kind === 'x') return 'https://x.com/' + v.replace(/^@/, '').replace(/[^\w]/g, '').slice(0, 30);
  if (kind === 'tg') return 'https://t.me/' + v.replace(/^@/, '').replace(/[^\w]/g, '').slice(0, 40);
  return webUrl('https://' + v.replace(/^\/+/, ''));
};

/* Helius getAsset → what it knows */
export function fromAsset(a) {
  const c = a && a.content;
  if (!c) return null;
  const m = c.metadata || {}, files = Array.isArray(c.files) ? c.files : [];
  const v = {
    name: cleanName(m.name), symbol: cleanSymbol(m.symbol),
    image: webUrl(files[0] && files[0].cdn_uri) || webUrl(c.links && c.links.image) || webUrl(files[0] && files[0].uri),
    description: typeof m.description === 'string' ? m.description.slice(0, 500) : '',
    uri: c.json_uri || '',
  };
  return v.name || v.symbol || v.image ? v : null;
}

/* DexScreener's token answer → the deepest pair's name, ticker, picture and links */
export function fromDex(j, mint) {
  const ps = ((j && j.pairs) || []).filter(x => x && x.chainId === 'solana' && x.baseToken && x.baseToken.address === mint);
  if (!ps.length) return null;
  ps.sort((a, b) => ((b.liquidity && b.liquidity.usd) || 0) - ((a.liquidity && a.liquidity.usd) || 0));
  const p = ps[0], info = ps.map(x => x.info).find(Boolean) || {};
  const social = t => ((info.socials || []).find(s => s && s.type === t) || {}).url;
  return {
    name: cleanName(p.baseToken.name), symbol: cleanSymbol(p.baseToken.symbol), image: webUrl(info.imageUrl),
    links: { x: handle('x', social('twitter')), tg: handle('tg', social('telegram')), web: handle('web', ((info.websites || [])[0] || {}).url) },
  };
}

/* Jupiter's token list → name, ticker and picture. Jupiter keeps its own copy of nearly every coin's picture, so it
   still shows when the coin's own file is slow or gone. */
export function fromJup(j, mint) {
  const t = (Array.isArray(j) ? j : []).find(x => x && x.id === mint);
  return t ? { name: cleanName(t.name), symbol: cleanSymbol(t.symbol), image: webUrl(t.icon) } : null;
}

/* the info file a coin's metadata points to → picture, description, links (pump.fun's fields) */
export function fromInfo(j) {
  if (!j || typeof j !== 'object') return null;
  return {
    image: webUrl(j.image),
    description: typeof j.description === 'string' ? j.description.slice(0, 500) : '',
    links: { x: handle('x', j.twitter), tg: handle('tg', j.telegram), web: handle('web', j.website) },
  };
}

const within = (p, ms) => Promise.race([Promise.resolve(p).catch(() => null), new Promise(r => setTimeout(() => r(null), ms))]);
const b64 = x => (Array.isArray(x) && typeof x[0] === 'string' ? Buffer.from(x[0], 'base64') : null);

/* name, ticker and info-file address from Solana: Helius first, then the mint (Token-2022), then Metaplex */
async function fromChain(mint, call) {
  const a = fromAsset(await call('getAsset', { id: mint }).catch(() => null));
  if (a && a.name && a.symbol) return a;
  const acct = await call('getAccountInfo', [mint, { encoding: 'base64' }]).catch(() => null);
  const v = acct && acct.value;
  let m = v && v.owner === TOKEN_2022 ? token2022Meta(b64(v.data)) : null;
  if (!m) {
    const md = await call('getAccountInfo', [metadataPda(mint), { encoding: 'base64' }]).catch(() => null);
    m = md && md.value ? metaplexMeta(b64(md.value.data)) : null;
  }
  return m ? { ...m, image: (a && a.image) || null, description: (a && a.description) || '' } : a;
}

const cache = new Map();
const KEEP = 10 * 60_000, MISS = 60_000, MAX = 2000;

/* { mint, name, symbol, image, images, description, links } or null — never throws, never takes much more than 5 seconds */
export async function tokenInfo(mint, { rpc = defaultRpc, get = getJson, now = Date.now } = {}) {
  if (!mint) return null;
  const c = cache.get(mint);
  if (c && now() - c.at < (c.v ? KEEP : MISS)) return c.v;
  const [chain, dex, jup] = await Promise.all([
    within(fromChain(mint, rpc), 3500),
    within(Promise.resolve(get(`https://api.dexscreener.com/latest/dex/tokens/${mint}`)).then(j => fromDex(j, mint)), 3500),
    within(Promise.resolve(get(`https://lite-api.jup.ag/tokens/v2/search?query=${mint}`)).then(j => fromJup(j, mint)), 3500),
  ]);
  const uri = webUrl(chain && chain.uri);
  const info = uri && !(chain && chain.image && chain.description) ? fromInfo(await within(get(uri), 3000)) : null;
  const pick = k => (chain && chain[k]) || (dex && dex[k]) || (jup && jup[k]) || '';
  const link = k => (info && info.links[k]) || (dex && dex.links[k]) || null;
  // every picture found, the coin's own first: the page shows the first one that loads
  const images = [...new Set([chain && chain.image, info && info.image, dex && dex.image, jup && jup.image].filter(Boolean))];
  const v = {
    mint,
    name: pick('name'), symbol: pick('symbol'),
    image: images[0] || null, images,
    description: (chain && chain.description) || (info && info.description) || '',
    links: { x: link('x'), web: link('web'), tg: link('tg') },
  };
  const found = v.name || v.symbol || v.image ? v : null;
  if (cache.size >= MAX && !cache.has(mint)) cache.delete(cache.keys().next().value);
  cache.set(mint, { at: now(), v: found });
  return found;
}
