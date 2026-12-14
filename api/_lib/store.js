/* Storage in this GitHub repo, on a branch called "meta" that Vercel doesn't deploy:
   - coins/<id>.<ext> and coins/<id>.json   pictures and info files, served by jsDelivr pinned to the commit
   - reg/index.json                           every coin launched here (the Explore list)
   - reg/coins/<mint>.json                    one coin's record and rename history
   - reg/props/<mint>.json                    a Stake coin's proposals
   - reg/claims.json                          claims from reset's side of each pool: the owner's and the bot's
   - reg/payouts.json                         what the holder payout bot has paid, per coin
   - backups/<date>/reg/                      the registry as it was before each reset from the admin panel */
import { HttpError } from './http.js';

const BRANCH = 'meta';

export function repo() {
  const r = process.env.GITHUB_REPO || (process.env.VERCEL_GIT_REPO_OWNER && process.env.VERCEL_GIT_REPO_SLUG ? `${process.env.VERCEL_GIT_REPO_OWNER}/${process.env.VERCEL_GIT_REPO_SLUG}` : '');
  if (!/^[\w.-]+\/[\w.-]+$/.test(r)) throw new HttpError(503, 'Couldn’t tell which GitHub repo to use. Add GITHUB_REPO (owner/name) in Vercel, then redeploy.');
  return r;
}
export const cdnPrefix = () => `https://cdn.jsdelivr.net/gh/${repo()}@`;
/* A coin's info link as short as it can be: <this API>/api/meta?i=<id>, which serves coins/<id>.json from the meta
   branch. The link is written into the launch transaction, and every byte saved there leaves room for the checks a
   wallet adds before signing (Phantom's need space, or it shows a warning). '' when this API's public address isn't
   known (off Vercel): then the long jsDelivr link is used, as before. */
export function infoPrefix(req) {
  const set = String(process.env.PUBLIC_API_URL || '').trim().replace(/\/+$/, '');
  const prod = String(process.env.VERCEL_PROJECT_PRODUCTION_URL || '').trim();
  const host = process.env.VERCEL ? String((req && req.headers && req.headers.host) || '').trim() : '';
  const base = /^https:\/\/[^\s/]+$/.test(set) ? set : /^[a-z0-9.-]+$/i.test(prod) ? `https://${prod}` : /^[a-z0-9.-]+$/i.test(host) ? `https://${host}` : '';
  return base ? `${base}/api/meta?i=` : '';
}
export const INFO_ID = /^[A-Za-z0-9-]{6,40}$/;

async function gh(path, opts = {}) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new HttpError(503, 'Storage isn’t set up yet. Add GITHUB_TOKEN in Vercel (Contents: Read and write on this repo), then redeploy.');
  const r = await fetch('https://api.github.com' + path, {
    ...opts,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'reset-launchpad', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ok: r.ok, j };
}

let branchOk = false;
export async function ensureBranch() {
  if (branchOk) return;
  const r = repo();
  const has = await gh(`/repos/${r}/git/ref/heads/${BRANCH}`);
  if (has.ok) { branchOk = true; return; }
  const info = await gh(`/repos/${r}`);
  if (!info.ok) throw new HttpError(503, info.status === 404 || info.status === 401 ? 'GitHub didn’t accept the token for this repo. Check GITHUB_TOKEN and GITHUB_REPO.' : `GitHub error (${info.status}).`);
  if (info.j.private) throw new HttpError(503, 'Make this GitHub repo public. Coin pictures are served from it, and private repos can’t be.');
  const head = await gh(`/repos/${r}/git/ref/heads/${info.j.default_branch}`);
  if (!head.ok) throw new HttpError(503, `Couldn’t read the repo’s main branch (${head.status}).`);
  const made = await gh(`/repos/${r}/git/refs`, { method: 'POST', body: JSON.stringify({ ref: `refs/heads/${BRANCH}`, sha: head.j.object.sha }) });
  if (!made.ok && made.status !== 422) throw new HttpError(503, `Couldn’t create the "${BRANCH}" branch (${made.status}).`);
  branchOk = true;
}

/* a new file that never changes (pictures, info files): returns its jsDelivr link, pinned to the commit */
export async function putFile(path, base64, message) {
  await ensureBranch();
  const r = repo();
  const res = await gh(`/repos/${r}/contents/${path}`, { method: 'PUT', body: JSON.stringify({ message, content: base64, branch: BRANCH }) });
  if (!res.ok) throw new HttpError(503, res.status === 403 || res.status === 404 ? 'GitHub refused the upload. The token needs Contents: Read and write on this repo.' : `GitHub upload failed (${res.status}).`);
  return `https://cdn.jsdelivr.net/gh/${r}@${res.j.commit.sha}/${path}`;
}

export async function readJson(path) {
  await ensureBranch();
  const res = await gh(`/repos/${repo()}/contents/${path}?ref=${BRANCH}`);
  if (res.status === 404) return { data: null, sha: null };
  if (!res.ok) throw new HttpError(503, `Couldn’t read ${path} from GitHub (${res.status}).`);
  let text = Buffer.from(res.j.content || '', 'base64').toString('utf8');
  if (!text && res.j.encoding === 'none' && res.j.size > 0) text = await rawFile(path);   // over 1 MB the API leaves the content out
  return { data: text ? JSON.parse(text) : null, sha: res.j.sha };
}
/* a file over 1 MB, read as is. If it changed since the sha above was read, the next write is refused and retried. */
async function rawFile(path) {
  const r = await fetch(`https://api.github.com/repos/${repo()}/contents/${path}?ref=${BRANCH}`, {
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github.raw+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'reset-launchpad' },
  });
  if (!r.ok) throw new HttpError(503, `Couldn’t read ${path} from GitHub (${r.status}).`);
  return r.text();
}

/* read → change → write, retrying if someone else wrote in between */
export async function update(path, fn, message) {
  for (let i = 0; i < 4; i++) {
    const { data, sha } = await readJson(path);
    const next = await fn(data);
    if (next === undefined) return data;
    const body = { message, content: Buffer.from(JSON.stringify(next, null, 1)).toString('base64'), branch: BRANCH, ...(sha ? { sha } : {}) };
    const res = await gh(`/repos/${repo()}/contents/${path}`, { method: 'PUT', body: JSON.stringify(body) });
    if (res.ok) return next;
    if (res.status !== 409 && res.status !== 422) throw new HttpError(503, `Couldn’t save to GitHub (${res.status}).`);
    await new Promise(r => setTimeout(r, 300 + Math.random() * 700));
  }
  throw new HttpError(503, 'GitHub was busy. Try again.');
}

/* Clears the registry in one commit, for starting over while testing: every file under reg/ except `keep` is copied
   to backups/<stamp>/reg/ (the same files, nothing uploaded again) and taken out of reg/. Pictures under coins/ stay.
   Returns { removed, backup }. */
export async function clearRegistry({ keep = [], stamp, message = 'Admin: registry cleared' }) {
  await ensureBranch();
  const r = repo();
  const must = (res, what) => { if (!res.ok) throw new HttpError(503, `Couldn’t ${what} on GitHub (${res.status}).`); return res.j; };
  for (let i = 0; i < 4; i++) {
    const head = must(await gh(`/repos/${r}/git/ref/heads/${BRANCH}`), 'read the meta branch').object.sha;
    const base = must(await gh(`/repos/${r}/git/commits/${head}`), 'read the meta branch').tree.sha;
    const root = must(await gh(`/repos/${r}/git/trees/${base}`), 'read the meta branch');
    const reg = (root.tree || []).find(e => e.path === 'reg' && e.type === 'tree');
    if (!reg) return { removed: 0, backup: null };
    const t = must(await gh(`/repos/${r}/git/trees/${reg.sha}?recursive=1`), 'list reg/');
    if (t.truncated) throw new HttpError(503, 'reg/ has too many files to clear in one go.');
    const files = (t.tree || []).filter(e => e.type === 'blob' && !keep.includes(`reg/${e.path}`));
    if (!files.length) return { removed: 0, backup: null };
    const backup = `backups/${stamp}`;
    const tree = [
      ...files.map(e => ({ path: `${backup}/reg/${e.path}`, mode: e.mode, type: 'blob', sha: e.sha })),
      ...files.map(e => ({ path: `reg/${e.path}`, mode: e.mode, type: 'blob', sha: null })),
    ];
    const nt = must(await gh(`/repos/${r}/git/trees`, { method: 'POST', body: JSON.stringify({ base_tree: base, tree }) }), 'write the cleared registry');
    const nc = must(await gh(`/repos/${r}/git/commits`, { method: 'POST', body: JSON.stringify({ message, tree: nt.sha, parents: [head] }) }), 'write the cleared registry');
    const up = await gh(`/repos/${r}/git/refs/heads/${BRANCH}`, { method: 'PATCH', body: JSON.stringify({ sha: nc.sha, force: false }) });
    if (up.ok) return { removed: files.length, backup };
    if (up.status !== 422 && up.status !== 409) throw new HttpError(503, `Couldn’t save the cleared registry to GitHub (${up.status}).`);
    await new Promise(ok => setTimeout(ok, 400 + Math.random() * 800));   // something else saved in between: start again
  }
  throw new HttpError(503, 'GitHub was busy. Try again.');
}

/* ---------- the registry ---------- */
export const coinPath = mint => `reg/coins/${mint}.json`;
export const propsPath = mint => `reg/props/${mint}.json`;
export const INDEX = 'reg/index.json';
export const CLAIMS = 'reg/claims.json';            // claims from reset's side of each pool: yours, and the bot's for holders
export const PAYOUTS = 'reg/payouts.json';          // the holder payout bot's public summary (bot/run.js)

export function summary(c) {
  const { mint, pool, config, mode, feeBps, barUsd, windowH, startUsd, startMcapSol, createdAt, dev, feeWallet, name, symbol, image, links, block0PartnerLamports, quote } = c;
  return { mint, pool, config, mode, feeBps, barUsd, windowH, startUsd, startMcapSol, createdAt, dev, feeWallet, name, symbol, image, links, block0PartnerLamports, ...(quote ? { quote } : {}) };
}
export async function saveCoin(coin, message) {
  await update(coinPath(coin.mint), () => coin, message);
  await update(INDEX, idx => {
    const list = (idx && idx.coins) || [];
    const i = list.findIndex(x => x.mint === coin.mint);
    const s = summary(coin);
    if (i >= 0) list[i] = s; else list.unshift(s);
    return { coins: list };
  }, message);
}
