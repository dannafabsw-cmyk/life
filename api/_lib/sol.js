/* The Solana and Meteora libraries, and what needs them: the connection, Meteora's client, reset's keypair and sending
   reset's own transactions. Routes don't import this file directly: they call solana() in env.js, which loads it on
   first use and turns a load failure into a readable error. */
import * as w3 from '@solana/web3.js';
import * as d from '@meteora-ag/dynamic-bonding-curve-sdk';
import BN from 'bn.js';
import { HttpError } from './http.js';
import { RPC_URL, rpcAny, resetKey, treasuryAddress, depositKey, deployKey } from './env.js';

export const L = { w3, d, BN };

let _conn, _client, _auth;
// every call goes through rpcFetch, so it moves on to a spare RPC link when one runs out (env.js)
export const conn = () => (_conn ||= new w3.Connection(RPC_URL, { commitment: 'confirmed', fetch: (_url, init) => rpcAny(init && init.body) }));
export const client = () => (_client ||= new d.DynamicBondingCurveClient(conn(), 'confirmed'));

/* the proposals wallet's keypair (PROPOSALS_KEY, else reset's own), or null */
let _dep;
export function depositor() {
  if (_dep === undefined) { const k = depositKey(); _dep = k ? w3.Keypair.fromSecretKey(k.secret) : null; }
  return _dep;
}

/* the $RESET deployer's keypair (RESET_DEPLOY_KEY), or null */
let _dk = { raw: undefined, v: null };
export function deployer() {
  const k = deployKey(), raw = k ? k.address : null;
  if (_dk.raw !== raw) _dk = { raw, v: k ? w3.Keypair.fromSecretKey(k.secret) : null };
  return _dk.v;
}

/* reset's keypair, or null when RESET_KEY is missing or invalid (env.js checks it) */
export function authority() {
  if (_auth === undefined) { const k = resetKey(); _auth = k ? w3.Keypair.fromSecretKey(k.secret) : null; }
  return _auth;
}
export function treasury() {
  const t = treasuryAddress();
  return t ? new w3.PublicKey(t) : null;
}

/* send a transaction signed by reset and wait for it (well inside Vercel's time limit) */
export async function sendAndConfirm(tx, lastValidBlockHeight, ms = 45_000) {
  const raw = tx.serialize();
  const c = conn();
  const sig = await c.sendRawTransaction(raw, { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 3 });
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await new Promise(r => setTimeout(r, 1500));
    const st = (await c.getSignatureStatuses([sig])).value[0];
    if (st && st.err) throw new HttpError(502, 'reset’s transaction failed on-chain: ' + JSON.stringify(st.err));
    if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) return sig;
    const h = await c.getBlockHeight('confirmed').catch(() => 0);
    if (lastValidBlockHeight && h > lastValidBlockHeight) {
      // a last look, in case it landed right at the end
      for (let i = 0; i < 3; i++) {
        await new Promise(r => setTimeout(r, 1500));
        const late = (await c.getSignatureStatuses([sig], { searchTransactionHistory: true }).catch(() => ({ value: [null] }))).value[0];
        if (late && late.err) throw new HttpError(502, 'reset’s transaction failed on-chain: ' + JSON.stringify(late.err));
        if (late && (late.confirmationStatus === 'confirmed' || late.confirmationStatus === 'finalized')) return sig;
      }
      throw new HttpError(502, 'reset’s transaction expired. Try again.');
    }
    c.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => {});
  }
  throw new HttpError(504, 'reset’s transaction is still confirming. Try again in a minute.');
}
