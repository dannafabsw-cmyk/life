/* Settings from the admin panel, saved in reg/settings.json on the meta branch. Once a setting is saved there, it
   replaces its Vercel environment variable: who can launch (OPEN, ALLOWED_WALLETS) and $RESET's CA (HOUSE_MINT). The
   file also lists the coins hidden from Explore. The public routes read it through a short cache, so they don't wait
   on GitHub each time; a change shows on the site within about 15 seconds. */
import { readJson, update } from './store.js';
import { isAddress, envSettings } from './env.js';

export const SETTINGS_PATH = 'reg/settings.json';
const TTL = 15_000;
let cache = null;                                           // { at, v }: the saved file, as last read

async function saved(fresh) {
  if (!process.env.GITHUB_TOKEN) return {};
  if (!fresh && cache && Date.now() - cache.at < TTL) return cache.v;
  try {
    const { data } = await readJson(SETTINGS_PATH);
    cache = { at: Date.now(), v: data && typeof data === 'object' ? data : {} };
  } catch {
    if (!cache) return {};                                  // GitHub can't be read and nothing's cached: Vercel's settings apply
  }
  return cache.v;
}

/* what applies right now: each saved value over Vercel's */
export function merge(s = {}, env = envSettings()) {
  const has = k => !!s && Object.prototype.hasOwnProperty.call(s, k);
  return {
    open: has('open') ? s.open === true : env.open,
    allowed: has('allowed') && Array.isArray(s.allowed) ? s.allowed.filter(isAddress) : env.allowed,
    houseMint: has('houseMint') ? (isAddress(s.houseMint) ? s.houseMint : '') : env.houseMint,
    hidden: Array.isArray(s && s.hidden) ? s.hidden.filter(isAddress) : [],
    payouts: ['test', 'on'].includes(s && s.payouts) ? s.payouts : 'off',   // holder payouts (the bot on Railway): off, test or on
    depositSol: Number(s && s.depositSol) >= 0.001 && Number(s.depositSol) <= 1000 ? Number(s.depositSol) : 3.5,   // a proposal's deposit
    houseDev: has('houseDev') && isAddress(s.houseDev) ? s.houseDev : '',   // the wallet that launches $RESET (an address only)
    resetAt: Number(s && s.resetAt) > 0 ? Number(s.resetAt) : 0,   // when the panel last cleared every coin and stat (the bot forgets older coins)
    from: { open: has('open') ? 'panel' : 'vercel', allowed: has('allowed') ? 'panel' : 'vercel', houseMint: has('houseMint') ? 'panel' : 'vercel' },
  };
}
export const settings = async (fresh = false) => merge(await saved(fresh));

/* change the saved settings: fn gets a copy of the saved object and returns the new one */
export async function saveSettings(fn, message) {
  const next = await update(SETTINGS_PATH, cur => ({ ...fn({ ...(cur || {}) }), savedAt: Date.now() }), message);
  cache = { at: Date.now(), v: next };
  return merge(next);
}
