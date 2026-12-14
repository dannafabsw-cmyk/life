/* A test run of a transaction on our own RPC before a wallet is asked to sign it (no signatures needed). Phantom asks
   apps to do this: a transaction that would fail is exactly what its "This dApp could be malicious" page is for, and
   this way the person gets the real reason instead, before anything is signed.
   Returns { ok: true, units } | { ok: false, reason, logs } | null when the test run itself couldn't be done (the RPC
   didn't answer): then nothing is known and the launch goes ahead as before. A failure is checked again a moment later
   before it counts, since the RPC can be a beat behind something that only just confirmed. */
export async function dryRun(b64tx, { rpc, tries = 3, waitMs = 1200, sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    if (i) await sleep(waitMs);
    let v;
    try { v = (await rpc('simulateTransaction', [b64tx, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }])).value; }
    catch { return last; }
    if (!v) return last;
    if (!v.err) return { ok: true, units: Number(v.unitsConsumed) || 0 };
    last = { ok: false, reason: whyFailed(v.err, v.logs || []), logs: (v.logs || []).slice(-12) };
  }
  return last;
}

/* the reason in plain words, from the program logs */
export function whyFailed(err, logs = []) {
  const all = logs.join('\n');
  if (/insufficient lamports/i.test(all)) return 'your wallet doesn’t have enough SOL for it';
  if (/insufficient funds/i.test(all)) return 'your wallet doesn’t hold enough to pay for it';
  if (/exceeded CUs meter|computational budget exceeded/i.test(all)) return 'it needs more compute than a transaction allows';
  if (err === 'AccountNotFound') return 'your wallet has no SOL in it';
  const m = /Error Message: ([^\n]+)/.exec(all);
  if (m) return m[1].trim().replace(/\.$/, '').slice(0, 140);
  return (typeof err === 'string' ? err : JSON.stringify(err)).slice(0, 140);
}

/* The compute limit for a launch: what the test run used, plus room for the checks a wallet adds on its own before
   signing (Phantom's Lighthouse assertions run inside the same limit). Without a test run: a fixed, generous limit. */
export function unitsFor(dry, devBuy) {
  if (dry && dry.ok && dry.units > 0) return Math.min(1_200_000, Math.max(300_000, Math.ceil(dry.units / 10_000) * 10_000 + 200_000));
  return devBuy ? 600_000 : 300_000;
}
