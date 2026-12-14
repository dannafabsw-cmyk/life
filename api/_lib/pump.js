/* pump.fun's graduation, read from pump.fun itself: reset's curve graduates at the same market cap (in SOL) as
   pump.fun's. pump.fun keeps its curve settings in one account (its "global" account): the virtual SOL and tokens a
   coin starts with, the tokens for sale on the curve, and the supply. Its curve is complete when every token for
   sale is sold, and its market cap then is virtual SOL × supply ÷ virtual tokens, worked out below. If pump.fun
   changes its settings, reset follows. If the account can't be read, the settings it had last are used. */
import { rpc } from './env.js';

export const PUMP_GLOBAL = '4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf';
export const PUMP_DEFAULTS = { virtualTokens: 1_073_000_000_000_000n, virtualSol: 30_000_000_000n, realTokens: 793_100_000_000_000n, supply: 1_000_000_000_000_000n };
const KEEP_MS = 60 * 60_000;
let kept = { at: 0, v: null };

/* the global account's bytes → its curve settings (8-byte tag, a flag, two addresses, then the numbers), or null */
export function decodeGlobal(buf) {
  if (!buf || buf.length < 105) return null;
  const u64 = o => buf.readBigUInt64LE(o);
  const v = { virtualTokens: u64(73), virtualSol: u64(81), realTokens: u64(89), supply: u64(97) };
  // only numbers that make a curve (and look like pump.fun's): anything else is a layout we don't know
  if (!(v.realTokens > 0n && v.realTokens < v.virtualTokens && v.supply > 0n && v.virtualSol > 0n)) return null;
  if (v.virtualSol < 1_000_000_000n || v.virtualSol > 1_000_000_000_000n) return null;
  return v;
}

/* the market cap, in SOL, when a pump.fun curve with these settings completes */
export function pumpEndSol(v = PUMP_DEFAULTS) {
  const left = v.virtualTokens - v.realTokens;               // virtual tokens once every token for sale is sold
  const solEnd = Number(v.virtualSol) * Number(v.virtualTokens) / Number(left);   // x·y stays the same
  return solEnd / 1e9 * Number(v.supply) / Number(left);
}

/* a whole pump.fun curve, in SOL: where it starts, where it graduates, and the SOL buyers put in to fill it */
export function pumpCurve(v = PUMP_DEFAULTS) {
  const left = v.virtualTokens - v.realTokens;
  const vs = Number(v.virtualSol) / 1e9;
  return {
    startSol: vs * Number(v.supply) / Number(v.virtualTokens),
    endSol: pumpEndSol(v),
    fillSol: vs * Number(v.virtualTokens) / Number(left) - vs,  // the curve's SOL at the end, less the virtual SOL it began with
  };
}

/* pump.fun's curve, read from Solana at most once an hour */
export async function pumpNow({ read = () => rpc('getAccountInfo', [PUMP_GLOBAL, { encoding: 'base64', commitment: 'confirmed' }]), now = Date.now() } = {}) {
  if (kept.v && now - kept.at < KEEP_MS) return kept.v;
  let v = null;
  try {
    const r = await read();
    const data = r && r.value && r.value.data;
    v = decodeGlobal(data ? Buffer.from(data[0], 'base64') : null);
  } catch (e) { console.error('pump.fun global', e.message || e); }
  const c = pumpCurve(v || PUMP_DEFAULTS);
  kept = { at: v ? now : now - KEEP_MS + 5 * 60_000, v: c };     // a failed read is tried again in 5 minutes
  return c;
}
/* pump.fun's graduation market cap in SOL */
export const pumpGraduationSol = async o => (await pumpNow(o)).endSol;
