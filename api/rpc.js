/* POST /api/rpc: passes the page's Solana requests to an RPC server, so an RPC key (if you use one) stays in Vercel.
   RPC_URL is optional; without it this uses the free publicnode endpoint. Only the calls the pages need are allowed. */
import { route, readBody, HttpError } from './_lib/http.js';
import { rpcAny } from './_lib/env.js';

const ALLOWED = new Set([
  'getAccountInfo', 'getMultipleAccounts', 'getLatestBlockhash', 'getBalance', 'getMinimumBalanceForRentExemption',
  'sendTransaction', 'simulateTransaction', 'getSignatureStatuses', 'getSlot', 'getBlockHeight', 'getFeeForMessage',
  'getTokenSupply', 'getTokenAccountBalance', 'getTokenAccountsByOwner', 'getEpochInfo', 'getVersion', 'getGenesisHash',
  'isBlockhashValid', 'getRecentPrioritizationFees',
]);

export default route(async (req, res) => {
  if (req.method !== 'POST') throw new HttpError(405, 'Use POST.');
  const body = await readBody(req);
  const calls = Array.isArray(body) ? body : [body];
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  if (!calls.length || calls.length > 20 || calls.some(c => !c || !ALLOWED.has(c.method))) {
    res.statusCode = 400;
    return res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32601, message: 'That call isn’t allowed here.' } }));
  }
  try {
    const r = await rpcAny(JSON.stringify(body));           // the first RPC link that works; a send goes out through all of them
    res.statusCode = r.status;
    res.end(await r.text());
  } catch {
    res.statusCode = 502;
    res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Couldn’t reach the Solana RPC. Try again in a moment.' } }));
  }
});
