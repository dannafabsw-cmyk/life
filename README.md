# Lifeline

$LIFELINE creator fees keep Heartbeat coins trading. On every beat Lifeline buys one of the biggest
Heartbeat coins, picked at random. A few beats later it sells part of that buy back and keeps the rest, so every coin
ends up with more bought than sold. Nothing is burned. Every buy and every sell is listed on the site.

$LIFELINE is paired with $BEAT, so its creator fees arrive in $BEAT. The bot sells that $BEAT for SOL
and trades with the SOL.

## What it does

Every `CYCLE_MINUTES` (default 10):

1. Claims the creator fees of the Lifeline wallet, then sells all the $BEAT in the wallet for SOL
   (anything worth 0.01 SOL or more). Each of these swaps is listed on the site as "Fees to SOL".
2. Reads every coin from Heartbeat's own list (`https://hrtbt.fun/api/coins`), so new Heartbeat
   launches are picked up without you touching anything.
3. Keeps the coins that have their Heartbeat fee lock in place, trade against SOL, and are worth at
   least `MIN_MCAP_USD` (default 0, no floor). `$BEAT` and `$LIFELINE` are never bought.

Every `PULSE_SECONDS` (default 15), one beat:

1. Sells back anything that is due. The rest of that buy stays in the wallet.
2. Buys one of the `MAX_COINS` (default 10) biggest Heartbeat coins, picked at random.
   Each buy is a random `BUY_PCT_MIN`-`BUY_PCT_MAX` % (default 2-6%) of the SOL above `RESERVE_SOL`,
   capped at `MAX_BUY_SOL` (default 0.5) and never under 0.005 SOL. If the wallet can't cover that, it
   waits for more fees. Its sell-back is a random `SELL_BACK_MIN`-`SELL_BACK_MAX` % (default 40-80%),
   due a random `SELL_AFTER_MIN`-`SELL_AFTER_MAX` beats later (default 1-4).

The site and its live `data.json` are served on `PORT`. Pages: `/`, `/how`, `/coins`, `/trades`.

## Admin panel

Set `ADMIN_PASSWORD` and open `/admin`. To keep the panel off the public domain, also set `ADMIN_HOST` to
another domain of the same service (for example the `*.up.railway.app` one): the panel then opens at
the root of that domain, and `/admin` answers "Not found" on every other domain. From there you can switch between test mode and live, pause,
change the pulse settings, set the $LIFELINE contract address and X link, claim fees now, and read the
bot's log. Settings saved there are kept in `DATA_DIR` and win over the environment variables.
The wallet key and RPC are only ever set as environment variables; the panel just shows whether
they are set. Five wrong passwords lock sign-in for 15 minutes.

Coins paired with something other than SOL (for example the ones paired with $BEAT) are skipped,
because the trades go in with SOL.

## What it costs

Every trade pays pump.fun's fee, PumpPortal's 0.5% and a network fee, so a buy plus its sell-back
loses roughly 3-4% of what it moves. Faster beats and smaller buys spend more of the fees on costs.

## Run it

```
npm install
cp .env.example .env      # fill in RPC_URL and the settings you want
npm test                  # checks the buy logic against real Heartbeat records
npm start                 # starts in DRY RUN: prints the buys it would make, sends nothing
```

Open http://localhost:3000 for the site. A dry run prints the beats it would make, for example:

```
107 Heartbeat coins, 2 get traded: MM, SNOWBALL (dry run, nothing is sent)
  would buy 0.02 SOL of MM and sell back 60% of it 3 beats later
  would buy 0.02 SOL of SNOWBALL and sell back 60% of it 3 beats later
  would sell back 60% of the earlier MM buy
```

When the dry run prints the buys you expect, set `PRIVATE_KEY` and `RPC_URL` as variables, then press
Go live in the admin panel.

## Before going live

- **Use a dedicated wallet.** Make it the wallet that receives $LIFELINE creator fees and keep
  nothing else in it. The bot trades with everything above `RESERVE_SOL`, and sells back part of the
  coins it buys.
- **Start small.** The first live beats are the first time the claim, buy and sell calls run against
  mainnet. Start with a small balance, watch a few buys and their sell-backs on Solscan, then raise
  the limits.
- **The floor decides how many coins get traded.** At $10K only 2 Heartbeat coins qualified on
  Dec 12, 2026. At $5K it was 4.
- Trades are built by PumpPortal's local trade API (0.5% fee per trade), signed on your machine and
  sent through your own RPC. Your key never leaves the process.
- If Heartbeat's list can't be reached, the bot reuses the last list it loaded.
- The automatic fee claim goes through PumpPortal and has not been checked against a coin paired
  with $BEAT. If the log shows `fee claim skipped`, claim on pump.fun by hand and turn the automatic
  claim off in the admin panel; the bot still sells whatever $BEAT lands in the wallet.

## Deploy (Railway or any Node host)

Start command `npm start`, set the `.env` values as environment variables, and mount a volume at the
path in `DATA_DIR` so totals and the buy log survive restarts. Point your domain at the service:
the site and the bot are the same process.

## Files

- `lifeline.mjs` the bot, the site server and the admin panel's API
- `settings.mjs` the settings the admin panel can change and their limits
- `plan.mjs` which coins get traded, the random pick, the buy size and the sell-back size (pure logic, covered by `test.mjs`)
- `site/` the website (`index.html`), the admin panel (`admin.html`), logo and marks
