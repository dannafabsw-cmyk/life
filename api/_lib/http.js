/* Small pieces every /api function shares: errors, replies, request bodies, wallet signatures and launch tickets. */
import crypto from 'crypto';

export class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

export function send(res, status, body, cache = 'no-store') {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', cache);
  res.end(JSON.stringify(body, (k, v) => typeof v === 'bigint' ? v.toString() : v));
}

/* The pages live on another domain (GitHub Pages) and call this API across origins. Browsers first ask which headers
   they may send; the answer allows whatever they ask for (@solana/web3.js adds its own "solana-client" header to every
   RPC call) and is remembered for 2 hours. The admin panel's route turns all this off ({ cors: false }): it only
   answers its own page. */
export function allowHeaders(asked) {
  const list = String(asked || '').split(',').map(h => h.trim()).filter(h => /^[A-Za-z0-9-]{1,64}$/.test(h)).slice(0, 20);
  return list.length ? list.join(', ') : 'Content-Type, solana-client';
}
export function route(fn, { cors = true } = {}) {
  return async (req, res) => {
    if (cors) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', allowHeaders(req.headers && req.headers['access-control-request-headers']));
      res.setHeader('Access-Control-Max-Age', '7200');
    }
    if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
    try { await fn(req, res); }
    catch (e) {
      if (!e.status) console.error(e);
      send(res, e.status || 500, { error: e.status ? e.message : 'Something went wrong on the server. Try again.' });
    }
  };
}

export async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch { throw new HttpError(400, 'That request wasn’t readable.'); } }
  const chunks = []; for await (const c of req) chunks.push(c);
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new HttpError(400, 'That request wasn’t readable.'); }
}
export const query = (req, k) => { try { return new URL(req.url, 'http://x').searchParams.get(k); } catch { return null; } };

export const sha256hex = s => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

/* A wallet signed `message` (ed25519). wallet is base58, sig is base64. */
export function verifyWallet(walletBytes, message, sigB64) {
  if (!walletBytes || walletBytes.length !== 32) throw new HttpError(400, 'That wallet address isn’t valid.');
  const key = crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(walletBytes)]), format: 'der', type: 'spki' });
  const sig = Buffer.from(String(sigB64 || ''), 'base64');
  if (sig.length !== 64 || !crypto.verify(null, Buffer.from(message, 'utf8'), key, sig)) throw new HttpError(401, 'The wallet signature didn’t check out. Try again.');
}

/* A signed payload from the page: { payload: JSON string, signature, plain? }. Checks the signature over
   "<prefix>\n<payload>" (plain: the wallet shows the request as readable text, which wallets don't warn about) or
   "<prefix>\n<sha256 of payload>" (pages from before), and that it's fresh, then returns the parsed payload. */
export function signedPayload(body, prefix, decodeWallet) {
  const payloadStr = String(body.payload || '');
  if (!payloadStr || payloadStr.length > 4_200_000) throw new HttpError(413, 'That request is too big.');
  let p;
  try { p = JSON.parse(payloadStr); } catch { throw new HttpError(400, 'That request wasn’t readable.'); }
  if (Math.abs(Date.now() - Number(p.ts || 0)) > 10 * 60 * 1000) throw new HttpError(401, 'That signed message is too old. Try again.');
  const plain = body.plain === true && payloadStr.length <= 4000;
  verifyWallet(decodeWallet(String(p.wallet || '')), prefix + '\n' + (plain ? payloadStr : sha256hex(payloadStr)), body.signature);
  return p;
}

/* Launch tickets: the launch details, signed by the server, so later steps can trust them without storing anything. */
const b64u = b => Buffer.from(b).toString('base64url');
export function signTicket(obj, secret) {
  const body = b64u(JSON.stringify(obj));
  return body + '.' + b64u(crypto.createHmac('sha256', secret).update(body).digest());
}
export function readTicket(str, secret, maxAgeMs) {
  const [body, mac] = String(str || '').split('.');
  if (!body || !mac) throw new HttpError(400, 'That launch ticket isn’t valid.');
  const want = b64u(crypto.createHmac('sha256', secret).update(body).digest());
  if (mac.length !== want.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(want))) throw new HttpError(400, 'That launch ticket isn’t valid.');
  const t = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  if (maxAgeMs && Date.now() - t.t > maxAgeMs) throw new HttpError(400, 'That launch ticket has expired. Start the launch again.');
  return t;
}
export const ticketSecret = key => crypto.createHash('sha256').update('reset launch ticket\n').update(Buffer.from(key)).digest();
