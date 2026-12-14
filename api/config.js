/* GET /api/config: the public settings the pages need (no secrets). */
import { route, send } from './_lib/http.js';
import { solana, status, resetKey, treasuryAddress } from './_lib/env.js';
import { pumpNow } from './_lib/pump.js';
import { RULES, SUPPLY, curveParams, maxDevBuyLamports, startMcapSolFor, endMcapSolFor } from './_lib/core.js';
import { solUsd } from './_lib/price.js';
import { settings } from './_lib/settings.js';
import { coinCard } from './_lib/card.js';

const maxDev = new Map();                                   // the most a dev can buy (4% of the supply), in SOL, per start and graduation
export default route(async (req, res) => {
  let libError = '';
  const [set, sol] = await Promise.all([settings(), solUsd()]);
  const start = startMcapSolFor(sol) || RULES.startMcapSol;  // a $5K start, in SOL at today's price
  const pump = await pumpNow();
  const end = endMcapSolFor(sol, pump.endSol) || RULES.migrationMcapSol;  // graduating where pump.fun's coins do
  const key = `${start}-${end}`;
  if (!maxDev.has(key)) {
    try {
      const S = await solana();
      const params = curveParams(S.L.d, RULES.feeBps, start, end);
      // the most a dev can buy, and the SOL that fills the curve (Meteora's own number for this curve)
      maxDev.set(key, { dev: maxDevBuyLamports(S.L, S.client(), params) / 1e9, fill: Number(params.migrationQuoteThreshold.toString()) / 1e9 });
    }
    catch (e) { libError = e.message || 'The server couldn’t load its Solana code.'; }
  }
  const st = status(libError, set), k = resetKey();
  const house = set.houseMint || null;
  send(res, 200, {
    ready: st, reason: st.reason,
    authority: k ? k.address : null, treasury: treasuryAddress(),
    rules: { taxPct: RULES.taxBps / 100, devMaxPct: RULES.devMaxPct, feePct: RULES.feeBps / 100, protocolPct: RULES.protocolPct, creatorPct: RULES.creatorPct, holdersPct: RULES.holdersPct, depositSol: RULES.depositSol, windowH: RULES.windowH },
    curve: { supply: SUPPLY, startUsd: RULES.startUsd },
    maxDevBuySol: maxDev.has(key) ? maxDev.get(key).dev : null,
    // filling the curve, next to pump.fun's (read from pump.fun's settings): market caps and SOL, all in SOL
    fill: { reset: { startSol: start, endSol: end, fillSol: maxDev.has(key) ? maxDev.get(key).fill : null }, pump: pump },
    solUsd: sol,
    houseMint: house,
    houseCoin: house ? await coinCard(house) : null,         // $RESET's ticker and picture, for the pill on the home page
  }, libError ? 'no-store' : 'public, s-maxage=30');
});
