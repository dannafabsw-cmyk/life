/* The pages in a real browser, using the design-preview build (example coins, wallets off): nothing throws, nothing
   scrolls sideways on a phone, and the launch ticket, Explore tabs and coin pages behave. Needs Playwright
   (npm i -D playwright && npx playwright install chromium); skipped when it isn't installed. Run: npm test */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let chromium = null;
try { ({ chromium } = await import('playwright')); } catch {
  for (const dir of [process.env.PLAYWRIGHT_DIR, '/opt/npm-tools/node_modules/'].filter(Boolean)) {
    try { ({ chromium } = createRequire(dir)('playwright')); break; } catch { /* try the next */ }
  }
}

/* the preview build: the static pages with js/config.js set to preview */
function buildPreview() {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'reset-preview-'));
  for (const f of fs.readdirSync(ROOT)) if (f.endsWith('.html')) fs.copyFileSync(path.join(ROOT, f), path.join(out, f));
  fs.cpSync(path.join(ROOT, 'assets'), path.join(out, 'assets'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'js'), path.join(out, 'js'), { recursive: true });
  fs.writeFileSync(path.join(out, 'js/config.js'), "export default { api: '', preview: true, exampleSolUsd: 80 };\n");
  return out;
}
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff': 'font/woff', '.png': 'image/png', '.txt': 'text/plain' };
function serve(dir) {
  const srv = http.createServer((req, res) => {
    let p = path.join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (p.startsWith(dir) && fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, 'index.html');   // as GitHub Pages does
    if (!p.startsWith(dir) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.statusCode = 404; return res.end(); }
    res.setHeader('Content-Type', TYPES[path.extname(p)] || 'application/octet-stream');
    fs.createReadStream(p).pipe(res);
  });
  return new Promise(r => srv.listen(0, '127.0.0.1', () => r({ srv, base: `http://127.0.0.1:${srv.address().port}` })));
}
// a tiny PNG for the picture input
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/eL9GtQAAAABJRU5ErkJggg==', 'base64');

test('pages in a browser', { skip: !chromium && 'Playwright isn’t installed' }, async t => {
  const dir = buildPreview();
  const pic = path.join(dir, 'pic.png'); fs.writeFileSync(pic, PNG);
  const { srv, base } = await serve(dir);
  const browser = await chromium.launch();
  const errors = [];
  const open = async (w, h) => {
    const p = await browser.newPage({ viewport: { width: w, height: h } });
    // (leaving a page for a plain file aborts the browser's page-to-page fade, and Chrome logs that as an error)
    p.on('pageerror', e => { if (!/ViewTransition opt-in disabled/.test(String(e))) errors.push(`${p.url()} ${e}`); });
    // assets/x.png is X's own logo, added by hand from X's brand kit; until then the button shows a plain X
    p.on('console', m => { if (m.type() === 'error' && !/\/assets\/x\.png$/.test(m.location().url || '')) errors.push(`${p.url()} ${m.text()}`); });
    return p;
  };
  try {
    await t.test('home: the top coin and the $RESET pill without a CA yet', async () => {
      const p = await open(1280, 900);
      await p.goto(base + '/index.html');
      assert.equal(await p.locator('#live tr').count(), 1);                       // only the biggest coin by market cap
      assert.match(await p.textContent('#live tr'), /Late Again/);
      assert.equal(await p.locator('#live .st i').count(), 0);                    // no "1h ago"
      assert.equal(await p.locator('#how .spec').count(), 0);                     // how a coin changes lives on How it works
      assert.deepEqual(await p.locator('.foot-links a').allTextContents(), ['Launch a coin', 'Explore', 'Stats']);
      // the pill: just a picture, the ticker and Copy CA (greyed until the CA is set in the admin panel)
      assert.equal(await p.getAttribute('#houseTk', 'aria-label'), '$RESET');
      assert.equal(await p.textContent('#houseSym'), 'RESET');
      assert.equal(await p.textContent('#houseCopy'), 'CA soon');
      assert.equal(await p.locator('#reset a, #reset code, #reset small').count(), 0);
      // the board flips one ticker through RESET → THE → META
      assert.equal(await p.getAttribute('#heroFlap', 'aria-label'), 'RESET');
      await p.waitForFunction(() => document.querySelector('#heroFlap').getAttribute('aria-label') === 'THE', null, { timeout: 4000 });
      await p.waitForFunction(() => document.querySelector('#heroFlap').getAttribute('aria-label') === 'META', null, { timeout: 4000 });
      assert.equal(await p.isHidden('#note'), true);                      // the top notice bar never shows
      assert.equal(await p.getAttribute('#houseCopy', 'aria-disabled'), 'true');
      await p.click('#houseCopy', { force: true });          // aria-disabled, but it still explains itself
      assert.equal(await p.isHidden('#note'), true);
      // every coin opens at $5K; the curve's SOL target is never shown
      assert.match(await p.textContent('.strip'), /Starts at\s*\$5K/);
      assert.doesNotMatch(await p.textContent('body'), /\d\s*SOL market cap|to bond|540/);
      // the menu's $RESET link explains itself until $RESET's CA is set
      await p.click('header a[data-house]');
      assert.equal(await p.isHidden('#note'), true);
      assert.equal(new URL(p.url()).pathname, '/index.html');
      // the footer: the logo, the line, a few links
      assert.equal(await p.textContent('.foot .tag'), 'reset the trenches.');
      assert.doesNotMatch(await p.textContent('.foot'), /high risk|How it works/);
      const split = p.locator('.split-card .split');
      assert.deepEqual(await split.locator('tbody .nm').allTextContents(), ['Holders', 'Dev', '$RESET buyback & burn', 'Meteora']);
      assert.deepEqual(await split.locator('tbody .sh').allTextContents(), ['40%', '30%', '10%', '20%']);
      assert.deepEqual(await split.locator('tbody .pt').allTextContents(), ['0.40%', '0.30%', '0.10%', '0.20%']);
      assert.equal(await split.locator('.seg').count(), 4);
      assert.match(await split.locator('.split-note').textContent(), /exactly, the dev gets 30\.4% and the burn 9\.6%/);
      assert.equal(await split.locator('.donut-c b').textContent(), '40%');
      await split.locator('tr[data-k="burn"]').hover();
      assert.equal(await split.locator('.donut-c b').textContent(), '10%');
      assert.equal(await split.locator('.donut-c span').textContent(), 'burns $RESET');
      assert.equal(await split.locator('.seg.on').getAttribute('data-k'), 'burn');
    });

    await t.test('launch: the ticket follows the form', async () => {
      const p = await open(1280, 900);
      await p.goto(base + '/launch.html');
      await p.fill('#name', 'Night Train');
      await p.type('#sym', 'night-1');
      assert.equal(await p.inputValue('#sym'), 'NIGHT1');
      assert.equal(await p.textContent('#tkName'), 'Night Train');
      assert.equal(await p.textContent('#tkFlap'), '$NIGHT1');                       // plain text, no tiles
      await p.setInputFiles('#pic', pic);
      assert.match(await p.textContent('#picN'), /pic\.png/);
      await p.fill('#devBuy', '0.8');
      assert.equal(await p.textContent('#payDev'), '0.8 SOL');
      await p.fill('#devBuy', 'abc');
      assert.match(await p.textContent('#devHint'), /in SOL/);
      assert.match(await p.textContent('#tkMode'), /Anyone proposes, you approve/);
      assert.equal(await p.textContent('#kvFee'), '1%');
      assert.equal(await p.textContent('#kvOpen'), '$5K');
      // the form only asks for what the dev fills in: the coin, links, dev buy. The fixed rules live on How it works.
      assert.deepEqual(await p.locator('form .step-h h2').allTextContents(), ['01 — The coin', '02 — Links', '03 — Pair with', '04 — Dev buy']);
      assert.equal(await p.textContent('#pairSym'), 'SOL');                   // SOL unless the dev picks something else
      assert.equal(await p.textContent('#kvPair'), 'SOL');
      assert.equal(await p.locator('input[type="radio"]').count(), 0);
      assert.equal(await p.locator('#feeWallet').count(), 0);              // the dev's fees go to the wallet that launches
      assert.doesNotMatch(await p.textContent('form'), /Who can change it|Starting market cap|Trading fee|Fee wallet/);
      // the ticket: one short list (the split lives in the chart under it)
      assert.deepEqual(await p.locator('.ticket .kv dt').allTextContents(), ['Pairs with', 'Dev buy', 'Opens at', 'Trading fee', 'Block0', 'Liquidity', 'Deployer shown', 'Network rent']);
      // where the 1% goes sits under the ticket, not in the form, and calls the dev "Dev"
      assert.equal(await p.locator('form .split').count(), 0);
      const fees = p.locator('.ticket .tk-fees .split');
      assert.deepEqual(await fees.locator('tbody .nm').allTextContents(), ['Holders', 'Dev', '$RESET buyback & burn', 'Meteora']);
      assert.deepEqual(await fees.locator('tbody .sh').allTextContents(), ['40%', '30%', '10%', '20%']);
      assert.equal(await fees.locator('.pt').count(), 0);
      assert.match(await fees.locator('.split-note').textContent(), /the dev gets 30\.4% and the burn 9\.6%/);
      await fees.locator('tr[data-k="dev"]').hover();
      assert.equal(await fees.locator('.donut-c b').textContent(), '30%');
      assert.equal(await fees.locator('.donut-c span').textContent(), 'to the dev');
      await fees.locator('tr[data-k="meteora"]').hover();
      assert.equal(await fees.locator('.donut-c span').textContent(), 'to Meteora');
      await p.mouse.move(5, 5);
      assert.equal(await fees.locator('.donut-c b').textContent(), '40%');
      // taller than the screen, so the side column sticks by its bottom edge
      const side = await p.evaluate(() => { const a = document.querySelector('.ticket'); return { top: parseFloat(a.style.top), h: a.offsetHeight }; });
      assert.equal(side.top, Math.min(92, 900 - side.h - 16));
      assert.equal(await p.locator('#tg').count(), 0);
      assert.match(await p.textContent('label.field:has(#desc) .lab'), /optional/);
      await p.click('#go');
      assert.match(await p.textContent('#status'), /design preview/);
    });

    await t.test('the dive: a depth gauge on Home and How it works that reaches the trenches at the footer', async () => {
      const p = await open(1280, 900);
      await p.goto(base + '/index.html');
      assert.equal(await p.isVisible('.gauge'), true);
      assert.equal(await p.textContent('.gauge .g-m'), '0 m');
      assert.equal(await p.textContent('.gauge .g-z'), 'Sunlight zone');
      assert.equal(await p.locator('canvas.snow').count(), 1);
      assert.equal(await p.locator('.scope .ping.go').count(), 1);     // the board's first word sends a ping
      await p.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await p.waitForFunction(() => document.querySelector('.gauge .g-m').textContent === '10,935 m');
      assert.equal(await p.textContent('.gauge .g-z'), 'The trenches');
      // at the bottom it rests above the footer's links instead of covering them
      const [g, f] = await p.evaluate(() => [document.querySelector('.gauge').getBoundingClientRect().bottom, document.querySelector('.foot-bar').getBoundingClientRect().top]);
      assert.ok(g <= f, `gauge ${g} overlaps the footer at ${f}`);
      // the page is no wider than the window; the water is one canvas behind it (or, without WebGL, the plain gradient)
      assert.equal(await p.evaluate(() => Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - innerWidth), 0);
      const gl = await p.evaluate(() => document.documentElement.classList.contains('gl'));
      assert.equal(await p.locator('canvas.water').count(), gl ? 1 : 0);
      if (!gl) assert.equal(await p.evaluate(() => document.documentElement.classList.contains('no-gl')), true);
      for (const page of ['launch.html', 'explore.html']) {
        await p.goto(base + '/' + page);
        assert.equal(await p.isVisible('.gauge'), false, page);
        assert.equal(await p.locator('canvas.water').count(), gl ? 1 : 0, page);
      }
    });

    await t.test('pages switch in place: no reload, the water and the menu stay, back works', async () => {
      const p = await open(1280, 900);
      await p.goto(base + '/index.html');
      await p.evaluate(() => { window.__stay = 1; const w = document.querySelector('canvas.water'); if (w) w.dataset.mark = 'kept'; });
      await p.click('header nav a[href="explore.html"]');
      await p.waitForFunction(() => document.querySelectorAll('#coins .card').length === 5);
      assert.equal(new URL(p.url()).pathname, '/explore.html');
      assert.equal(await p.evaluate(() => window.__stay), 1);                       // the same page: nothing reloaded
      assert.equal(await p.title(), 'reset · Explore');
      assert.equal(await p.getAttribute('header nav a[href="explore.html"]', 'aria-current'), 'page');
      assert.equal(await p.locator('header nav a[aria-current]').count(), 1);
      assert.equal(await p.evaluate(() => document.querySelectorAll('canvas.water[data-mark="kept"], canvas.snow').length), await p.evaluate(() => document.documentElement.classList.contains('gl') ? 2 : 1));
      assert.equal(await p.isVisible('.gauge'), false);                              // the depth gauge is Home's and How it works'
      assert.equal(await p.isHidden('#note'), true);
      // a coin, then back
      await p.click('#coins .card >> nth=0');
      await p.waitForFunction(() => document.querySelector('#name') && document.querySelector('#name').textContent !== 'Loading…');
      assert.match(new URL(p.url()).pathname, /\/coin\.html$/);
      assert.equal(await p.evaluate(() => window.__stay), 1);
      assert.equal(await p.locator('#chart .pc-tabs button').count(), 5);
      assert.equal(await p.textContent('#pairChip'), 'Paired with SOL');   // next to Copy CA
      assert.equal(await p.isVisible('#pairChip'), true);
      await p.goBack();
      await p.waitForFunction(() => location.pathname.endsWith('/explore.html') && document.querySelectorAll('#coins .card').length === 5);
      // the menu filters by pairing (the cards themselves don't say it: the coin's page does)
      assert.equal(await p.locator('#coins .card .pair-tag').count(), 0);
      await p.click('#pairSel');
      assert.deepEqual(await p.locator('#pairMenu button span').allTextContents(), ['All pairings', 'SOL']);
      await p.click('#pairMenu button:has(span:text-is("SOL"))');
      assert.equal(await p.textContent('#pairSelT'), 'SOL pairs');
      assert.equal(await p.locator('#coins .card').count(), 5);
      await p.click('#pairSel'); await p.click('#pairMenu button:has(span:text-is("All pairings"))');
      // ATH in place of 24h volume, and an ATH tab
      assert.match(await p.textContent('#coins .card .meta'), /ATH \$/);
      assert.deepEqual(await p.locator('.tabs [role=tab]').allTextContents(), ['Trending', 'ATH', 'New', 'Final stretch', 'Graduated']);
      await p.goForward();
      await p.waitForFunction(() => location.pathname.endsWith('/coin.html') && document.querySelector('#chart .pc-line'));
      // How it works and Home draw their fee graphs again; Home's board flips again; the gauge comes back
      await p.click('header nav a[href="how.html"]');
      await p.waitForFunction(() => document.querySelectorAll('#fees .split .seg').length === 4);
      assert.equal(await p.isVisible('.gauge'), true);
      await p.click('header .brand');
      await p.waitForFunction(() => location.pathname === '/' && document.body.dataset.page === 'home' && document.querySelectorAll('.split-card .split .seg').length === 4);
      await p.waitForFunction(() => document.querySelector('#heroFlap').getAttribute('aria-label') === 'THE', null, { timeout: 4000 });
      assert.equal(await p.evaluate(() => window.__stay), 1);
      assert.equal(await p.locator('main').count(), 1);
      // anything that isn't one of these pages (the admin panel, a file) loads the ordinary way
      await p.evaluate(() => { const a = document.createElement('a'); a.href = 'assets/icon.svg'; a.id = 'other'; a.textContent = 'other'; document.querySelector('main').append(a); });
      await p.click('#other');
      await p.waitForURL(/icon\.svg$/);
      assert.equal(await p.evaluate(() => window.__stay), undefined);
    });

    await t.test('how it works: everything in one page', async () => {
      const p = await open(1280, 900);
      await p.goto(base + '/how.html');
      assert.equal(await p.textContent('h1'), 'How it works');
      assert.equal(await p.getAttribute('nav a[href="how.html"]', 'aria-current'), 'page');
      for (const id of ['fees', 'fair', 'changes', 'reset-coin']) assert.equal(await p.locator(`#${id}`).count(), 1, id);
      assert.equal(await p.locator('#faq').count(), 0);
      // filling the curve, next to pump.fun's (example numbers in the preview)
      await p.waitForSelector('#fill:not([hidden])');
      assert.deepEqual(await p.locator('#fillRows td:first-child').allTextContents(), ['pump.fun', 'reset']);
      assert.match(await p.textContent('#fillRows tr >> nth=0'), /\$2\.2K.*28 SOL.*\$32\.9K.*411 SOL.*85 SOL/);
      assert.match(await p.textContent('#fillRows tr >> nth=1'), /\$5K.*63 SOL.*\$32\.9K.*411 SOL.*116 SOL/);
      assert.match(await p.textContent('#fillLede'), /about 116 SOL on reset against 85 SOL on pump\.fun/);
      assert.equal(await p.textContent('#fees .big'), 'Holders and the dev both win.');
      assert.deepEqual(await p.locator('#fees tbody .sh').allTextContents(), ['40%', '30%', '10%', '20%']);
      assert.match(await p.textContent('#fair'), /\$5K/);
      assert.doesNotMatch(await p.textContent('main'), /SOL market cap|540 SOL/);
      assert.equal(await p.locator('#changes .spec-row').count(), 4);
      assert.match(await p.textContent('#changes'), /3\.5 SOL deposit/);
      assert.doesNotMatch(await p.textContent('#changes'), /\$250|vouch/i);
      // every page links here
      for (const page of ['index.html', 'launch.html', 'explore.html']) {
        await p.goto(base + '/' + page);
        assert.equal(await p.locator('header nav a[href="how.html"]').count(), 1, page);
      }
    });

    await t.test('stats: where the fees go, in the preview as example numbers', async () => {
      const p = await open(1280, 900);
      await p.goto(base + '/stats.html');
      await p.waitForSelector('#cards .st-card:not(.ph)');
      assert.deepEqual(await p.locator('#cards .st-t').allTextContents(), ['Lifetime revenue', 'Paid to holders', 'Earned by devs', 'Buyback & burn']);
      assert.equal(await p.locator('#cards .st-v >> nth=0').textContent(), '96.30 SOL');
      assert.match(await p.textContent('#cards .st-s >> nth=0'), /≈ \$7.70K · every fee \$RESET has made/);
      assert.equal(await p.locator('#cards .st-f').count(), 0);
      assert.deepEqual(await p.locator('#counts span').allTextContents(), ['Coins launched', 'Graduated', 'Bonding now', '24h volume']);
      assert.match(await p.textContent('#burn'), /Bought back & burned\s*4\.13%.*41\.25M \$RESET burned \(example\)/s);
      assert.equal(await p.locator('#dPlot .st-bar').count(), 7);
      await p.click('#dTabs [data-n="0"]');
      assert.equal(await p.locator('#dPlot .st-bar').count(), 44);
      await p.locator('#dPlot').scrollIntoViewIfNeeded();
      await p.waitForTimeout(100);
      const bar = await p.locator('#dPlot .st-bar >> nth=10').boundingBox();
      await p.mouse.move(bar.x + bar.width / 2, bar.y + bar.height - 2);
      await p.mouse.move(bar.x + bar.width / 2 + 1, bar.y + bar.height - 3);
      assert.match(await p.textContent('#dPlot .pc-tip'), / · [\d.]+ SOL · ≈ \$/);
      assert.equal(await p.getAttribute('header nav a[href="stats.html"]', 'aria-current'), 'page');
    });

    await t.test('launch: pair with a stock; the dev buy and ticket switch to it, and a token that can’t pair says why', async () => {
      const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      const crashes = [];
      p.on('pageerror', e => crashes.push(String(e)));
      const json = body => r => r.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
      const SOLM = 'So11111111111111111111111111111111111111112', TSLA = 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB', BAD = 'Bad1111111111111111111111111111111111111111';
      const tsla = { mint: TSLA, symbol: 'TSLAx', name: 'Tesla xStock', image: 'https://broken.example/tsla.png', decimals: 8, usd: 361.58, verified: true, stock: true, kind: 'stock', mcap: 82.9e6, liquidity: 1.36e6, pump: true };
      const sol = { mint: SOLM, symbol: 'SOL', name: 'Wrapped SOL', image: 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%224%22 height=%224%22/%3E', usd: 150, decimals: 9, verified: true, kind: 'crypto', mcap: 35e9, liquidity: 7e8 };
      const meme = { mint: 'Meme111111111111111111111111111111111111pump', symbol: 'MEME', name: 'Some meme', usd: 0.01, decimals: 6, kind: 'meme', mcap: 5e6, liquidity: 2e5 };
      await p.route('**/js/config.js', r => r.fulfill({ contentType: 'text/javascript', body: "export default { api: '', preview: false };" }));
      await p.route('https://**', r => r.abort());
      await p.route('**/api/**', r => r.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"none here"}' }));
      await p.route('**/api/config', json({ ready: { ok: true, launch: true }, rules: {}, curve: { startUsd: 5000 }, maxDevBuySol: 2.5, solUsd: 150 }));
      await p.route('**/api/token?q=*', r => {
        const q = new URL(r.request().url()).searchParams.get('q');
        return json({ tokens: q === 'bad' ? [{ mint: BAD, symbol: 'BAD', name: 'Fee token', decimals: 6, usd: 1, kind: 'crypto' }] : [] })(r);
      });
      await p.route('**/api/token?list=pairs', json({ tokens: [sol, tsla, meme], pump: { listed: 93, here: 1 } }));
      await p.route('**/api/token?pair=' + TSLA, json({ ok: true, quote: { ...tsla, program: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' }, usd: 361.58, start: 13.8, end: 1160, fill: 287.5, maxDev: 0.0123 }));
      await p.route('**/api/token?pair=' + BAD, json({ ok: false, mint: BAD, reason: 'That token can’t be a pairing asset: it charges a fee on every transfer, which this kind of pool can’t take.' }));
      await p.goto(base + '/launch.html');
      await p.waitForFunction(() => document.querySelector('#pairUsd').textContent === '$150.00');
      await p.waitForFunction(() => /url\("data:image/.test(document.querySelector('#pairImg').style.backgroundImage));   // SOL's real logo
      await p.click('#pairBtn');
      await p.waitForSelector('.pair-list .pn small');
      assert.deepEqual(await p.locator('.pair-list .pn small').allTextContents(), ['SOL', 'TSLAx', 'MEME']);   // All, by market cap
      assert.deepEqual(await p.locator('.pair-list .pm b').allTextContents(), ['$35.00B', '$82.90M', '$5.00M']);
      assert.equal(await p.textContent('.pair-list li:nth-child(2) .pm small'), 'Liquidity · $1.36M');
      assert.equal(await p.locator('.pair-list li:nth-child(2) .vf').count(), 1);            // verified
      assert.equal(await p.locator('#pairSrc').count(), 0);                     // no line under the list
      assert.deepEqual(await p.locator('.pair-tabs button').allTextContents(), ['All · 3', 'Stocks · 1', 'Crypto · 1', 'Memes · 1']);
      await p.click('.pair-tabs [data-tab="meme"]');
      assert.deepEqual(await p.locator('.pair-list .pn small').allTextContents(), ['MEME']);
      await p.click('.pair-tabs [data-tab="stock"]');
      assert.deepEqual(await p.locator('.pair-list .pn small').allTextContents(), ['TSLAx']);
      await p.click('.pair-list button:has(small:text-is("TSLAx"))');
      await p.waitForFunction(() => document.querySelector('#pairSym').textContent === 'TSLAx');
      assert.equal(await p.textContent('#devUnit'), 'SOL');                  // the dev buy stays in SOL
      assert.equal(await p.textContent('#kvPair'), 'TSLAx');
      assert.equal(await p.textContent('#pairUsd'), '$361.58');
      await p.waitForTimeout(300);                                            // its logo doesn't load: the letter stays
      assert.equal(await p.textContent('#pairImg'), 'T');
      assert.equal(await p.evaluate(() => document.querySelector('#pairImg').classList.contains('has')), false);
      assert.match(await p.textContent('#pairHint'), /about 693 SOL fills the curve/);
      await p.fill('#devBuy', '0.05');
      // 4% is 0.0123 TSLAx at $361.58 = $4.45 = 0.0296 SOL at $150, less 2% for the swap: 0.029 SOL
      assert.match(await p.textContent('#devHint'), /most you can buy is 0\.029 SOL/);
      await p.fill('#devBuy', '0.02');
      assert.equal(await p.textContent('#payDev'), '0.02 SOL → ≈ 0.008297 TSLAx');
      assert.match(await p.textContent('#devHint'), /swapped to TSLAx on Jupiter first/);
      // a token that can't pair: the reason shows, and the pick stays as it was
      await p.click('#pairBtn');
      await p.fill('#pairQ', 'bad');
      await p.click('.pair-list button:has(small:text-is("BAD"))');
      await p.waitForFunction(() => document.querySelector('#pairHint').classList.contains('bad'));
      assert.match(await p.textContent('#pairHint'), /^That token can’t be a pairing asset: .*fee on every transfer/);
      assert.equal(await p.textContent('#pairSym'), 'TSLAx');
      // back to SOL
      await p.click('#pairBtn');
      await p.fill('#pairQ', '');
      await p.click('.pair-tabs [data-tab="crypto"]');
      await p.click('.pair-list button:has(small:text-is("SOL"))');
      assert.equal(await p.textContent('#devUnit'), 'SOL');
      assert.match(await p.textContent('#devHint'), /at most 2\.5 SOL/);
      assert.deepEqual(crashes, []);
      await p.close();
    });

    await t.test('wallet: a menu of wallets, Copy address and Sign out; after signing out it asks again', async () => {
      const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      const crashes = [];
      p.on('pageerror', e => crashes.push(String(e)));
      await p.route('**/js/config.js', r => r.fulfill({ contentType: 'text/javascript', body: "export default { api: '', preview: false };" }));
      await p.route('https://esm.sh/**', r => r.fulfill({ contentType: 'text/javascript', body: 'export default {};' }));
      await p.route('https://esm.sh/@solana/web3.js**', r => r.fulfill({ contentType: 'text/javascript', body: 'export class PublicKey { constructor(s) { this.s = String(s); } toBase58() { return this.s; } toString() { return this.s; } } export class Connection { getBalance() { return Promise.resolve(2.5e9); } }' }));   // the last route wins
      await p.route('**/api/**', r => r.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"none here"}' }));
      await p.addInitScript(() => {
        const W = 'FakeWa11et1111111111111111111111111111111111';
        const log = window.__w = { connect: 0, signIn: 0, disconnect: 0, trusted: true };
        const pk = { toBase58: () => W, toString: () => W };
        window.phantom = { solana: {
          isPhantom: true, publicKey: null, on() {},
          async connect(o) { log.connect++; if (o && o.onlyIfTrusted && !log.trusted) throw new Error('not trusted'); this.publicKey = pk; return { publicKey: pk }; },
          async signIn() { log.signIn++; this.publicKey = pk; return { address: W }; },
          async disconnect() { log.disconnect++; this.publicKey = null; },
        } };
      });
      await p.goto(base + '/how.html');
      await p.click('#wallet');                                                      // nothing picked yet: the menu of wallets
      assert.deepEqual(await p.locator('.wmenu .wm-i b').allTextContents(), ['Phantom']);
      await p.click('.wmenu .wm-i');
      await p.waitForFunction(() => /Fake…1111 · 2\.50 SOL/.test(document.querySelector('#wallet').textContent));
      await p.reload();                                                               // a reload keeps it
      await p.waitForFunction(() => /Fake…1111/.test(document.querySelector('#wallet').textContent));
      await p.click('#wallet');                                                       // connected: Copy address and Sign out
      assert.deepEqual(await p.locator('.wmenu .wm-i b').allTextContents(), ['Copy address', 'Sign out']);
      await p.click('.wmenu .wm-i >> text=Sign out');
      assert.equal(await p.textContent('#wallet'), 'Connect wallet');
      assert.equal(await p.evaluate(() => window.__w.disconnect), 1);
      await p.reload();                                                               // signed out stays signed out
      await p.waitForTimeout(300);
      assert.equal(await p.textContent('#wallet'), 'Connect wallet');
      await p.click('#wallet');
      await p.click('.wmenu .wm-i');                                                  // picking it again asks the wallet to confirm
      await p.waitForFunction(() => /Fake…1111/.test(document.querySelector('#wallet').textContent));
      assert.equal(await p.evaluate(() => window.__w.signIn), 1);
      assert.deepEqual(crashes, []);
      await p.close();
    });

    await t.test('buybacks: the burn bar and every buyback with its transactions (examples in the preview)', async () => {
      const p = await open(1280, 900);
      await p.goto(base + '/stats.html');
      await p.waitForSelector('#burn:not([hidden]) .bn-link');
      assert.equal(await p.getAttribute('#burn .bn-link', 'href'), 'buybacks.html');
      await p.click('#burn .bn-link');
      await p.waitForSelector('#bbList tr');
      assert.equal(await p.locator('#bbList tr').count(), 4);
      assert.deepEqual(await p.locator('.bb th').allTextContents(), ['When', 'Spent', '$RESET burned', 'Transaction']);
      assert.match(await p.textContent('#bbList tr >> nth=0'), /1d ago.*6\.872 SOL.*394,280/);
      assert.match(await p.textContent('#burn'), /1\.24M \$RESET burned \(example\)/);
    });

    await t.test('explore: tabs and search', async () => {
      const p = await open(1280, 900);
      await p.goto(base + '/explore.html');
      assert.equal(await p.locator('#coins .card').count(), 5);
      assert.equal(await p.locator('#coins .cp').count(), 0);                          // Copy CA lives on each coin's page
      await p.click('[data-tab="final"]');
      assert.deepEqual(await p.locator('#coins .card .c-top b').allTextContents(), ['Night Train']);
      await p.click('[data-tab="grad"]');
      assert.deepEqual(await p.locator('#coins .card .c-top b').allTextContents(), ['Late Again']);
      await p.click('[data-tab="new"]');
      await p.fill('#q', '$gap');
      assert.deepEqual(await p.locator('#coins .card .c-top b').allTextContents(), ['Mind the Gap']);
      await p.fill('#q', 'nothing like this');
      assert.equal(await p.isVisible('#empty'), true);
      // a short page still ends at its footer: the footer sits at the bottom of the window, with nothing below it
      for (const [w, h] of [[1280, 900], [1440, 1300], [390, 844]]) {
        await p.setViewportSize({ width: w, height: h });
        const m = await p.evaluate(() => ({ doc: document.documentElement.scrollHeight, foot: document.querySelector('.foot').getBoundingClientRect().bottom + scrollY }));
        assert.equal(m.doc, Math.max(h, Math.round(m.foot)), `${w}×${h}`);
      }
    });

    await t.test('coin pages: proposals, the dev’s call, fees', async () => {
      const p = await open(1280, 900);
      await p.goto(base + '/coin.html#example-1');
      assert.equal(await p.textContent('#name'), 'Night Train');
      // the ticker is plain text (no tiles), and there are no Trade or Copy CA buttons
      assert.equal(await p.textContent('#sym'), '$NIGHT');
      assert.equal(await p.textContent('#copyCa'), 'Copy CA');                      // a small Copy CA beside the ticker
      assert.equal(await p.locator('.coin-head .flap, #trade, #copy').count(), 0);
      assert.equal(await p.textContent('#raisedL'), 'Fees paid');
      assert.match(await p.textContent('#raised'), /SOL$/);
      // our own price chart, not DexScreener: example data in the preview, a point every 1m 5m 1h 24h 7d, the price under the pointer
      const ch = p.locator('#chart');
      await ch.locator('.pc-line').waitFor();
      assert.equal(await ch.locator('.pc-ex').textContent(), 'Example data');
      assert.deepEqual(await ch.locator('.pc-tabs button').allTextContents(), ['1m', '5m', '1h', '24h', '7d']);
      assert.equal(await ch.locator('.pc-tabs [aria-pressed="true"]').textContent(), '5m');
      assert.ok(await p.evaluate(() => {                                 // no price or time shows twice on an axis
        const t = c => [...document.querySelectorAll('#chart ' + c)].map(x => x.textContent);
        return new Set(t('.pc-yl')).size === t('.pc-yl').length && new Set(t('.pc-xl')).size === t('.pc-xl').length;
      }));
      assert.equal(await ch.locator('.pc-yl').count(), 4);
      assert.ok(await p.evaluate(() => {                                 // the prices on the right aren't cut off
        const svg = document.querySelector('#chart svg'), W = svg.viewBox.baseVal.width;
        return [...svg.querySelectorAll('.pc-yl')].every(t => { const b = t.getBBox(); return b.width > 0 && b.x + b.width <= W; });
      }));
      const box = await ch.locator('.pc-plot').boundingBox();
      await p.mouse.move(box.x + box.width * .4, box.y + box.height / 2);
      assert.equal(await ch.locator('.pc-tip').isVisible(), true);
      assert.match(await ch.locator('.pc-tip').textContent(), /^\$[\d.]+K MC · \d/);         // the chart is the market cap
      assert.match(await ch.locator('.pc-price').textContent(), /^\$[\d.]+K$/);
      assert.ok((await ch.locator('.pc-yl').allTextContents()).every(t => /^\$[\d.]+K$/.test(t)));
      await p.mouse.move(5, 5);
      assert.equal(await ch.locator('.pc-tip').isVisible(), false);
      await ch.locator('.pc-tabs button[data-r="7d"]').click();
      await p.waitForFunction(() => /a point every 7d/.test(document.querySelector('#chart svg').getAttribute('aria-label')));
      assert.equal(await ch.locator('.pc-tabs [aria-pressed="true"]').textContent(), '7d');
      assert.equal(await p.locator('#chart iframe, #dexBtn').count(), 0);
      assert.equal(await p.locator('#links').count(), 0);
      assert.equal(await p.locator('#change .prop').count(), 2);                 // both open, each with its deposit held
      assert.match(await p.textContent('#change .prop .lbl2 >> nth=0'), /3\.5 SOL deposit held.*for the dev/);
      assert.equal(await p.locator('#change .prop >> nth=0').locator('button').count(), 2);   // approve and reject
      assert.doesNotMatch(await p.textContent('#change'), /vouch|\$250/i);
      assert.match(await p.textContent('#change .lede'), /3\.5 SOL deposit/);
      assert.match(await p.textContent('#change .hist.closed'), /Rejected · Deposit sent back/);
      assert.match(await p.textContent('#change .prop >> nth=0'), /2 look-alikes · this one is the biggest/);   // the dev sees the copies
      assert.equal(await p.locator('#change .prop .kind').count(), 0);         // no tags: the change line says it all
      assert.match(await p.textContent('#was'), /^Previously\$BUS$/);            // earlier names, under the title
      assert.match(await p.textContent('#change .prop >> nth=1'), /Ticker: \$NIGHT → \$SLEEP · same name and picture/);   // only the ticker changes
      assert.match(await p.textContent('#change .prop >> nth=0'), /Name: Night Train → Last Train · Ticker: \$NIGHT → \$LAST · Picture: new/);
      assert.match(await p.textContent('#change .who'), /3\.5 SOL deposit, always sent back/);
      assert.deepEqual([await p.textContent('#modeL'), await p.textContent('#modeV')], ['Proposal deposit', '3.5 SOL']);
      assert.match(await p.textContent('#hist'), /Proposed, approved by the dev/);
      assert.equal(await p.isVisible('#claim'), true);
      assert.match(await p.textContent('#pay'), /Paid to holders.*Example coin/s);
      await p.goto(base + '/coin.html#example-3'); await p.reload();
      assert.equal(await p.textContent('#name'), 'Late Again');
      assert.match(await p.textContent('#statusL'), /Graduated/);
      assert.equal(await p.locator('#hist li').count(), 3);
      assert.match(await p.textContent('#change h2'), /Proposals/);            // every coin takes proposals
      assert.equal(await p.locator('#change .ptabs').count(), 0);                // one section
      assert.match(await p.textContent('#change .pform'), /CA optional/);
      assert.match(await p.textContent('#change .pf-line'), /nothing changes yet/);
      await p.fill('#change input[maxlength="10"]', 'zz9');                      // the live line follows what's typed
      assert.match(await p.textContent('#change .pf-line'), /→.*\$ZZ9/);
      assert.match(await p.textContent('#hist'), /Late is the bigger runner/);
    });

    await t.test('coin page: what its holders have been paid', async () => {
      const M = 'So11111111111111111111111111111111111111112';
      const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });   // the Solana libraries can't load here, so no console check
      const crashes = [];
      p.on('pageerror', e => crashes.push(String(e)));
      await p.route('**/js/config.js', r => r.fulfill({ contentType: 'text/javascript', body: "export default { api: '', preview: false };" }));
      let payouts = { on: true, paid: '12300000', next: Date.now() + 25 * 60_000,
        recent: [{ at: Date.now() - 5 * 60_000, wallets: 12, sent: '2100000', sig: '5'.repeat(88) }, { at: Date.now() - 65 * 60_000, wallets: 1, sent: '400000', sig: null }] };
      await p.route('**/api/coins?m=*', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ coin: { mint: M, symbol: 'TEST', name: 'Test coin', mode: 'stake', history: [] }, history: [], payouts }) }));
      await p.route('https://**', r => r.abort());
      await p.goto(base + '/coin.html?m=' + M);
      await p.waitForSelector('#pay:not([hidden])');
      assert.equal(await p.textContent('#pay .claim b'), '0.0123 SOL');
      assert.match(await p.textContent('#pay .hint'), /holding \$20 or more of the coin when the payout runs.*Next payout in about 2[45] min/);
      assert.deepEqual(await p.locator('#pay .rec span').allTextContents(), ['12 wallets · 5m ago', '1 wallet · 1h ago']);
      assert.equal(await p.getAttribute('#pay .rec a', 'href'), 'https://solscan.io/tx/' + '5'.repeat(88));
      assert.equal(await p.textContent('#pay .rec b'), '0.0004 SOL');
      payouts = { on: false, paid: '12300000', next: null, recent: [] };
      await p.reload(); await p.waitForSelector('#pay:not([hidden])');
      assert.match(await p.textContent('#pay .hint'), /paused/);
      payouts = null;
      await p.reload(); await p.waitForSelector('#name:not(:empty)');
      await p.waitForFunction(() => document.querySelector('#name').textContent === 'Test coin');
      assert.equal(await p.isHidden('#pay'), true);
      assert.deepEqual(crashes, []);
      await p.close();
    });

    await t.test('coin page: a coin reset didn’t launch (a pump.fun coin set as $RESET)', async () => {
      const M = '3fWp9A3QXU5kkCSGPNazezMJ7ze99W15NKTbiST8pump';
      const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      const crashes = [];
      p.on('pageerror', e => crashes.push(String(e)));
      await p.route('**/js/config.js', r => r.fulfill({ contentType: 'text/javascript', body: "export default { api: '', preview: false };" }));
      const json = body => r => r.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
      await p.route('**/api/coins?m=*', r => r.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'That coin wasn’t launched on reset.' }) }));
      await p.route('**/api/config', json({ houseMint: M, houseCoin: { symbol: 'ballhog', image: null }, ready: { ok: true }, rules: {}, curve: {} }));
      await p.route('**/api/stats', json({ buyback: { house: { mint: M, symbol: 'ballhog', burned: 175_290_000, left: 824_710_000, burnedPct: 17.529 } } }));
      await p.route('**/api/token?m=*', json({ mint: M, name: 'BALLHOG', symbol: 'ballhog', image: null, description: '', links: { x: 'https://x.com/Ballhogpf', web: null, tg: null } }));
      const now = Date.now();
      await p.route('**/api/chart?*', json({ points: [[now / 1000 - 600, 0.0002], [now / 1000 - 300, 0.00021], [now / 1000, 0.000226]] }));
      const pair = (dexId, pairAddress, extra) => ({ chainId: 'solana', dexId, pairAddress, baseToken: { address: M, name: 'BALLHOG', symbol: 'ballhog' }, quoteToken: { symbol: 'SOL' }, ...extra });
      await p.route('https://api.dexscreener.com/**', json({ pairs: [
        pair('pumpfun', 'AKNRYUrRmxxQtgF1XM9WpJUs7GWbR3Qt7WUNVm1Pa77S', { priceUsd: '0.00002425', marketCap: 24258, volume: { h24: 14560.5 }, priceChange: { h24: 1236 }, pairCreatedAt: now - 20 * 60_000 }),
        pair('pumpswap', '9DZawbWrDrYrNRgp3J4wSp3tZ5ihzqQsw5qJQMJxJFqf', { priceUsd: '0.0002263', marketCap: 226388, liquidity: { usd: 32090.79 }, volume: { h24: 277366.8 }, priceChange: { h24: 805 }, pairCreatedAt: now - 19 * 60_000,
          info: { websites: [{ url: 'https://ballhog.club/' }], socials: [{ type: 'twitter', url: 'https://x.com/Ballhogpf' }] } }),
        { chainId: 'solana', dexId: 'pumpfun', pairAddress: 'x', baseToken: { address: 'Other111', name: 'Archive', symbol: 'ARCHIVE' }, quoteToken: { symbol: 'ballhog' } },
      ] }));
      await p.route('https://**', r => r.abort());
      await p.goto(base + '/coin.html?m=' + M);
      await p.waitForFunction(() => document.querySelector('#name').textContent === 'BALLHOG');
      await p.waitForFunction(() => document.querySelector('#mcap').textContent !== '—');
      assert.equal(await p.textContent('#sym'), '$ballhog');
      assert.equal(await p.textContent('#crumbT'), '$ballhog');
      assert.equal(await p.textContent('#statusL'), 'On PumpSwap');                    // the deepest pool
      assert.match(await p.textContent('#meta'), /^reset’s own coin · Launched 20m ago$/);
      assert.equal(await p.textContent('#mcap'), '$226K');
      assert.equal(await p.textContent('#price'), '$0.000226');
      // reset can't read its fees or take proposals on it: its market instead
      assert.deepEqual([await p.textContent('#raisedL'), await p.textContent('#feeL'), await p.textContent('#modeL')], ['24h volume', 'Liquidity', '24h change']);
      assert.equal(await p.textContent('#raised'), '$292K');                           // every pool's volume
      assert.equal(await p.textContent('#fee'), '$32.1K');
      assert.equal(await p.textContent('#modeV'), '+805%');
      assert.equal(await p.isVisible('#curve'), true);                                 // it left pump.fun's curve: shown full
      assert.match(await p.textContent('#curve'), /100%.*Curve full.*Moved to a PumpSwap pool/s);
      assert.equal(await p.isHidden('#histP'), true);
      assert.equal(await p.isHidden('#claim'), true);
      assert.equal(await p.textContent('#chH'), '$RESET');
      assert.equal(await p.locator('#links').count(), 0);                              // no Markets and links
      await p.waitForSelector('#burn:not([hidden])');                                 // $RESET's page: bought back & burned
      assert.match(await p.textContent('#burn'), /Bought back & burned\s*17\.53%.*175\.29M \$RESET burned/s);
      assert.match(await p.textContent('#addr'), /Mint.*3fWp…pump.*Pool.*9DZa…JFqf/s);
      await p.waitForSelector('#chart .pc-line');
      assert.deepEqual(crashes, []);
      await p.close();
    });

    await t.test('phones: nothing scrolls sideways', async () => {
      const p = await open(375, 800);
      for (const page of ['index.html', 'launch.html', 'explore.html', 'how.html', 'stats.html', 'buybacks.html', 'coin.html#example-1']) {
        await p.goto(base + '/' + page); await p.waitForTimeout(150);
        const over = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.equal(over, 0, `${page} is ${over}px too wide`);
      }
    });

    await t.test('admin: log in, then setup, who can launch and coins', async () => {
      const A = 'So11111111111111111111111111111111111111112';
      for (const [w, h] of [[1280, 900], [375, 800]]) {
        const p = await browser.newPage({ viewport: { width: w, height: h } });   // the 401s below are expected, so no console check
        const crashes = [];
        p.on('pageerror', e => crashes.push(String(e)));
        let authed = false, saved = null, pay = 'test', dep = 3.5, dev = '', reset = 0, resets = 0, hm = '', houseWaiting = '2500000';
        const view = () => ({
          checks: [{ id: 'code', title: 'Server code', state: 'ok', text: 'The Solana and Meteora code loads.' }, { id: 'launch', title: 'Launching', state: saved ? 'ok' : 'bad', text: saved ? 'Only one wallet can launch.' : 'Closed. Choose who can launch below.' }],
          settings: { open: false, allowed: saved || [], houseMint: hm, depositSol: dep, houseDev: dev, resetAt: reset, from: { open: saved ? 'panel' : 'vercel', allowed: saved ? 'panel' : 'vercel', houseMint: 'vercel' } },
          coins: reset ? [] : [{ mint: A, symbol: 'TEST', name: 'Test coin', createdAt: Date.now(), dev: A, hidden: false }], server: { node: 'v22.0.0' },
          wallets: [
            { id: 'launch', title: 'Launch wallet', env: 'RESET_KEY', where: 'Vercel and Railway', address: A, sol: 0.0421, text: 'Co-signs every launch.' },
            { id: 'fees', title: 'Your 10%', env: 'RESET_TREASURY', where: 'Vercel and Railway (address only)', address: A, sol: 1.5, text: 'Where your share goes.' },
            { id: 'holders', title: 'Holder payouts', env: 'PAYOUT_KEY', where: 'Railway', address: null, sol: null, text: 'Shows once the bot on Railway reports.' },
            { id: 'proposals', title: 'Proposals', env: 'PROPOSALS_KEY', where: 'Vercel', address: A, sol: 0.2, text: 'Holds proposal deposits.' },
            { id: 'deployer', title: '$RESET deployer', env: '', where: 'set below (address only)', address: dev || null, sol: dev ? 0 : null, text: 'The wallet that launches $RESET.' },
          ],
          house: hm ? { pool: 'P', creator: 'DEP1111111111111111111111111111111111111111', deployer: 'DEP1111111111111111111111111111111111111111', sol: true, trading: '90000000', creatorWaiting: houseWaiting, partnerWaiting: '0' } : null,
          rpcs: [{ name: 'RPC_URL', link: 'mainnet.helius-rpc.com …wxyz', state: 'ok', text: 'Answers (120 ms).' }, { name: 'RPC_URL_2', link: 'mainnet.helius-rpc.com …abcd', state: 'bad', text: 'Out of credits or rate limited.' },
            ...[3, 4, 5, 6, 7, 8, 9].map(n => ({ name: `RPC_URL_${n}`, state: 'unset' }))],
          fees: { to: A, toWallet: true, min: 100000, total: '3887713', claimable: 1, log: [],
            coins: [{ mint: A, symbol: 'TEST', inPool: '20086515', forHolders: '16198802', yours: '3887713', claimed: '0' }] },
          payouts: { mode: pay, report: { at: Date.now() - 5 * 60_000, mode: 'test', wallet: A, walletLamports: '15000000', books: '0', error: '', lastRoundAt: 0,
            coins: [{ mint: A, symbol: 'TEST', paid: '0', waiting: '0', sending: 0, error: '', quiet: false, preview: { at: Date.now(), holders: 3, wallets: 3, sending: '16100000' }, last: null }] } },
        });
        await p.route('**/api/admin', r => {
          const q = r.request(), json = (status, body) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
          if (q.method() === 'GET') return authed ? json(200, view()) : json(401, { error: 'Log in.', ready: true });
          const body = JSON.parse(q.postData());
          if (body.action === 'login') { if (body.password !== 'right') return json(401, { error: 'That password isn’t right.' }); authed = true; }
          if (body.action === 'launches') saved = String(body.allowed).split(/\s+/).filter(Boolean);
          if (body.action === 'payouts') pay = body.mode;
          if (body.action === 'deposit') dep = body.sol;
          if (body.action === 'houseDev') dev = body.address;
          if (body.action === 'house') hm = body.houseMint;
          if (body.action === 'claimHouse') { const l = houseWaiting; houseWaiting = '0'; return json(200, { ...view(), claimedHouse: { sig: 'S', lamports: l } }); }
          if (body.action === 'resetAll') { if (body.confirm !== 'RESET') return json(400, { error: 'Type RESET to confirm.' }); resets++; reset = Date.now(); return json(200, { ...view(), reset: { removed: 7, backup: 'backups/T' } }); }
          return json(200, view());
        });
        await p.goto(base + '/admin.html');
        await p.waitForSelector('#login:not([hidden])');
        assert.equal(await p.isVisible('#dash'), false);
        await p.fill('#pw', 'wrong'); await p.click('#go');
        await p.waitForFunction(() => /isn’t right/.test(document.querySelector('#loginMsg').textContent));
        await p.fill('#pw', 'right'); await p.click('#go');
        await p.waitForSelector('#dash:not([hidden])');
        assert.equal(await p.locator('#checks li').count(), 2);
        assert.match(await p.textContent('#launchFrom'), /in Vercel say/);
        await p.check('input[name=who][value=list]');
        await p.fill('#allowed', A);
        await p.click('#launches .btn');
        await p.waitForFunction(() => document.querySelector('#launchMsg').textContent === 'Saved.');
        assert.match(await p.textContent('#launchFrom'), /no longer apply/);
        assert.equal(await p.locator('.adm-coin:not(.head-row)').count(), 1);
        assert.equal(await p.textContent('#claimBtn'), 'Claim 0.0039 SOL');
        assert.equal(await p.locator('#feeRows .adm-fee:not(.head-row) .yours').textContent(), '0.0039 SOL');
        assert.equal(await p.isChecked('input[name=pay][value=test]'), true);
        assert.match(await p.textContent('#payWhen'), /Bot reported 5 min ago/);
        assert.match(await p.textContent('#payWallet'), /holds 0\.0150 SOL/);
        assert.equal(await p.textContent('#payRows .adm-fee:not(.head-row) .yours'), '3 wallets · 0.0161 SOL');
        await p.check('input[name=pay][value=on]');
        await p.click('#payMode .btn');
        await p.waitForFunction(() => /^Saved\./.test(document.querySelector('#payMsg').textContent));
        assert.equal(pay, 'on');
        assert.equal(await p.isChecked('input[name=pay][value=on]'), true);
        assert.equal(await p.textContent('#payRows .adm-fee:not(.head-row) .yours'), 'First payout within the hour');
        assert.match(await p.textContent('#feeTo'), /Claims go to your wallet/);

        // wallets by job, RPC links (never more than their last 4 characters), the deposit and the deployer
        assert.equal(await p.locator('#wallets li').count(), 5);
        assert.match(await p.textContent('#wallets'), /PROPOSALS_KEY/);
        assert.equal(await p.textContent('#rpcCount'), '1 of 2 working');
        assert.equal(await p.locator('#rpcs li').count(), 3);              // two links and one line for the empty slots
        assert.match(await p.textContent('#rpcs'), /RPC_URL_3 … RPC_URL_9/);
        assert.equal(await p.inputValue('#depSol'), '3.5');
        await p.fill('#depSol', '0.01'); await p.click('#depForm .btn');
        await p.waitForFunction(() => /^Saved\./.test(document.querySelector('#depSet').textContent));
        assert.equal(dep, 0.01);
        await p.fill('#houseDev', A); await p.click('#devForm .btn');
        await p.waitForFunction(() => document.querySelector('#devMsg').textContent === 'Saved.');
        assert.equal(dev, A);

        // start over: the button waits for RESET to be typed, then asks for a second click
        assert.equal(await p.isDisabled('#resetBtn'), true);
        assert.match(await p.textContent('#resetTodo'), /Claim your share/);
        await p.fill('#resetWord', 'reset');
        assert.equal(await p.isDisabled('#resetBtn'), true);
        await p.fill('#resetWord', 'RESET');
        await p.click('#resetBtn');
        assert.equal(resets, 0);
        assert.equal(await p.textContent('#resetBtn'), 'Click again to reset');
        if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/admin-${w}.png`, fullPage: true });
        await p.click('#resetBtn');
        await p.waitForFunction(() => /^Done\./.test(document.querySelector('#resetMsg').textContent));
        assert.equal(resets, 1);
        assert.equal(await p.inputValue('#resetWord'), '');
        assert.equal(await p.locator('.adm-coin:not(.head-row)').count(), 0);

        // $RESET's creator fees: shown once its CA is set, claimed by the deployer
        assert.equal(await p.isHidden('#houseFees'), true);
        await p.fill('#houseMint', A); await p.click('#house .btn.dark');
        await p.waitForSelector('#houseFees:not([hidden])');
        assert.equal(await p.textContent('#houseClaim'), 'Claim 0.0025 SOL');
        await p.click('#houseClaim');
        await p.waitForFunction(() => /^Claimed 0\.0025 SOL/.test(document.querySelector('#houseClaimMsg').textContent));
        assert.equal(await p.isHidden('#houseClaim'), true);
        assert.match(await p.textContent('#houseFeeTxt'), /Nothing waiting/);
        assert.equal(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, `admin is too wide at ${w}px`);
        assert.deepEqual(crashes, []);
        await p.close();
      }
    });

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
