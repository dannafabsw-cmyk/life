# Lifeline

$LIFELINE creator fees buy Heartbeat coins. It only buys. It never sells. What it buys is burned
(default) or held.

## What it does each cycle

1. Claims the pump.fun creator fees of the Lifeline wallet.
2. Reads every coin from Heartbeat's own list (`https://hrtbt.fun/api/coins`), so new Heartbeat
   launches are picked up without you touching anything.
3. Keeps the coins that have their Heartbeat fee lock in place, trade against SOL, and are worth at
   least `MIN_MCAP_USD`. `$BEAT` and `$LIFELINE` are skipped.
4. Splits the wallet's SOL above `RESERVE_SOL` equally across them, biggest market cap first,
   at most `MAX_BUY_SOL` per coin.
5. Buys each coin, then burns the tokens (or keeps them with `AFTER_BUY=hold`).
6. Serves the website and its live `data.json` on `PORT`.

Coins paired with something other than SOL (for example the ones paired with $BEAT) are skipped,
because the buy goes in with SOL.

## Run it

```
npm install
cp .env.example .env      # fill in RPC_URL and the settings you want
npm test                  # checks the buy logic against real Heartbeat records
npm start                 # starts in DRY RUN: prints the buys it would make, sends nothing
```

Open http://localhost:3000 for the site. A dry run on Dec 12, 2026 data printed:

```
107 Heartbeat coins, 2 qualify. budget 1.0000 SOL, 2 buy(s) planned (dry run, nothing is sent)
  would buy 0.25 SOL of MM (AnXu9xA4ShbGrPAUoKx4ic91J7hTUxiRcB717chUpump)
  would buy 0.25 SOL of SNOWBALL (5HnWfbLFUoNcY7SZsWyrqTMRgZf9ATNUP1GyonuZpump)
```

When the dry run prints the buys you expect, set `PRIVATE_KEY`, `LIFELINE_MINT` and `DRY_RUN=false`.

## Before going live

- **Use a dedicated wallet.** Make it the wallet that receives $LIFELINE creator fees and keep
  nothing else in it. The bot spends everything above `RESERVE_SOL`, and in burn mode it burns the
  wallet's whole balance of any coin it just bought.
- **Start small.** The first live cycle is the first time the claim, buy and burn calls run against
  mainnet. Run one cycle with a small balance and `MAX_BUY_SOL=0.02`, and check the transactions on
  Solscan before raising the limits.
- **The floor decides how many coins get help.** At $10K only 2 Heartbeat coins qualified on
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
- `plan.mjs` which coins get bought and how much (pure logic, covered by `test.mjs`)
- `site/` the website, logo and marks
