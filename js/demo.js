/* Example coins for the design preview only (config.preview = true). None of these exist on-chain, and "example"
   stands in wherever a real coin would have a CA. */
const pic = (bg, fg, shape) => {
  const shapes = {
    ring: `<circle cx="50" cy="50" r="26" fill="none" stroke="${fg}" stroke-width="12"/>`,
    tri: `<path d="M50 22 L80 74 L20 74 Z" fill="${fg}"/>`,
    bars: `<rect x="22" y="24" width="56" height="12" fill="${fg}"/><rect x="22" y="44" width="56" height="12" fill="${fg}"/><rect x="22" y="64" width="56" height="12" fill="${fg}"/>`,
    dot: `<circle cx="50" cy="50" r="22" fill="${fg}"/><circle cx="50" cy="50" r="8" fill="${bg}"/>`,
    half: `<path d="M24 50 A26 26 0 0 1 76 50 Z" fill="${fg}"/><rect x="24" y="56" width="52" height="10" fill="${fg}"/>`,
    sq: `<rect x="28" y="28" width="44" height="44" rx="6" fill="${fg}" transform="rotate(12 50 50)"/>`,
  };
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="${bg}"/>${shapes[shape]}</svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
};
const H = 3600e3, now = Date.now();
const THRESHOLD = 131.5;                                    // SOL raised when a reset curve fills (55.92 → 540 SOL market cap)

export const DEMO = [
  { mint: 'example-1', name: 'Night Train', symbol: 'NIGHT', image: pic('#1E2A78', '#F2A900', 'ring'), mode: 'stake', barUsd: 250, windowH: 24, feeBps: 100, curvePct: 62, mcapUsd: 31400, priceUsd: 0.0000314, createdAt: now - 3 * H, dev: 'example',
    description: 'Started as a bus. Holders voted it onto the rails.',
    history: [
      { t: now - 3 * H, name: 'Night Bus', symbol: 'BUS', image: pic('#7A2E2E', '#F2EEE2', 'half'), by: 'launch' },
      { t: now - 1.2 * H, name: 'Night Train', symbol: 'NIGHT', image: pic('#1E2A78', '#F2A900', 'ring'), by: 'stake', source: 'example', reason: 'Trains are the meta tonight. Buses aren’t.' },
    ],
    proposals: [
      { id: 'p1', kind: 'vamp', status: 'open', deposit: { lamports: '3500000000', state: 'held' }, name: 'Last Train', symbol: 'LAST', image: pic('#0F5132', '#F2EEE2', 'tri'), source: 'example', reason: 'The last-train meta is running. Same holders, new ticket.', endsAt: now + 14.4 * H,
        changes: ['name', 'symbol', 'image'], from: { name: 'Night Train', symbol: 'NIGHT', image: '' },
        lookalikes: [{ mint: 'example', name: 'Last Train', symbol: 'LAST', mcap: 1_840_000, at: now - 9 * H, source: true, biggest: true }, { mint: 'example2', name: 'Last Train', symbol: 'LAST', mcap: 41_000, at: now - 7 * H }, { mint: 'example3', name: 'The Last Train', symbol: 'LAST', mcap: 8_200, at: now - 3 * H }] },
      { id: 'p2', kind: 'custom', status: 'open', deposit: { lamports: '3500000000', state: 'held' }, name: 'Night Train', symbol: 'SLEEP', image: pic('#1E2A78', '#F2A900', 'ring'), changes: ['symbol'], from: { name: 'Night Train', symbol: 'NIGHT', image: '' }, reason: 'Slower meta, longer hold. Fits the night theme.', endsAt: now + 21.1 * H },
      { id: 'p3', kind: 'vamp', status: 'rejected', deposit: { lamports: '3500000000', state: 'refunded' }, name: 'Ghost Bus', symbol: 'GHOST', image: pic('#5C5F66', '#F2EEE2', 'half'), source: 'example', reason: 'Back to buses, but spooky.', endsAt: now - 2 * H, decidedAt: now - 2.5 * H },
    ] },
  { mint: 'example-2', name: 'Platform Nine', symbol: 'NINE', image: pic('#F2A900', '#17191E', 'bars'), mode: 'stake', barUsd: 250, windowH: 24, feeBps: 100, curvePct: 18, mcapUsd: 8600, priceUsd: 0.0000086, createdAt: now - 0.7 * H, dev: 'example',
    description: 'Departing soon.', history: [{ t: now - 0.7 * H, name: 'Platform Nine', symbol: 'NINE', image: pic('#F2A900', '#17191E', 'bars'), by: 'launch' }] },
  { mint: 'example-3', name: 'Late Again', symbol: 'LATE', image: pic('#CF3F28', '#F2EEE2', 'dot'), mode: 'stake', barUsd: 250, windowH: 24, feeBps: 100, curvePct: 100, mcapUsd: 184000, priceUsd: 0.000184, createdAt: now - 52 * H, dev: 'example',
    description: 'Graduated. Still late.', history: [
      { t: now - 52 * H, name: 'On Time', symbol: 'ONTIME', image: pic('#1D7F50', '#F2EEE2', 'sq'), by: 'launch' },
      { t: now - 30 * H, name: 'Delayed', symbol: 'DELAY', image: pic('#6B6F68', '#F2EEE2', 'half'), by: 'stake', source: 'example', reason: 'Delay coins are running on Meteora today.' },
      { t: now - 9 * H, name: 'Late Again', symbol: 'LATE', image: pic('#CF3F28', '#F2EEE2', 'dot'), by: 'stake', source: 'example', reason: 'Late is the bigger runner. Same holders.' },
    ] },
  { mint: 'example-4', name: 'Signal Failure', symbol: 'FAIL', image: pic('#17191E', '#CF3F28', 'tri'), mode: 'stake', barUsd: 250, windowH: 24, feeBps: 100, curvePct: 7, mcapUsd: 4900, priceUsd: 0.0000049, createdAt: now - 0.2 * H, dev: 'example',
    description: '', history: [{ t: now - 0.2 * H, name: 'Signal Failure', symbol: 'FAIL', image: pic('#17191E', '#CF3F28', 'tri'), by: 'launch' }], proposals: [] },
  { mint: 'example-5', name: 'Mind the Gap', symbol: 'GAP', image: pic('#E9E4D4', '#1E2A78', 'sq'), mode: 'stake', barUsd: 250, windowH: 24, feeBps: 100, curvePct: 35, mcapUsd: 14800, priceUsd: 0.0000148, createdAt: now - 6 * H, dev: 'example',
    description: '', history: [{ t: now - 6 * H, name: 'Mind the Gap', symbol: 'GAP', image: pic('#E9E4D4', '#1E2A78', 'sq'), by: 'launch' }] },
].map(c => ({ ...c, thresholdSol: THRESHOLD, raisedSol: Math.round(c.curvePct * THRESHOLD) / 100, feesSol: Math.round(c.curvePct * THRESHOLD) / 10000, migrated: c.curvePct >= 100 }));
