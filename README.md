# Lifeline

$LIFELINE creator fees keep Heartbeat coins trading. On every beat Lifeline buys the next Heartbeat
coin in line. A few beats later it sells part of that buy back and keeps the rest, so every coin
ends up with more bought than sold. Nothing is burned. Every buy and every sell is listed on the site.

## What it does

Every `CYCLE_MINUTES` (default 10):

1. Claims the pump.fun creator fees of the Lifeline wallet.
2. Reads every coin from Heartbeat's own list (`https://hrtbt.fun/api/coins`), so new Heartbeat
   launches are picked up without you touching anything.
3. Keeps the coins that have their Heartbeat fee lock in place, trade against SOL, and are worth at
   least `MIN_MCAP_USD`. `$BEAT` and `$LIFELINE` are skipped.

Every `PULSE_SECONDS` (default 30), one beat:

1. Sells back anything that is due: `SELL_BACK_PCT` % (default 60) of a buy made `SELL_AFTER_BEATS`
   beats ago (default 3). The rest of that buy stays in the wallet.
2. Buys `PULSE_BUY_SOL` (default 0.02) of the next coin in line, going round them biggest market cap
   first. If the wallet doesn't have that much above `RESERVE_SOL`, it waits for more fees.

The site and its live `data.json` are served on `PORT`. Pages: `/`, `/how`, `/coins`, `/trades`.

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

When the dry run prints the buys you expect, set `PRIVATE_KEY`, `LIFELINE_MINT` and `DRY_RUN=false`.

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
- If the fee claim does not pick up fees from a graduated $LIFELINE, claim on pump.fun and set
  `CLAIM_FEES=false`; the bot then spends whatever lands in the wallet.

## Deploy (Railway or any Node host)

Start command `npm start`, set the `.env` values as environment variables, and mount a volume at the
path in `DATA_DIR` so totals and the buy log survive restarts. Point your domain at the service:
the site and the bot are the same process.

## Files

- `lifeline.mjs` the bot and the site server
- `plan.mjs` which coins get traded, the rotation and the sell-back size (pure logic, covered by `test.mjs`)
- `site/` the website, logo and marks
