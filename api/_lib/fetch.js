/* Fetching other people's files (a coin's info file and picture, for vamp proposals): https only, small, quick. */
import { HttpError } from './http.js';

async function get(url, ms) {
  if (!/^https:\/\/[^\s]{4,500}$/.test(String(url || ''))) throw new HttpError(400, 'That coin’s info link isn’t a usable https link.');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { signal: ctl.signal, redirect: 'follow' }); }
  catch { throw new HttpError(502, 'Couldn’t fetch that coin’s info. Try again.'); }
  finally { clearTimeout(timer); }
}

export async function fetchJson(url, max = 200_000) {
  const r = await get(url, 8000);
  if (!r.ok) throw new HttpError(502, `That coin’s info link answered ${r.status}.`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > max) throw new HttpError(413, 'That coin’s info file is too big.');
  try { return JSON.parse(buf.toString('utf8')); } catch { throw new HttpError(502, 'That coin’s info file isn’t readable.'); }
}

const TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
export async function fetchImage(url, max = 3_000_000) {
  const r = await get(url, 10000);
  if (!r.ok) throw new HttpError(502, `That coin’s picture answered ${r.status}.`);
  const type = String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const len = Number(r.headers.get('content-length') || 0);
  if (len > max) throw new HttpError(413, 'That coin’s picture is over 3 MB.');
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > max) throw new HttpError(413, 'That coin’s picture is over 3 MB.');
  const ext = TYPES[type] || sniff(buf);
  if (!ext) throw new HttpError(415, 'That coin’s picture isn’t a PNG, JPG, WebP or GIF.');
  return { buf, ext };
}
function sniff(b) {
  if (b[0] === 0x89 && b[1] === 0x50) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpg';
  if (b[0] === 0x47 && b[1] === 0x49) return 'gif';
  if (b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP') return 'webp';
  return null;
}
