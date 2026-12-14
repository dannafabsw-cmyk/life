# reset

reset the trenches. Built on Meteora.

A Solana launchpad on Meteora's Dynamic Bonding Curve:

- The dev buys 4% of the supply at most, inside the launch transaction.
- Every other buy in the launch block (block0) pays a 50% fee. After Meteora's cut, all of it (40% of each buy) is reset's.
- After block0 every trade pays 1%. Of that fee: 40% to holders, 30% to the dev (the wallet that launched), 10% buys back and burns $RESET, and 20% to Meteora (exactly: dev 30.4%, burn 9.6%; see "Fees" below).
- Every coin starts at 55.92 SOL market cap (twice pump.fun's 27.96). It's set in SOL, so the site shows it in dollars at SOL's live price (about $4.5K with SOL at $80). Every coin graduates at 540 SOL.
- The name, ticker and picture can change later, with the same CA:
  1. Anyone proposes a change with a reason: any of a new name, ticker and picture (the rest stays). The CA of the coin it follows (any Solana coin: pump.fun, Meteora, anywhere) can be added as its proof (optional), and the change filled in from it. Each proposal lists its look-alikes (coins with the same ticker or name, biggest first) as a hint for the dev; nothing is blocked for its ticker or age.
  2. The proposer sends the deposit (3.5 SOL unless the admin panel sets another amount) to the proposals wallet. The dev then has 24 hours to approve or reject it, and the deposit goes back to the proposer either way (also if the dev doesn't decide). The admin panel lists every deposit; keep the held amount in the proposals wallet.
  3. reset applies approved changes, and the source (or "custom change") and the reason stay on the coin's page as proof.
- reset keeps the rename rights on every coin and applies each change itself. That's what enforces the rules.

## What's here

| Path | What it is |
| --- | --- |
| `index.html` | Home: the hero, $RESET, the live table, a short how it works |
| `how.html` | How it works, in full: fees, the launch rules, changes, $RESET, good to know |
| `launch.html` | The launch form and ticket |
| `explore.html` | Every coin, with Trending / New / Final stretch / Graduated tabs |
| `coin.html` | One coin: market, renames, proposals, fee claims, history |
| `admin.html` | The admin panel. The Vercel address (`*.vercel.app`) opens straight into it. Not linked from the site and hidden from search engines |
| `js/` | Page scripts. Nothing secret lives here. |
| `api/` | Vercel functions: launch, coins, proposals, uploads, config, the admin panel, an RPC pass-through, price charts and the name and picture of coins reset didn't launch |
| `bot/` | The holder payout bot. It runs on Railway, not Vercel (see Holder payouts) |
| `tests/` | `npm test` |

## Put it online

1. **GitHub.** Make a repo and upload these files at its root.
2. **Vercel.** Import the repo.
   - Framework preset: Other.
   - Leave the build command and output folder empty.
3. **Environment variables.** Add these in Vercel (Settings → Environment Variables), then redeploy. Secrets only go here, never in the page code or in chat.

| Name | Needed | What to put |
| --- | --- | --- |
| `RESET_KEY` | yes | The private key of a **new wallet used only for reset**, exported from Phantom (base58) or as a `[1,2,…]` array. Keep about 0.1 SOL in it. It creates each pool, takes the block0 tax, applies every rename, and is the fee claimer for reset's side of every coin's fees (holders' share and the $RESET burn). |
| `GITHUB_TOKEN` | yes | A fine-grained GitHub token for **this repo only**, with Contents: Read and write. It stores pictures, coin info, the coin list and proposals on a `meta` branch. |
| `ADMIN_PASSWORD` | yes | A long password for the admin panel. Only you should know it. |
| `ALLOWED_WALLETS` | optional | Your wallet address(es), separated by commas. Only these can launch while launching isn't open to everyone. The admin panel can set this instead. |
| `OPEN` | optional | `1` lets anyone launch. The admin panel can set this instead. |
| `RPC_URL` | recommended | A Helius (or similar) mainnet RPC link. Without it, the free publicnode RPC is used. |
| `RESET_TREASURY` | recommended | Your own wallet. The block0 tax and your buyback & burn claims go here. Without it they stay in the `RESET_KEY` wallet. |
| `RPC_URL_2` … `RPC_URL_9` | optional | Spare Helius links. When one runs out of credits or is rate limited, calls move to the next by themselves. Set the same ones on Railway. The admin panel shows each one's state, by its last 4 characters only. |
| `PROPOSALS_KEY` | optional | A wallet's private key, used only to hold proposal deposits and send them back. Without it, the `RESET_KEY` wallet does. The deposit amount is set in the admin panel. |
| `RESET_DEPLOY_KEY` | optional | The private key of the wallet you launch $RESET from. Only used to claim $RESET's creator fees from the admin panel (under $RESET); they stay in that wallet. |
| `PUBLIC_API_URL` | optional | This API's public address (`https://…vercel.app`), for the short coin info links written on-chain. Vercel fills it in by itself; set it only if the links come out wrong. |
| `HOUSE_MINT` | optional | $RESET's CA once it's live. Until then the site shows "CA soon". The admin panel can set this instead. |
| `GITHUB_REPO` | optional | `owner/name`. Vercel fills this in itself when the repo is linked. |
| `SESSION_SECRET` | optional | Any random text. Changing it (or `ADMIN_PASSWORD`) logs the admin panel out everywhere. |

4. **The pages.** GitHub Pages serves them at `resetonmeteora.site` (repo Settings → Pages: deploy from the main branch, custom domain `resetonmeteora.site`). GitHub Pages only serves files, so the pages call the server on Vercel: `api` in `js/config.js` holds the Vercel address (`https://hopeonsol.vercel.app`). If the Vercel project's address ever changes, change it there. The Vercel address itself opens the admin panel; the pages are there too at `/index.html`, for checking.
5. **Admin panel.** Open the Vercel address and log in with `ADMIN_PASSWORD`. Every line under Setup should say Done. Under Who can launch, pick Only these wallets, add your wallet and save.
6. **Test launch.** With only your wallet allowed, launch a coin with a small dev buy. Then check:
   - The coin page loads.
   - A change works: propose a copy of any coin with a reason, pay the deposit, then approve it from the dev wallet and check the deposit came back. Reject another one and check its deposit came back too.
   - The Trading fees box can claim.
   - The block0 tax and the hand-over show on Solscan. The settle transaction is on the coin's page, under On-chain and History.

   Then pick Everyone under Who can launch, and save.

## The admin panel

Open the Vercel address (`https://hopeonsol.vercel.app`): it goes straight into the admin panel. Log in with `ADMIN_PASSWORD`. You stay logged in on that browser for 12 hours; Log out ends it. After 10 wrong passwords from one place within 15 minutes, it makes you wait.

- **Holder payouts.** Off, Test or On for the payout bot on Railway, its payout wallet, and what each coin has paid. See Holder payouts below.
- **Buyback & burn.** Your 9.6% of every fee (shown as 10%), plus reset's side of any block0 tax, per coin, with a Claim button. See Fees below.
- **Setup.** Each line is checked live when the panel opens: the server's Solana code, reset's wallet (its address and SOL balance), storage, the Solana RPC and launching. Done means it's fine, Check means it works but could be better, and Fix says what to do.
- **Who can launch.** Everyone, or only the wallets you list. Once you save here, `OPEN` and `ALLOWED_WALLETS` in Vercel no longer apply.
- **$RESET.** Paste its CA once it's live, and it shows on the home page with Copy CA and Chart. Once you save here, `HOUSE_MINT` in Vercel no longer applies.
- **Coins.** Every coin launched on reset. Hide takes one off Explore and the home page, and Show again puts it back. A hidden coin's own page still opens from its link.

**Start over** (bottom of the panel) clears every coin, proposal, claim record, payout report, buyback, stat and launch config, after you type RESET and click twice. A copy goes to `backups/<date>/` on the `meta` branch; settings stay. Nothing on Solana moves, so claim what's in the pools and send back held deposits first. When you switch to new wallets, reset first, then change the keys in Vercel and Railway and redeploy both.

Saved settings live in `reg/settings.json` on the `meta` branch and show on the site within about 15 seconds. The panel never shows a private key. The only money it moves itself is your buyback & burn claim, and that only ever goes to `RESET_TREASURY` (or stays in reset's wallet), which is set in Vercel, not in the panel. The Holder payouts switch only tells the bot on Railway what to do: the payout wallet's key is in Railway, never in Vercel or the panel.

## How a launch works

1. The page uploads the picture and info. The wallet signs a message for this, which costs nothing.
2. `/api/launch` builds two transactions.
   - **Transaction 1** creates the coin's config: the curve, the 50% block0 fee, the 1% trading fee and its 30/70 split. reset makes the config's key and signs it, so the config can't be swapped for another one.
   - **Transaction 2** creates the pool, with reset's wallet as its creator, plus the dev's buy (checked against the 4% cap).
3. The wallet approves both. reset co-signs transaction 2 last. Before signing, it checks that the transaction has:
   - the prepared coin, name, ticker and info link
   - one buy at most, no bigger than prepared
   - only known programs
4. **Settle.** Right after block0, reset:
   - takes the block0 tax: the creator side is claimed, and the partner side (already reset's) is noted on the coin so payouts leave it out
   - hands the pool's creator rights (the dev's 30% of all later fees) to the wallet that launched

   If the tab closes before this, opening the coin's page in the same browser finishes it.

When the curve fills (540 SOL market cap), the coin moves to a Meteora DAMM v2 pool and its liquidity is locked for good: 38% with the dev's wallet, 62% with reset, so the pool's fees split the same way.

## Fees

Meteora splits each trading fee on-chain: 20% to Meteora, then the other 80% goes 38/62 between the pool's creator (the dev's wallet, after settle) and the partner (`RESET_KEY`). Meteora only takes whole percents there, so 30% of the whole fee isn't possible: 38% of the 80% gives the dev 30.4%. As shares of the whole fee: 20% Meteora, 30.4% dev, 49.6% reset. The dev claims theirs on the coin's page.

reset's 49.6% is split two ways: 40 for holders and 9.6 for the $RESET buyback & burn. The site shows this as 40 / 30 / 10 / 20 and gives the exact numbers under the graph.

- **Buyback & burn (yours).** Claim it in the admin panel: it goes to `RESET_TREASURY`, and you buy back and burn $RESET with it by hand. The panel works out your part from each pool's own running fee totals, so a claim can never take the holders' part. Each claim is one transaction per coin (claim, close the coin account Meteora opens for it so its rent comes back, send the SOL on); coins with less than 0.0001 SOL for you wait for a later claim. Claims are logged in `reg/claims.json` on the `meta` branch.
- **Holders' 40%.** Paid out every hour by the payout bot (next section). While payouts are off, it stays in each pool, where nothing can touch it but `RESET_KEY`.

## Holder payouts

The holders' 40% goes out in wrapped SOL (wSOL), every hour, by itself. A small bot on Railway does it, because it has to run all the time and keep its records on a disk between runs, which Vercel's functions can't.

**How it works**

- Once an hour per coin, the bot reads who holds it right then (if it traded in the last 48 hours, or still has SOL waiting for holders). How long a wallet has held doesn't matter.
- A wallet gets in once it holds $20 or more of the coin at a payout. From then on it keeps getting a share with whatever it still holds, even under $20 (a price drop or a partial sell doesn't kick it out), until it sells out; to come back after that it needs $20 again. The share is by how much it holds: your balance ÷ all counted wallets' balances.
- Only what was held for 3 minutes counts: the bot reads the holders, waits 3 minutes, reads them again, and each wallet counts the smaller of its two balances. A buy sold within 3 minutes earns nothing (its share goes to everyone who held), and a buy held longer counts in full from the next payout.
- Left out: the pool and every other program account, the dev's wallet, reset's wallets (`RESET_KEY`, the payout wallet, `RESET_TREASURY`) and the burn address.
- When a coin's hour ends, the bot claims the holders' part from the pool into the payout wallet, shares it by how much each wallet held, and pays every wallet owed $3 or more (at SOL's price then) in wSOL, so it shows in their wallet as its own token. Each transaction wraps exactly what it sends and pays up to 18 wallets. The wallets in a transaction split its exact network fee.
- A wallet that has never held wSOL gets a wSOL account opened by its first payout (9 per transaction). The account's deposit, about 0.0015 SOL at today's rent, comes out of that payout, and goes back to the holder when they unwrap.
- The bot works out the holders' part from the pool's own fee totals, the same way the admin panel works out yours, so neither claim can take the other's. Each claim is written to `reg/claims.json` once, by its transaction.
- A share under $3 waits and adds up. A wallet that sells out loses what it was waiting for, and that goes back to the holders who stayed.
- Holder lists come from Helius's paged lookup (1 credit per 10,000 holders), so a coin's hourly check costs about 4 credits; the payouts add about one credit per 18 wallets paid.
- Every payout is written to the bot's disk before it's sent, and only sent again once Solana says the first one can never land, so nobody is paid twice, even through restarts. If the payout wallet ever holds less than the records say it should, payouts stop and the admin panel says so. A holder list that doesn't add up to the coin's supply is thrown away, never paid from.
- Each coin's payouts show on its page, with their transactions. The bot's report is `reg/payouts.json` on the `meta` branch.

**Not covered yet:** once a coin graduates, its new fees build up in its Meteora DAMM v2 pool (reset holds 62% of the locked liquidity there). The bot pays out what the bonding curve earned, not those.

**Set it up**

1. **A payout wallet.** Make a new wallet in Phantom, used only for this, and send it 0.02 SOL. Holders are paid from it. That SOL opens the wallet's own wSOL account once and stays as a cushion; holders' money is counted separately. Don't close its empty wSOL account (some wallets offer to, to get the deposit back): if it's closed, that hour's payouts wait and the bot opens it again for the next round.
2. **Railway.** New Project → Deploy from GitHub repo → `viplegend56-glitch/hopeonsol`. Railway installs it and runs `npm start`, which is the bot. The site stays on Vercel and GitHub Pages.
3. **A volume.** In the service, add a Volume with mount path `/data`. The bot's records (who is owed what, payouts on their way) live there and have to survive restarts and redeploys.
4. **Variables** (the service → Variables). Secrets only go here, never in chat.

| Name | What to put |
| --- | --- |
| `RESET_KEY` | The same as in Vercel. reset's wallet signs each claim and pays its network fee (about 0.00002 SOL per coin per hour), so keep it topped up. |
| `PAYOUT_KEY` | The payout wallet's private key, exported from Phantom. It has to be a different wallet from `RESET_KEY`. |
| `RPC_URL` | Your Helius link. The free RPCs refuse the holder lookups. |
| `RPC_URL_2` … `RPC_URL_9` | Optional spare Helius links, the same as in Vercel. |
| `GITHUB_TOKEN` | The same token as in Vercel. |
| `GITHUB_REPO` | `viplegend56-glitch/hopeonsol` |
| `DATA_DIR` | `/data` |
| `RESET_TREASURY` | The same as in Vercel, if you set it there, so that wallet is never paid as a holder. |

The bot also finishes the hand-over after block0 for any launch whose tab closed too early: it checks `reg/pending.json` every 30 seconds, so a dev always ends up as the creator of their coin (and the coin gets listed) within about a minute.

5. **Always on.** On Railway's Hobby plan the service keeps running. Leave Serverless (app sleeping) off.
6. **Check the logs.** Deploy Logs should say `reset holder payouts: paying from <address>`, then a line every 10 minutes. If a variable is missing or wrong, the log says which.
7. **Test, then On.** In the admin panel, under Holder payouts, pick Test and save. At the end of each coin's hour the table shows how many wallets it would pay and how much, and nothing is sent. When that looks right, pick On and save.

## Launch configs

A coin launches in one transaction: the wallet signs once, reset adds its signature as the pool's creator, and it goes out. The pool takes its fees, block0 tax and curve from a config reset made itself, one per starting market cap (in whole SOL, so a new one is needed now and then as SOL's price moves). reset's wallet pays each config's rent, about 0.01 SOL, the first time a start is needed; the list is kept in reg/configs.json on the meta branch. Keep some SOL in reset's wallet for that.

## Stats

stats.html shows where the fees go, from /api/stats: every coin's lifetime fees (read from its Meteora pool's running totals and split the way the coin's config splits them), what holders have been paid (the payout bot's report), what you've claimed for buyback & burn, how much of $RESET is burned (its supply against the billion it started with), and 24h volume. Daily fees come from one snapshot of the lifetime total per day, saved in reg/stats.json on the meta branch; Vercel's daily cron (vercel.json) takes it at 23:55 UTC, and any visit takes one too. The chart starts the day after the first snapshot.

## Good to know

- **What a proposal can copy.** Any Solana coin with a name, ticker and picture: its Metaplex info, or (for Token-2022 coins such as pump.fun's newer ones) the info kept in the mint itself.
- **Terminals may lag.** They can cache a coin's old name. The on-chain record is the proof: each change is listed on the coin's page with its transaction.
- **Storage.** Pictures and info files live on the repo's `meta` branch and are served through jsDelivr. `vercel.json` turns off deploys for that branch.
- **If something's broken.** The admin panel's Setup and the Launch page say what's missing: a key, storage, or why the server couldn't load its Solana code. Only launching, proposals and the launch settings use that code. The coin list, uploads and the RPC pass-through don't, so they keep working while it's fixed. Vercel → Logs has the full error.
- **X logo.** The X buttons show X's own logo from `assets/x.png`. Download the white logo from X's brand toolkit (about.x.com/en/who-we-are/brand-toolkit) and upload it there with that name; until then they show a plain X.
- **Moving between pages.** `js/nav.js` swaps pages in place (no reload), so the menu, the water and the wallet stay put. The admin panel and anything outside the site load the ordinary way.
- **Design preview.** `js/config.js` → `preview: true` shows example coins with wallets off. Keep it `false` on the live site.
- **Tests.** `npm test` (Node 20+). The browser tests need Playwright (`npm i -D playwright && npx playwright install chromium`) and skip without it.
