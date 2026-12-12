# Lifeline

$LIFELINE creator fees keep Heartbeat coins trading. On every beat Lifeline buys the biggest Heartbeat
coins, all at once. A few beats later it sells part of each buy back and keeps the rest, so every coin
ends up with more bought than sold. Then it does it again. Nothing is burned. Every buy and every sell
is listed on the site.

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

Every `PULSE_SECONDS` (default 10), one beat:

1. Sells back anything that is due, one sell per coin, all at the same time. The rest stays in the wallet.
2. Buys `COINS_PER_BEAT` (default 10) of the `MAX_COINS` (default 10) biggest Heartbeat coins, all at
   the same time. With both at 10 that is every coin on every beat; a lower `COINS_PER_BEAT` picks that
   many at random. The beat uses a random `BUY_PCT_MIN`-`BUY_PCT_MAX` % (default 30-40%) of the SOL above
   `RESERVE_SOL`, split equally. No buy is over `MAX_BUY_SOL` (default 0.5) or under 0.005 SOL: when the
   share is too small for every coin, fewer coins are bought that beat. Each buy's sell-back is a random
   `SELL_BACK_MIN`-`SELL_BACK_MAX` % (default 40-80%), due a random `SELL_AFTER_MIN`-`SELL_AFTER_MAX`
   beats later (default 1-4).

A trade that was sent but could not be confirmed is never sent a second time.

The site and its live `data.json` are served on `PORT`. Pages: `/`, `/how`, `/coins`, `/trades`.

## Admin panel

Set `ADMIN_PASSWORD` and open `/admin`. To keep the panel off the public domain, also set `ADMIN_HOST` to
another domain of the same service (for example the `*.up.railway.app` one): the panel then opens at
the root of that domain, and `/admin` answers "Not found" on every other domain. From there you turn trading on and off, set the $LIFELINE contract address and X
link, and read the bot's log. How it trades is automatic: the defaults below, which environment
variables can still tune. The coin list and market caps refresh every minute; fees are claimed every
`CYCLE_MINUTES`.
The wallet key and RPC are only ever set as environment variables; the panel just shows whether
they are set. `RPC_URL` can list several RPCs separated by commas; if one is down, rate limited or out of
credits the bot moves to the next, and tries the first again after 15 minutes. Five wrong passwords lock sign-in for 15 minutes.

Coins paired with something other than SOL (for example the ones paired with $BEAT) are skipped,
because the trades go in with SOL.

## What it costs

Every trade pays pump.fun's fee, PumpPortal's 0.5% and a network fee, so a buy plus its sell-back
loses roughly 3-4% of what it moves. Faster beats and smaller buys spend more of the fees on costs.

## Run it

```
npm install
cp .env.example .env      # fill in RPC_URL, PRIVATE_KEY and ADMIN_PASSWORD
npm test                  # checks the trading rules
npm start                 # starts with trading OFF: nothing is sent
```

Open http://localhost:3000 for the site and http://localhost:3000/admin for the panel. Trading starts
when you press "Turn trading on" there, and stays on after restarts.

## Before turning trading on

- **Use a dedicated wallet.** Make it the wallet that receives $LIFELINE creator fees and keep
  nothing else in it. The bot trades with everything above `RESERVE_SOL`, and sells back part of the
  coins it buys.
- **Start small.** The first beats are the first time the claim, buy and sell calls run against
  mainnet. Start with a small balance and watch a few beats and their sell-backs on Solscan.
- **It trades a lot.** Ten buys and up to ten sells every 10 seconds is around 100 transactions a
  minute. Each buy plus its sell-back loses roughly 3-4% to fees, and your RPC plan has to handle
  the request rate. Fewer coins per beat or a slower beat cost less.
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
