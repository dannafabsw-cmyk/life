// The settings the admin panel can change, and what counts as a valid value for each.
// Pure logic, covered by test.mjs. Secrets (wallet key, RPC, admin password) are not settings.

export const RULES = {
  paused: { type: 'bool', label: 'Trading off' },
  claimFees: { type: 'bool', label: 'Claim creator fees' },
  pulseSeconds: { type: 'number', min: 5, max: 3600, int: true, label: 'Seconds between beats' },
  buyPctMin: { type: 'number', min: 0.1, max: 50, label: 'Smallest beat, % of the wallet' },
  buyPctMax: { type: 'number', min: 0.1, max: 50, label: 'Biggest beat, % of the wallet' },
  maxBuySol: { type: 'number', min: 0.005, max: 10, label: 'Largest single buy in SOL' },
  sellBackMin: { type: 'number', min: 0, max: 100, label: 'Smallest sell-back %' },
  sellBackMax: { type: 'number', min: 0, max: 100, label: 'Biggest sell-back %' },
  sellAfterMin: { type: 'number', min: 1, max: 100, int: true, label: 'Soonest sell-back, in beats' },
  sellAfterMax: { type: 'number', min: 1, max: 100, int: true, label: 'Latest sell-back, in beats' },
  maxCoins: { type: 'number', min: 1, max: 50, int: true, label: 'Number of coins traded' },
  coinsPerBeat: { type: 'number', min: 1, max: 50, int: true, label: 'Coins bought per beat' },
  minMcapUsd: { type: 'number', min: 0, max: 1e9, label: 'Market cap floor in USD' },
  cycleMinutes: { type: 'number', min: 1, max: 1440, label: 'Minutes between fee claims' },
  reserveSol: { type: 'number', min: 0, max: 10, label: 'SOL kept in reserve' },
  slippagePct: { type: 'number', min: 1, max: 50, label: 'Slippage percent' },
  lifelineMint: { type: 'mint', label: '$LIFELINE contract address' },
  xUrl: { type: 'xurl', label: 'X link' },
};

// Keeps the known settings from `input`, each checked against its rule.
// Returns { values, errors }. With strict, a bad value throws instead (used for environment variables).
export function cleanSettings(input, { strict = false, source = 'setting' } = {}) {
  const values = {}, errors = [];
  for (const [key, rule] of Object.entries(RULES)) {
    if (!input || !(key in input) || input[key] === undefined || input[key] === null) continue;
    const raw = input[key];
    if (rule.type === 'bool') {
      if (typeof raw === 'boolean') values[key] = raw;
      else if (/^(1|true|yes|on)$/i.test(String(raw))) values[key] = true;
      else if (/^(0|false|no|off)$/i.test(String(raw))) values[key] = false;
      else errors.push(`${rule.label} must be on or off.`);
    } else if (rule.type === 'number') {
      const v = typeof raw === 'number' ? raw : String(raw).trim() === '' ? NaN : Number(raw);
      if (!Number.isFinite(v) || v < rule.min || v > rule.max) errors.push(`${rule.label} must be between ${rule.min} and ${rule.max}.`);
      else if (rule.int && !Number.isInteger(v)) errors.push(`${rule.label} must be a whole number.`);
      else values[key] = v;
    } else if (rule.type === 'mint') {
      const v = String(raw).trim();
      if (v === '' || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v)) values[key] = v;
      else errors.push(`${rule.label} doesn't look like a Solana address.`);
    } else if (rule.type === 'xurl') {
      const v = String(raw).trim();
      if (v === '' || /^https:\/\/(x|twitter)\.com\/[A-Za-z0-9_]{1,15}\/?$/.test(v)) values[key] = v;
      else errors.push(`${rule.label} must look like https://x.com/yourname.`);
    }
  }
  if (strict && errors.length) throw new Error(`Bad ${source}: ${errors.join(' ')}`);
  return { values, errors };
}

// Each range's low end must not be above its high end. `merged` is the settings as they would be after saving.
export function checkRanges(merged) {
  const errors = [];
  for (const [lo, hi, what] of [['buyPctMin', 'buyPctMax', 'beat size'], ['sellBackMin', 'sellBackMax', 'sell-back %'], ['sellAfterMin', 'sellAfterMax', 'sell-back timing']]) {
    if (merged[lo] > merged[hi]) errors.push(`The smallest ${what} can't be more than the biggest.`);
  }
  return errors;
}
