/* POST /api/launch
   { action: 'prepare', ... }  build the launch: ONE transaction (4% dev cap and block0 tax built in) + a ticket.
                               It launches on a config reset made itself (api/_lib/configs.js), so the fees, the
                               block0 tax and the curve can only be the ones reset built.
   { action: 'swap', payer, quoteMint, lamports }  a coin paired with another token: the dev buy is entered in SOL, so
                               this builds a Jupiter swap of that SOL into the pairing token (its own transaction, signed
                               and sent before the launch); the launch then buys with what it gave
   { action: 'cosign', ticket, tx }  reset signs it as the pool's creator, after the wallet has signed
   { action: 'settle', ticket, sig } right after block0: take the block0 tax, hand the dev's fees to the dev's wallet, and
                                      add the coin to the Explore list. reset keeps the rename rights on every coin.
                                      If the tab closes first, the payout bot does it a minute later (_lib/handover.js). */
import { route, send, readBody, HttpError, signTicket, readTicket, ticketSecret } from './_lib/http.js';
import { solana, rpc, resetKey, status, gate, isAddress } from './_lib/env.js';
import { RULES, LIMIT, buildLaunch, setUnits, checkCosign, curveParams, maxDevBuyLamports, startMcapSolFor, endMcapSolFor } from './_lib/core.js';
import { solUsd, getJson, postJson } from './_lib/price.js';
import { sharedConfig } from './_lib/configs.js';
import { pumpGraduationSol } from './_lib/pump.js';
import { readQuote, tokenUsd, badgeChecker, isSol, SOL_QUOTE, curveIn, assertHealthy } from './_lib/quote.js';
import { cdnPrefix, infoPrefix, INFO_ID } from './_lib/store.js';
import { dryRun, unitsFor } from './_lib/dryrun.js';
import { finishLaunch, remember, forget } from './_lib/handover.js';
import { settings } from './_lib/settings.js';

const bytes = s => Buffer.byteLength(String(s || ''), 'utf8');
const b64 = tx => tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64');

export default route(async (req, res) => {
  if (req.method !== 'POST') throw new HttpError(405, 'Use POST.');
  const body = await readBody(req);
  if (!resetKey()) throw new HttpError(503, status().reason || 'Launching isn’t set up yet.');
  const { L, conn, client, authority, treasury, sendAndConfirm } = await solana();
  const { w3 } = L;
  const a = authority();
  const secret = ticketSecret(a.secretKey);

  if (body.action === 'swap') {
    const p = body;
    gate(p.payer, await settings());
    if (!isAddress(p.payer) || !isAddress(p.quoteMint)) throw new HttpError(400, 'That address isn’t valid.');
    const quote = await readQuote(p.quoteMint, { badge: badgeChecker(await solana()) });   // only into a token a curve can use
    if (isSol(quote)) throw new HttpError(400, 'A SOL coin’s dev buy needs no swap.');
    await assertHealthy(quote);                             // and that's safe to trade through
    const lamports = Math.round(Number(p.lamports));
    if (!(lamports >= 1e6 && lamports <= 100e9)) throw new HttpError(400, 'The dev buy needs to be between 0.001 and 100 SOL.');
    const q = await getJson(`https://lite-api.jup.ag/swap/v1/quote?inputMint=${SOL_QUOTE.mint}&outputMint=${quote.mint}&amount=${lamports}&slippageBps=100&restrictIntermediateTokens=true`);
    if (!q || !q.outAmount || q.error) throw new HttpError(502, `Jupiter couldn’t find a way to swap SOL into ${quote.symbol} right now. Try a smaller dev buy, or none.`);
    const sw = await postJson('https://lite-api.jup.ag/swap/v1/swap', { quoteResponse: q, userPublicKey: p.payer, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, prioritizationFeeLamports: 'auto' });
    if (!sw || !sw.swapTransaction) throw new HttpError(502, 'Jupiter didn’t build the swap. Try again in a moment.');
    // the launch buys with the least the swap can give (its slippage floor), so the wallet always has enough
    return send(res, 200, { tx: sw.swapTransaction, lastValidBlockHeight: sw.lastValidBlockHeight || null, out: String(q.outAmount), outMin: String(q.otherAmountThreshold || q.outAmount), quote });
  }

  if (body.action === 'prepare') {
    const p = body;
    gate(p.payer, await settings());
    for (const k of ['payer', 'mint']) if (!isAddress(p[k])) throw new HttpError(400, `That ${k} address isn’t valid.`);
    if (p.payer === a.publicKey.toBase58()) throw new HttpError(400, 'Launch from a wallet of your own.');
    const feeWallet = p.payer;                              // the dev's fees always go to the wallet that launches
    const name = String(p.name || '').trim(), symbol = String(p.symbol || '').trim(), uri = String(p.uri || ''), image = String(p.image || '');
    if (!name || bytes(name) > LIMIT.name) throw new HttpError(400, 'The name needs 1 to 32 characters.');
    if (!/^[A-Z0-9]{1,10}$/.test(symbol)) throw new HttpError(400, 'The ticker needs 1 to 10 letters or numbers.');
    const pre = cdnPrefix();
    const short = infoPrefix(req);
    const ours = uri.startsWith(pre) || (!!short && uri.startsWith(short) && INFO_ID.test(uri.slice(short.length)));
    if (!ours || bytes(uri) > LIMIT.uri) throw new HttpError(400, 'Upload the picture and info first.');
    if (image && !image.startsWith(pre)) throw new HttpError(400, 'The picture has to come from this site’s upload.');
    const mode = 'stake';                                   // every coin: holders propose, the dev approves
    // the pairing token (SOL unless the launcher picked another), checked before anything is built
    const quote = p.quoteMint && p.quoteMint !== SOL_QUOTE.mint
      ? (isAddress(p.quoteMint) ? await readQuote(p.quoteMint, { badge: badgeChecker(await solana()) }) : (() => { throw new HttpError(400, 'That pairing token address isn’t valid.'); })())
      : { ...SOL_QUOTE };
    await assertHealthy(quote);                             // real liquidity, and a real price (no-op for SOL)
    const devBuySol = Number(p.devBuySol || 0);              // in whole units of the pairing token
    if (!(devBuySol >= 0) || !Number.isFinite(devBuySol)) throw new HttpError(400, 'That dev buy isn’t a valid amount.');
    const links = {};
    for (const k of ['x', 'web']) { const v = String((p.links && p.links[k]) || '').trim(); if (v) { if (v.length > 200) throw new HttpError(400, 'That link is too long.'); links[k] = v; } }

    const sol = await solUsd();
    let startMcapSol = startMcapSolFor(sol);                // a $5K start, in SOL at today's price
    let endMcapSol = endMcapSolFor(sol, await pumpGraduationSol());   // graduating where pump.fun's coins do
    if (!startMcapSol) throw new HttpError(503, 'Couldn’t get SOL’s price to set the $5K start. Try again in a minute.');
    // the same dollar start and graduation, in the pairing token at its price right now (SOL: as is)
    const cv = curveIn(quote, { startSol: startMcapSol, endSol: endMcapSol, solUsd: sol, quoteUsd: isSol(quote) ? sol : await tokenUsd(quote.mint) });
    startMcapSol = cv.start; endMcapSol = cv.end;
    const quoteUsd = cv.usd;
    const unit = 10 ** quote.decimals;
    // raw units of the pairing token: what the swap gave (a token pair's dev buy is entered in SOL), or the amount typed
    let devLamports = !isSol(quote) && /^\d{1,18}$/.test(String(p.devRaw || '')) ? Number(p.devRaw) : Math.round(devBuySol * unit);
    if (devLamports > Number.MAX_SAFE_INTEGER) throw new HttpError(400, 'That dev buy isn’t a valid amount.');
    if (devLamports > 0) {                                  // the 4% cap
      const hi = Math.min(Number.MAX_SAFE_INTEGER, Math.ceil(50 * sol / quoteUsd * unit));   // about 50 SOL's worth, to search below
      const most = maxDevBuyLamports(L, client(), curveParams(L.d, RULES.feeBps, startMcapSol, endMcapSol, quote.decimals), hi);
      // a swap can land a touch over the 4% if the price moved: buy the 4%, and the rest stays in the dev's wallet
      if (devLamports > most && !isSol(quote) && p.devRaw) devLamports = most;
      if (devLamports > most) throw new HttpError(400, `That dev buy is over ${RULES.devMaxPct}% of the supply. The most is ${(most / unit).toFixed(Math.min(4, quote.decimals))} ${quote.symbol}.`);
    }
    const config = await sharedConfig(await solana(), startMcapSol, endMcapSol, quote);
    const b = await buildLaunch(L, {
      conn: conn(), client: client(), authority: a.publicKey,
      payer: new w3.PublicKey(p.payer), mint: new w3.PublicKey(p.mint), config: new w3.PublicKey(config),
      name, symbol, uri, devLamports, startMcapSol, endMcapSol, quoteMint: quote.mint, quoteDecimals: quote.decimals,
    });
    /* a test run on our own RPC before the wallet is asked: a launch that would fail stops here with the reason, and
       one that passes gets a compute limit with room for the checks the wallet adds itself (_lib/dryrun.js) */
    const dry = await dryRun(b64(b.tx), { rpc }).catch(() => null);
    if (dry && !dry.ok) {
      console.error('launch dry run failed', p.mint, dry.reason, dry.logs);
      throw new HttpError(409, `This launch would fail on Solana: ${dry.reason}. Nothing was sent.`);
    }
    setUnits(L, b.tx, unitsFor(dry, devLamports > 0));
    console.log('launch built', p.mint, { bytes: b.tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length, units: dry ? dry.units : null });
    const ticket = signTicket({ v: 2, t: Date.now(), payer: p.payer, feeWallet, mint: p.mint, config, pool: b.pool.toBase58(), name, symbol, uri, image, feeBps: RULES.feeBps, startUsd: RULES.startUsd, startMcapSol, mode, links, devBuySol: isSol(quote) ? devBuySol : devLamports / unit, devLamports, quote: isSol(quote) ? null : quote }, secret);
    return send(res, 200, {
      ticket, pool: b.pool.toBase58(), config, expectedTokens: b.expectedTokens.toString(),
      txs: [{ tx: b64(b.tx), lastValidBlockHeight: b.lastValidBlockHeight, cosign: true }],
    });
  }

  if (body.action === 'cosign') {
    const t = readTicket(body.ticket, secret, 60 * 60 * 1000);
    let tx;
    try { tx = w3.Transaction.from(Buffer.from(String(body.tx || ''), 'base64')); } catch { throw new HttpError(400, 'That transaction wasn’t readable.'); }
    checkCosign(L, { tx, ticket: t, authority: a.publicKey });
    tx.partialSign(a);
    await remember(t).catch(e => console.error('pending launch', e));   // so the hand-over happens even if the tab closes
    return send(res, 200, { tx: b64(tx) });
  }

  if (body.action === 'settle') {
    const t = readTicket(body.ticket, secret, 7 * 24 * 60 * 60 * 1000);
    const r = await finishLaunch({ L, conn, client, authority, treasury, sendAndConfirm }, t, body.sig);
    await forget(t.mint).catch(() => {});
    return send(res, 200, r);
  }

  throw new HttpError(400, 'Unknown action.');
});
