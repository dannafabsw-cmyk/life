/* The launch configs: one per pairing token, start and graduation market cap (in whole units of the pairing token,
   see core.js startMcapSolFor and endMcapSolFor), made by reset itself and shared by every coin launched with them. A config holds the 1% fee and its split, the block0 tax and
   the curve; a pool takes all of them from its config when it's created, and the block0 tax counts from each pool's
   own launch, so sharing one is the same as making one per coin.
   reset makes a config the first time a pair is needed (its wallet pays the rent, about 0.01 SOL, once per pair)
   and keeps the list in reg/configs.json. That way the wallet launching a coin signs one transaction, not two. */
import { readJson, update } from './store.js';
import { buildConfig, WSOL } from './core.js';

export const CONFIGS = 'reg/configs.json';
const known = new Map();                                    // "start-end" → config address, checked on-chain (per server)
const making = new Map();                                   // "start-end" → the config being made right now

export async function sharedConfig(S, startMcapSol, endMcapSol, quote = null) {
  // SOL configs keep their old keys ("85-411"); any other pairing token's start with its mint
  const key = quote && quote.mint && quote.mint !== WSOL ? `${quote.mint}:${startMcapSol}-${endMcapSol}` : `${startMcapSol}-${endMcapSol}`;
  // a config names reset's wallet as the fee claimer and RESET_TREASURY: after either changes, new ones are made
  const a = S.authority(), t = S.treasury();
  const owner = `${a.publicKey.toBase58()}>${t ? t.toBase58() : ''}`, mem = `${owner}|${key}`;
  const mine = d => (d && d.byStart && (!d.owner || d.owner === owner) ? d.byStart : {});
  if (known.has(mem)) return known.get(mem);
  if (making.has(mem)) return making.get(mem);
  const job = (async () => {
    const { data } = await readJson(CONFIGS);
    const have = mine(data)[key];
    if (have && await S.conn().getAccountInfo(new S.L.w3.PublicKey(have), 'confirmed')) { known.set(mem, have); return have; }
    const kp = S.L.w3.Keypair.generate();
    const { tx, lastValidBlockHeight } = await buildConfig(S.L, { conn: S.conn(), client: S.client(), authority: a.publicKey, treasury: S.treasury(), config: kp.publicKey, startMcapSol, endMcapSol, ...(quote && quote.mint !== WSOL ? { quoteMint: quote.mint, quoteDecimals: quote.decimals } : {}) });
    tx.sign(a, kp);
    await S.sendAndConfirm(tx, lastValidBlockHeight);
    const addr = kp.publicKey.toBase58();
    await update(CONFIGS, cur => ({ owner, byStart: { ...mine(cur), [key]: addr } }), `Launch config: ${startMcapSol} ${quote && quote.symbol || 'SOL'} start, graduates at ${endMcapSol}`);
    known.set(mem, addr);
    return addr;
  })().finally(() => making.delete(mem));
  making.set(mem, job);
  return job;
}
