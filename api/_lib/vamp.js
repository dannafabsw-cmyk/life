/* Changes to a coin's name, ticker and picture. Two kinds, both proposed with a reason and a deposit, and both up to
   the dev (api/proposals.js):
   - a vamp: copies any Solana coin (pump.fun, Meteora, anywhere) that has a name, ticker and picture;
   - a custom change: a name, ticker and picture typed and uploaded by whoever proposes it.
   reset keeps its own copy of the picture and info (so it can't change later), applies the change with the rename
   rights it keeps on every coin, and records where it came from and the reason on the coin's page as proof.
   Nothing here blocks a coin for its ticker or age: tickers and names get reused all the time, so the dev decides,
   with the look-alikes (other coins with the same ticker or name) listed beside each proposal as a hint. */
import crypto from 'crypto';
import { HttpError } from './http.js';
import { isAddress } from './env.js';
import { LIMIT, readMetadata, renameIx } from './core.js';
import { putFile } from './store.js';
import { fetchJson, fetchImage } from './fetch.js';
import { getJson } from './price.js';

const bytes = s => Buffer.byteLength(String(s || ''), 'utf8');
export const normTicker = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const normName = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const TOKEN_2022 = 'TokenzQdBNbLqP7VEhdkAS6EPFLC1PEnBb3dN4BpxSvc';

/* A Token-2022 mint's own name, ticker and info link (the metadata extension, type 19), or null. pump.fun's newer
   coins and many others keep their info here instead of in a Metaplex account. */
export function token2022Meta(data) {
  const b = data instanceof Uint8Array ? data : new Uint8Array(data || []);
  if (b.length <= 166 || b[165] !== 1) return null;        // not a mint with extensions
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = 166;
  while (o + 4 <= b.length) {
    const type = dv.getUint16(o, true), len = dv.getUint16(o + 2, true);
    o += 4;
    if (type === 0 && len === 0) break;
    if (type === 19) {
      let q = o + 64;                                       // update authority, mint
      const str = () => { const n = dv.getUint32(q, true); q += 4; const v = new TextDecoder().decode(b.slice(q, q + n)).replace(/\0+$/, ''); q += n; return v; };
      try { return { name: str(), symbol: str(), uri: str() }; } catch { return null; }
    }
    o += len;
  }
  return null;
}

/* any coin's name, ticker and info link: its Metaplex account, or its own Token-2022 metadata */
export async function coinInfo(S, mint) {
  const md = await readMetadata(S.L, S.conn(), mint).catch(() => null);
  if (md && md.uri) return { name: md.name, symbol: md.symbol, uri: md.uri };
  const acct = await S.conn().getAccountInfo(new S.L.w3.PublicKey(mint), 'confirmed').catch(() => null);
  if (acct && acct.owner && acct.owner.toBase58() === TOKEN_2022) {
    const t = token2022Meta(acct.data);
    if (t && t.uri) return t;
  }
  return md ? { name: md.name, symbol: md.symbol, uri: md.uri } : null;
}

/* reset's own copy of a picture and info file, for `coin` */
async function keep(coin, { name, symbol, description, img, imageUrl, why }) {
  const fid = `${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
  const image = imageUrl || await putFile(`coins/${fid}.${img.ext}`, img.buf.toString('base64'), `Picture ${why} for $${coin.symbol}`);
  const L2 = coin.links || {};
  const json = { name, symbol, description: String(description || '').slice(0, 500), image, ...(L2.x ? { twitter: L2.x } : {}), ...(L2.web ? { website: L2.web } : {}) };
  const uri = await putFile(`coins/${fid}.json`, Buffer.from(JSON.stringify(json, null, 2)).toString('base64'), `Info ${why} for $${coin.symbol}`);
  if (bytes(uri) > LIMIT.uri) throw new HttpError(500, 'The info link came out too long. Use a shorter repo name.');
  return { uri, image };
}
const cleanName = s => String(s || '').trim().slice(0, 32);
const cleanTicker = s => normTicker(s).slice(0, LIMIT.symbol);

/* what a proposal changes, against the coin as it is now: ['name', 'symbol', 'image'] (some of them) */
const changed = (coin, x) => [x.name !== coin.name && 'name', x.symbol !== coin.symbol && 'symbol', x.image !== coin.image && 'image'].filter(Boolean);
const before = coin => ({ name: coin.name, symbol: coin.symbol, image: coin.image || '' });
/* the coin's own description, kept when its name isn't changing */
const ownDescription = async coin => { const j = coin.uri ? await fetchJson(coin.uri).catch(() => ({})) : {}; return typeof j.description === 'string' ? j.description : ''; };

/* A change: any of a new name, ticker and picture (left out: kept as it is). An uploaded picture comes in the request
   (base64) and must match the hash in the signed proposal, so what the wallet signed is what gets kept. `img` is a
   picture already fetched (the proof coin's, when the proposer took it). */
const PIC_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
export const CUSTOM_PIC_MAX = 2_000_000;
function uploaded({ picture, pictureType, pictureHash }) {
  if (!picture) return null;
  const ext = PIC_TYPES[pictureType];
  if (!ext) throw new HttpError(400, 'Use a PNG, JPG, WebP or GIF picture.');
  const buf = Buffer.from(String(picture), 'base64');
  if (!buf.length || buf.length > CUSTOM_PIC_MAX) throw new HttpError(413, 'The picture has to be under 2 MB.');
  if (crypto.createHash('sha256').update(buf).digest('hex') !== String(pictureHash || '')) throw new HttpError(400, 'The picture doesn’t match what you signed. Try again.');
  return { buf, ext };
}
async function changeOf(coin, { name, symbol, img, why }) {
  const n = String(name || '').trim() ? cleanName(name) : coin.name;
  const t = String(symbol || '').trim() ? cleanTicker(symbol) : coin.symbol;
  if (!n || bytes(n) > LIMIT.name) throw new HttpError(400, 'The name needs 1 to 32 characters.');
  if (!t) throw new HttpError(400, 'The ticker needs 1 to 10 letters or numbers.');
  const diff = changed(coin, { name: n, symbol: t, image: img ? '\u0000' : coin.image });
  if (!diff.length) throw new HttpError(400, 'Nothing would change. Add a new name, ticker or picture.');
  if (!img && !coin.image) throw new HttpError(400, 'Add a picture: this coin has none to keep.');
  const description = await ownDescription(coin);
  const kept = img ? await keep(coin, { name: n, symbol: t, description, img, why })
    : await keep(coin, { name: n, symbol: t, description, imageUrl: coin.image, why });
  return { name: n, symbol: t, ...kept, changes: diff, from: before(coin) };
}

/* Your own change, no coin behind it. */
export async function customOf(coin, x) {
  return { kind: 'custom', ...(await changeOf(coin, { name: x.name, symbol: x.symbol, img: uploaded(x), why: 'proposed' })) };
}

/* A change backed by a coin: the proposer writes the new name, ticker and picture (any of them), and the coin's CA is
   the proof of what it follows. Any Solana coin; its picture can be taken as the new picture (pictureFromSource). */
export async function vampOf(S, source, coin, x = {}) {
  if (!isAddress(source)) throw new HttpError(400, 'Paste the CA of the coin behind this change.');
  if (source === coin.mint) throw new HttpError(400, 'That’s this coin.');
  const md = await coinInfo(S, source);
  if (!md) throw new HttpError(404, 'No coin info found at that CA.');
  let img = uploaded(x);
  if (!img && x.pictureFromSource) {
    const info = await fetchJson(md.uri).catch(() => ({}));
    if (typeof info.image !== 'string') throw new HttpError(400, 'That coin has no picture to take.');
    img = await fetchImage(info.image);
  }
  return { kind: 'vamp', ...(await changeOf(coin, { name: x.name, symbol: x.symbol, img, why: 'proposed' })), source };
}

/* ---------- look-alikes: a hint for the dev, never a block ----------
   Other Solana coins with the same ticker or the same name, biggest first, from DexScreener. The proposal's own source
   is marked. In a PvP the coin everyone is trading is usually the biggest by far, so the dev sees at a glance whether
   a proposal copies that one or a small copy of it. */
export function lookalikes(j, { name, symbol, source = null, skip = [] }) {
  const t = normTicker(symbol), n = normName(name), out = new Map();
  for (const p of (j && j.pairs) || []) {
    if (!p || p.chainId !== 'solana' || !p.baseToken || skip.includes(p.baseToken.address)) continue;
    const bt = p.baseToken, sameT = normTicker(bt.symbol) === t, sameN = !!n && normName(bt.name) === n;
    if (!sameT && !sameN) continue;
    const mcap = Number(p.marketCap || p.fdv) || 0, at = Number(p.pairCreatedAt) || 0;
    const x = out.get(bt.address) || { mint: bt.address, name: String(bt.name || '').slice(0, 40), symbol: String(bt.symbol || '').slice(0, 12), mcap: 0, at: 0, same: sameT && sameN ? 'both' : sameT ? 'ticker' : 'name' };
    x.mcap = Math.max(x.mcap, mcap);
    if (at && (!x.at || at < x.at)) x.at = at;
    out.set(bt.address, x);
  }
  const list = [...out.values()].sort((a, b) => b.mcap - a.mcap).slice(0, 8);
  return list.map((x, i) => ({ ...x, ...(x.mint === source ? { source: true } : {}), ...(i === 0 && list.length > 1 && x.mcap > 0 ? { biggest: true } : {}) }));
}
export async function findLookalikes({ name, symbol, source, skip }) {
  const q = [...new Set([normTicker(symbol), String(name || '').trim()].filter(Boolean))];
  const found = await Promise.all(q.map(s => getJson(`https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(s)}`).catch(() => null)));
  const pairs = found.flatMap(j => (j && j.pairs) || []);
  return lookalikes({ pairs }, { name, symbol, source, skip });
}

/* Put the new name, ticker and info link on-chain with reset's rename rights. Returns the transaction. */
export async function applyRename(S, coin, id, a) {
  const { L, conn, sendAndConfirm } = S, { w3 } = L;
  const md = await readMetadata(L, conn(), coin.mint);
  if (!md) throw new HttpError(404, 'No coin info on-chain.');
  if (!md.updateAuthority.equals(a.publicKey)) throw new HttpError(409, 'reset doesn’t hold this coin’s rename rights.');
  const tx = new w3.Transaction().add(
    w3.ComputeBudgetProgram.setComputeUnitLimit({ units: 60_000 }), w3.ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100_000 }),
    renameIx(L, { metadata: md.pda, authority: a.publicKey, current: md, name: id.name, symbol: id.symbol, uri: id.uri }));
  const { blockhash, lastValidBlockHeight } = await conn().getLatestBlockhash('confirmed');
  tx.feePayer = a.publicKey; tx.recentBlockhash = blockhash; tx.sign(a);
  return sendAndConfirm(tx, lastValidBlockHeight);
}
