# trade-bot-derive-analysis-options

Decides Derive option spreads from one or more market names, a candle window, and one technical analysis. The underlyings run one after another, in the order written. A clear long or short idea opens at the idea entry. A target becomes a bull call or a bear put. An idea with no target becomes a long call or a long put. When the analysis is `chart_patterns`, a channel can become an iron condor, and a symmetrical triangle can become a long straddle or a long strangle. A breakout of that pattern closes the inside spread and opens the new one. Each underlying holds one open directional structure. A new pattern in the same direction keeps it.

Dry-run and backtest use a paper balance of 1000 USDC. Live reads the Derive collateral on the selected KeyGen and returns an unsigned order for each leg. The plugin does not sign those orders.

Fair value is the selected model's price of the stored Derive snapshot. Dry-run and live fall back to Black-Scholes-Merton when that snapshot, or the strike the structure needs, is missing. A backtest uses only the stored tape.

Chat command:

```text
/trade-bot-derive-analysis-options <market[,market...]> <analysisType> analysis-period <1h|4h|1d|1w> <candles> [dry-run|backtest|live] [competition] buy-delta-days <n> sell-delta-days <n> [model <Black-Scholes|Binomial|Heston>] [percent] [target-range-percent <percent>] [surface] [message] [keygen <KeyGen id>] [tradingAccount <id>]
```

The first word is one market, or several markets separated by commas. Then comes the analysis. `analysis-period` is `1h`, `4h`, `1d`, or `1w`, and the next number is the candle count. Management stays on the 30-minute index. The rest may follow in any order. `buy-delta-days` and `sell-delta-days` are required.

The node registers the decision as `plugin_trade_bot_derive_analysis_options_derive_options_decision` when the skill loads. That name is not in the Continuum catalog.

## How a run decides

```mermaid
flowchart TD
  candles[OHLCV window] --> analysis[One analysis type]
  analysis --> chart{chart_patterns}
  chart -->|channel or range, spot inside| condor[Iron condor]
  chart -->|symmetrical triangle| straddle[Long straddle else strangle]
  chart -->|breakout or other pattern| levels[Side, entry, and any stop or target]
  analysis -->|any other analysis type| levels
  levels -->|target present| vertical[Bull call or bear put]
  levels -->|no target| single[Long call or long put]
  vertical --> price[Fair price and richness]
  single --> price
  condor --> price
  straddle --> price
  price --> budget{Collateral covers the minimum}
  budget -->|no| skip[Do not trade]
  budget -->|yes| order[Unsigned legs or paper fill]
```

The plugin loads the analysis candles for each named market and, on every pass, the 30-minute index. Analysis runs only when a new analysis candle has closed. The 30-minute bars still check the invalidation, the target, the hedge, and the sell day. It turns the result into a Trade Idea. Only `chart_patterns` can leave the directional path. A channel, range, or rectangle with spot strictly inside the bounds is an iron condor. A symmetrical triangle is a long straddle, and a strangle when that straddle is refused. A breakout, from the setup phase or from spot leaving the channel, closes that inside spread and opens the directional structure. A clear side opens at the trade idea entry. A target is a bull call or a bear put. An idea with no target is a long call or a long put. A candlestick idea often has an invalidation and no target. A price on the wrong side of the entry is left off. The inside spread is still closed when the breakout is clear.

The chosen legs are then priced. Dry-run and live read the current Derive option book, every listed expiry. Backtest reads the stored snapshots, and every expiry saved at the same time is one book. A spread may pay the ask and hit the bid. The extra debit may be as large as the quoted width of the legs, and a wider gap is refused. With `surface` on, each leg still has to be at or better than the surface. Size is a percent of collateral and can be a fraction of a contract, down to the listed step and minimum. A bull call, a bear put, a long call, and a long put can add a perpetual until price trades the long strike, where a stop closes it. Opened already through that strike, the perpetual stays off until a later close back through the entry. An iron condor, a straddle, and a strangle are not hedged.

Each underlying holds one open directional structure. A new chart pattern in the same direction keeps those options. A new stop or target on that idea replaces the stored one. A level the new idea does not have stays. A change from bullish to bearish, or the other way, closes those options. A breakout replaces the inside entry on that same pattern. A second entry for the same pattern and direction does nothing. A non-chart analysis, such as supertrend, has one entry of its own on that underlying. The same analysis type, pattern name, and side is bought once, including after that entry has closed. A bar with no structure ends that episode. The next signal for a free pattern may buy once.

## Arguments

- `market` — one or more Derive underlyings, comma-separated, such as `ETH` or `ETH,BTC,NVDA`. They are analysed in that order. A `0x` contract address is rejected. The candles are the Derive index for each name.
- `analysis-period` — `1h`, `4h`, `1d`, or `1w`. Analysis uses that candle. The open book is managed on the 30-minute index even when this candle has not closed.
- `candles` — how many candles to analyse. An integer of at least 2. The newest candles in the fetched window are kept. When Derive has fewer, that shorter series is used and the result says so.
- `analysisType` — one analysis. The fifteen ids are listed below.
- `mode` — `dry-run` (the default), `backtest`, or `live`. A dry-run that opens or closes also opens the payoff of those orders. The result still lists the contracts and the prices the live call would send.
- `buy-delta-days` — a whole number of at least 1. Both legs share the listed Derive expiry on UTC today plus this many days. A weekend or a holiday uses the next listed expiry, and the result says the date moved.
- `sell-delta-days` — a whole number of at least 0, and lower than `buy-delta-days`. On the UTC day of entry plus this many days, the structure is closed only when every leg can be closed at a favourable price. A long leg with no bid is held when the last bid is below intrinsic, and cash-settled after expiry. A short leg with no ask is not bought back above fair.
- `model` — `Black-Scholes` (the default), `Binomial`, or `Heston`. Dry-run and live price the current Derive book. Backtest prices the stored snapshots. Heston fits only the selected expiry. A thin smile is skipped and is left as a refusal, so that run is not quietly repriced with Black-Scholes. `surface` replaces this engine for that run.
- `surface` — omit it, or include the word. With the word, fair value comes from the tested volatility surface used by the Derive market maker: event variance is taken out, strikes that break the call-price shape are dropped, then SVI, SSVI or eSSVI, with SABR only for a slice the surface does not cover. A quote is kept only where the density and calendar checks pass, and the price is Black-76. The structure, the expiry, and the short strike stay where the chart put them. The long strike is the listed one inside absolute delta 0.15 to 0.60 with the most width toward the target per unit of debit, or the most credit per unit of wing width. A buy still has to be at or below that fair price, and a sell at or above it. If the surface fails, the trade is refused. There is no Black-Scholes fallback on that run. On the sell day the same fair price decides whether the close is favourable. A touch of the target or the invalidation still closes at the market.
- `competition` — omit it, or include the word. With the word, the underlying must be `NVDA`, `US100`, `US500`, `WTI`, `ANT`, `GOLD`, or `XAU`, and every leg's absolute delta at entry must sit from 0.10 to 0.60. Gold is `GOLD`. `XAU` is accepted when that is the Derive currency.
- `percent` — a positive number, default `5`. The share of Derive collateral the first open may use, including perpetual margin when that hedge is placed immediately. A later reopen uses whatever collateral is free. A debit structure is sized so the net debit stays inside that budget. An iron condor is sized so the larger wing width minus the credit stays inside that budget. Quantity follows the listed step and minimum. A number written with `%` is the same argument.
- `target-range-percent` — a percentage, written as `80` or `80%`. Default `100`. The short strike of a bull call or a bear put is placed at this share of the distance from the entry to the analysis target, and the spread closes when spot trades through that same price. `100` uses the target itself. The analysis target is not the exit, because that price is not always met. An iron condor, a straddle, and a strangle do not use this price.
- `message` — omit it, or include the word. With the word, and when the mode is not backtest, the plugin posts each note to Telegram and to the KeyGen. Without the word, nothing is posted.
- `keygen` — omit it to use the preferred KeyGen for this chat, or pass a KeyGen id. Dry-run and live check whether that Ethereum address is registered with Derive. Backtest does not. Registration lasts about 7 days. An unregistered address returns a login signature. The caller waits 1 minute, then calls again. A saved login returns the registration signature. After another 1 minute wait, the next call continues the analysis. The plugin does not sign either one. Live also reads that address for collateral.
- `tradingAccount` — Derive subaccount id. Live reads collateral from that account and writes the same id on each order. Omit it and the pass uses the first subaccount, which is the empty fallback when a trading account also exists.

The analysis periods and the chart-pattern confidence come from `trade-desk.yaml` on the node. The plugin does not read that file. The agent passes the desk lines in with the call.

### Analysis types

| Id | What it reads |
| --- | --- |
| `trend_structure` | Swing structure and the trend side |
| `elliott_waves` | Elliott wave count |
| `key_levels` | Horizontal levels |
| `key_level_fibonacci` | Fibonacci levels |
| `divergence` | Price and oscillator divergence |
| `range_volatility` | Range and volatility state |
| `bollinger_bands` | Bollinger band position |
| `donchian_breakout` | Donchian channel break |
| `supertrend` | Supertrend side |
| `ichimoku` | Ichimoku cloud |
| `z_score` | Distance from the mean |
| `moving_averages` | Moving-average alignment |
| `chart_patterns` | Classic chart patterns, including channels and symmetrical triangles |
| `momentum` | Momentum side |
| `candlestick_patterns` | Candlestick patterns |

`chart_patterns` is the only id that can open an iron condor, a long straddle, or a long strangle. The others open at the idea entry: a bull call or a bear put when the idea has a target, and a long call or a long put when it does not.

## Structures

Every leg of one structure uses the same expiry.

A **bull call** buys the nearest listed call above the idea entry and sells the listed call nearest the option price. That price is `target-range-percent` of the way from the entry to the analysis target. At the default of 100 it is the target. The short strike is strictly above the long strike. When that price lands on the long strike, the short leg steps to the next listed call above it. When the idea has no entry, the latest close is that price.

A **bear put** buys the nearest listed put below the idea entry and sells the listed put nearest the same option price. The short strike is strictly below the long strike. When that price lands on the long strike, the short leg steps to the next listed put below it.

A **long call** is the long idea with no target. It buys the nearest listed call above the idea entry. A **long put** is the short idea with no target. It buys the nearest listed put below the idea entry. The sell day still closes them. An invalidation closes them when the idea has one.

The invalidation is an exit on the underlying, not a strike. A later run closes the spread at the market when spot trades through the invalidation. A touch of the `target-range-percent` price closes the same way. At the default of 100 that price is the analysis target.

An **iron condor** sells the call nearest the upper channel bound and the put nearest the lower bound, and buys one further out-of-the-money wing on each side. The four strikes stay strictly ordered: long put, short put, short call, long call. Spot has to sit strictly inside the channel.

A **long straddle** buys the call and the put at the strike nearest spot. That shared strike is the one case where two legs may use the same number, because one is a call and the other is a put.

A **long strangle** is the fallback when the straddle is refused. It buys the nearest listed call above spot and the nearest listed put below spot. Those two strikes differ.

A bull call, a bear put, an iron condor, and a strangle each use a different strike on every leg. When a target, a bound, or a wing maps onto a strike another leg already uses, the plugin takes the next listed strike further out of the money. When the chain has no such strike, the structure is not opened.

## Fair price, size, and the close

The preferred source is the newest Derive snapshot in `user_folder/data/databases/options.sqlite`. Fair value is that snapshot's model price. A quote is cheap when the model sits above the ask, and rich when the model sits below the bid.

- Black-Scholes and Binomial price each candidate leg from the stored implied volatility. Binomial is a European tree with 128 steps.
- Heston fits the smile of the one selected expiry, then prices the candidate legs. The fit needs at least five usable strikes on that expiry.
- On dry-run and live, a missing snapshot or a missing strike is priced with Black-Scholes-Merton. Spot is the latest close, volatility is the annualized close-to-close volatility of the candle window, and the rate is 0. The result records that source. `surface` does not use this fallback. A missing snapshot, or a surface that fails its tests, refuses the trade.

A structure is refused when any call leg is rich. A buy is taken only when the ask is at or below fair. A sell is taken only when the bid is at or above fair. One refused leg refuses the structure. A rich short put on an iron condor is allowed, because that leg is a sale and its bid is above fair.

Collateral is the budget. Dry-run and backtest use 1000 USDC of paper collateral. On a dry-run the underlyings share that balance, and each new entry is sized from what is still free. Each backtest tape starts again from 1000 USDC. Live reads the collateral value on the Derive account once, then spends it in underlying order. The default budget is 5 percent of that collateral. The contract count is the budget divided by the risk of one structure, rounded down. The risk of a debit structure is the net debit. The risk of an iron condor is the larger wing width minus the credit. A budget that cannot buy one contract, or collateral that cannot be read, leaves that entry unchanged.

When `message` is present, dry-run and live send the same short note to Telegram and to the KeyGen. A failure on one channel does not skip the other. Without that word, and on a backtest, nothing is posted. The first KeyGen post opens a thread titled `trade-bot-derive-analysis-options`. Later posts reply on that thread. The root id is kept in `.position-state.json` for that address. Every note starts with the plugin name and the Derive collateral value of the subaccount that is trading. When options are open, the note states the mark value of those options and the unrealised PnL, then the entry, target, and invalidation on one line, then the live options. A missing price is left off that line. A same-direction idea that keeps the open options says so, and adds the new entry, target, and invalidation when those move. When none are open, it says that there was no trade and names the asset price, and does not state a target.

Live buys the longs before it sells. A bull call buys the call, then sells the higher call on a later pass once that long is a position. A bear put buys the put, then sells the lower put the same way. An iron condor buys both wings before either short. A resting order is not sent again. A close buys the shorts back before it sells the longs. After that decision, a held option this run does not use is closed. A planned long stays. A short stays when its long is already on the account, or this run is buying that long. Otherwise the short is bought back. Dry-run and backtest still open and close the whole structure on the bar that decides.

Open entries are stored in `.position-state.json` in the plugin directory on the node, one slot per chart pattern on each underlying. A breakout closes the inside spread in that slot before the new structure is opened. On the sell day the close still has to be favourable: long legs sold at a bid at or above fair, short legs bought back at an ask at or below fair. With `surface`, that fair price is the surface price. When that day cannot close, the next UTC day closes at the market. An invalidation or a target touch closes at the market on the run that sees it. The surface run does not scan other strikes on the way out, and it does not wait past that next day.

## Modes

**Dry-run** is the default. It prices the idea, writes the paper structure when one qualifies, and returns the legs and the limit prices. It does not return an order payload.

**Backtest** replays stored Derive snapshots for each underlying, one tape after another. Each tape starts from the same paper collateral. It reads the earliest and latest snapshot times. When that span is shorter than `buy-delta-days`, or the database is missing, that underlying returns the reason and is not walked. It does not invent Black-Scholes quotes for gaps. A candle with no snapshot yet, or a structure whose strikes are absent from that snapshot, is skipped and counted. Buys pay the stored ask. Sells receive the stored bid. A Heston backtest refits the selected expiry on each snapshot and is allowed to run longer than a cron job. The walk finishes the stored span. A new pattern in the same direction leaves the open structure in place.

The ledger follows the perpetual bot. `candle` is 1-based, and 1 is the oldest candle. Each row names the structure (`bull-call`, `bear-put`, `iron-condor`, `straddle`, or `strangle`), the side, the target and invalidation or the channel bounds, the options bought, the options sold, the reason, the profit or loss, and the balance. An opened row reserves the risk and keeps the balance at equity. A closed row returns the reserve and applies the realised premium. A final `open` row is the structure still held, marked to the last snapshot, with the reserved collateral still unrealised. Paper collateral starts at 1000 USDC. `skipped` counts the bars that did not open, and why.

**Live** reads real collateral once, then spends it across the underlyings in order. Each open or close is an action with `payload` of `kind` `derive-spread`, one order per leg: instrument, buy or sell, limit price, and size. A new perpetual action is sent before that option buy. A perpetual that only flattens the hedge follows the option close and is reduce-only. Each leg is sent with `ctm_derive_build_place_order_multisign`, in that action order, and the next leg waits until the previous request is broadcast. One underlying's actions finish before the next underlying starts. The plugin does not sign.

The tool returns `results`, one object per underlying, in the order given. A failure on one underlying is that result's `error`. The later underlyings still run.

Before the decision, the catalog server `options-analysis` is loaded. Pricing still runs inside the plugin, using the same quantlib code that server uses. If that server cannot be loaded, the agent stops and does not call the decision.

## Examples

A dry-run is the default. This reads ETH, then BTC, each on 200 four-hour candles with supertrend, targets the listed expiry about 14 days out, and plans to close seven days after entry. The second market is sized from the collateral left after the first:

```text
/trade-bot-derive-analysis-options ETH,BTC supertrend analysis-period 4h 200 buy-delta-days 14 sell-delta-days 7
```

One market is the same command with a single name. This reads 200 four-hour ETH candles:

```text
/trade-bot-derive-analysis-options ETH supertrend analysis-period 4h 200 buy-delta-days 14 sell-delta-days 7
```

The same dry-run with `surface`. The expiry and the short strike stay on the chart. The long strike is chosen inside the delta band, and the sell day uses that same fair price:

```text
/trade-bot-derive-analysis-options ETH supertrend analysis-period 4h 200 buy-delta-days 14 sell-delta-days 7 surface
```

Eighty percent of the way from the entry to the target. The short strike uses that price, and the spread closes when spot trades through it:

```text
/trade-bot-derive-analysis-options ETH supertrend analysis-period 4h 200 buy-delta-days 14 sell-delta-days 7 target-range-percent 80
```

A backtest replays chart patterns across each stored tape. A new pattern in the same direction keeps the open structure and can move its stop and target. The bare `25` is 25 percent of that tape's 1000 USDC paper collateral:

```text
/trade-bot-derive-analysis-options BTC chart_patterns analysis-period 1h 400 backtest buy-delta-days 21 sell-delta-days 10 25
```

`competition` keeps the book on an RWA underlying and inside absolute delta 0.10 to 0.60. This dry-run prices NVDA with the binomial tree and uses the default 5 percent of paper collateral:

```text
/trade-bot-derive-analysis-options NVDA supertrend analysis-period 1d 120 competition buy-delta-days 30 sell-delta-days 14 model Binomial
```

Heston fits the smile of the one expiry. This live run asks for that fit on US500, still inside the competition band:

```text
/trade-bot-derive-analysis-options US500 ichimoku analysis-period 4h 200 competition live buy-delta-days 10 sell-delta-days 3 model Heston
```

Live with an explicit KeyGen, and with `message` so the notes are posted. Omit `keygen` when the chat's preferred KeyGen is the one that should trade. Omit `message` and nothing is posted:

```text
/trade-bot-derive-analysis-options ETH donchian_breakout analysis-period 4h 300 live buy-delta-days 7 sell-delta-days 2 message keygen <KeyGen id>
```

A shorter hold. The sell day is two days after entry, and the close still waits for a favourable quote:

```text
/trade-bot-derive-analysis-options ETH key_levels analysis-period 4h 200 dry-run buy-delta-days 7 sell-delta-days 2 40
```

Version **v1.1.3**.
