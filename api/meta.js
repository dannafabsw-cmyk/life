/* GET /api/meta?i=<id>: a coin's info file (name, ticker, description, picture link), as wallets and explorers read it.
   It's the link written on-chain for coins launched since December 2026: short, so the launch transaction stays small.
   POST /api/meta: stores a coin's picture and info file in this GitHub repo (branch "meta") and returns the picture's
   permanent jsDelivr link (pinned to the commit) and the info link. Nothing is signed for it: asking the wallet to sign a message before the launch
   is the kind of request wallets warn about, and the launch transaction is what proves the wallet. Uploads count
   against the launch gate and a per-address limit instead. (A signed upload from a page open from before still works.) */
import crypto from 'crypto';
import { route, send, readBody, HttpError, signedPayload, query } from './_lib/http.js';
import { isAddress, b58decode, gate } from './_lib/env.js';
import { putFile, readJson, infoPrefix, INFO_ID } from './_lib/store.js';
import { LIMIT } from './_lib/core.js';
import { settings } from './_lib/settings.js';

const TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const bytes = s => Buffer.byteLength(String(s || ''), 'utf8');
const decode = s => { if (!isAddress(s)) throw new HttpError(400, 'That wallet address isn’t valid.'); return b58decode(s); };

/* the upload as sent, without a signature */
function unsigned(body) {
  const s = String(body.payload || '');
  if (!s || s.length > 4_200_000) throw new HttpError(413, 'That upload is too big.');
  try { return JSON.parse(s); } catch { throw new HttpError(400, 'That upload wasn’t readable.'); }
}
/* at most 12 uploads per address in 10 minutes (per server): a launch makes one */
const seen = new Map();
const whereFrom = req => String((req.headers && (req.headers['x-real-ip'] || req.headers['x-forwarded-for'])) || 'here').split(',')[0].trim();
function limit(ip, now = Date.now()) {
  const list = (seen.get(ip) || []).filter(t => now - t < 10 * 60_000);
  if (list.length >= 12) throw new HttpError(429, 'Too many uploads from here. Wait a few minutes.');
  list.push(now); seen.set(ip, list);
  if (seen.size > 5000) seen.delete(seen.keys().next().value);
}

export default route(async (req, res) => {
  if (req.method === 'GET') {
    const i = String(query(req, 'i') || '');
    if (!INFO_ID.test(i)) throw new HttpError(400, 'That isn’t a coin info link.');
    const { data } = await readJson(`coins/${i}.json`);
    if (!data) throw new HttpError(404, 'No coin info here.');
    return send(res, 200, data, 'public, max-age=3600, s-maxage=31536000, immutable');   // an info file never changes
  }
  if (req.method !== 'POST') throw new HttpError(405, 'Use GET or POST.');
  const body = await readBody(req);
  const p = body.signature ? signedPayload(body, 'Upload coin info', decode) : unsigned(body);
  if (!isAddress(String(p.wallet || ''))) throw new HttpError(400, 'Connect a wallet first.');
  gate(p.wallet, await settings());
  limit(whereFrom(req));
  const name = String(p.name || '').trim(), symbol = String(p.symbol || '').trim(), description = String(p.description || '').slice(0, 500);
  if (!name || bytes(name) > LIMIT.name) throw new HttpError(400, 'The name needs 1 to 32 characters.');
  if (!symbol || bytes(symbol) > LIMIT.symbol) throw new HttpError(400, 'The ticker needs 1 to 10 characters.');
  const links = {};
  for (const [k, field] of [['x', 'twitter'], ['web', 'website']]) {
    const v = String((p.links && p.links[k]) || '').trim();
    if (v) links[field] = (/^https?:\/\//i.test(v) ? v : 'https://' + v).slice(0, 200);
  }
  const id = `${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;   // 12 characters: it's part of the on-chain link
  let image;
  if (p.image) {
    const ext = TYPES[p.imageType];
    if (!ext) throw new HttpError(400, 'Use a PNG, JPG, WebP or GIF picture.');
    const buf = Buffer.from(String(p.image), 'base64');
    if (!buf.length || buf.length > 3_000_000) throw new HttpError(413, 'The picture has to be under 3 MB.');
    image = await putFile(`coins/${id}.${ext}`, buf.toString('base64'), `Picture for ${symbol}`);
  } else {
    image = String(p.imageUrl || '');
    if (!/^https:\/\/\S{8,300}$/.test(image)) throw new HttpError(400, 'Choose a picture.');
  }
  const info = { name, symbol, description, image, ...links };
  const long = await putFile(`coins/${id}.json`, Buffer.from(JSON.stringify(info, null, 2)).toString('base64'), `Info for ${symbol}`);
  const short = infoPrefix(req);
  const uri = short ? short + id : long;
  if (bytes(uri) > LIMIT.uri) throw new HttpError(500, 'The info link came out longer than 200 characters. Use a shorter repo name.');
  send(res, 200, { uri, image });
});
