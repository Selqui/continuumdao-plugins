# trade-bot-derive-naked

Decides a long Derive option from one or more market names and one technical analysis. A bullish idea buys a call above the entry. A bearish idea buys a put below the entry. The book holds at most one long call and one long put on each underlying. There is no perpetual.

The operator sets a node cron every 30 minutes. That message loads the skill once and calls the decision once. The plugin does not run a loop and does not take a management-period argument. Each run checks the sell day, a target touch, and the smoothed index against the invalidation. The analysis runs only when a new `analysis-period` candle has closed.

Dry-run and backtest use a paper balance of 1000 USDC. Live reads Derive collateral and returns unsigned option orders. The plugin does not sign them.

## Flow

```mermaid
flowchart TD
  startNode[Cron or chat] --> mode{"dry-run, backtest, or live"}
  mode -->|backtest| window[Clamp start to the option database]
  mode -->|dry-run or live| prices
  window --> prices[Read the 30-minute index]
  prices --> day{Sell day, the next UTC day, or expiry}
  day -->|yes| sell[Sell the option at the bid]
  day -->|no| quiet{Inside the no-sale window}
  quiet -->|yes| hold[Leave the option]
  quiet -->|no| target{Smoothed price or the latest wick reached the target}
  target -->|yes and bid is fair| sell
  target -->|no, or the bid is not fair| invalidation{Smoothed price through the invalidation}
  invalidation -->|yes| sell
  invalidation -->|no| hold
  sell --> candle{New analysis-period candle closed}
  hold --> candle
  candle -->|no| doneNode[Done]
  candle -->|yes| analysis[Analyse the closed candles once]
  analysis --> idea{Clear idea}
  idea -->|same direction| move[Update the target and the invalidation]
  idea -->|other direction and the bid is within mm-profit-stop| flip[Sell that option, then buy the new one]
  idea -->|empty slot| buy[Buy the call or the put at the ask]
  move --> doneNode
  flip --> doneNode
  buy --> doneNode
```

When `no-sale-candles` is 4 or more, the smoothed price is a Fourier low-pass of 30-minute index closes, including the candle still forming. Cycles shorter than that many candles are removed. Below 4, the price is the last of those closes. A call sells when that price is below the idea's invalidation. A put sells when it is above the invalidation. A raw wick through the invalidation does not sell. The option strike is not a sale. A target sale also accepts the high of the latest closed 30-minute candle or the forming candle for a call, and the low for a put. A target sale accepts a bid down to `mm-profit-target` below the model. An invalidation sale accepts a bid down to `mm-profit-stop` below the model. When that bid is outside the allowance, the option is flagged and a later run sells it once the bid is inside the allowance, even if the index has moved back. On a dry-run or a live call, a buy or a sale that misses a fair price waits 60 seconds, reads the book again, and tries that same option once. The buy is only the nearest strike. A backtest does not wait. A new idea in the other direction uses that same stop allowance: the open option is sold, then the new direction is bought. A bid outside the allowance keeps the open option and does not buy the new one. That reversal sale also runs inside the no-sale window. The sell day and expiry still run inside the no-sale window. A backtest buy pays the stored ask. A backtest sell receives the stored bid.

Chat command:

```text
/trade-bot-derive-naked <market[,market...]> <analysisType> analysis-period <period> <candles> [dry-run|backtest|live] [percent] [mm-profit-target <n>] [mm-profit-stop <n>] [start <Nd>] buy-delta-days <n> sell-delta-days <n> [no-sale-candles <n>] [model <Black-Scholes|Binomial|Heston>] [competition] [message] [keygen <id>] [tradingAccount <id>]
```

The words after the analysis may follow in any order. `analysis-period` takes the next interval, and the candle count is the next whole number.

## Arguments

`market`
One Derive underlying, or several separated by commas, analysed in that order. A `0x` contract address is rejected.

`analysisType`
One analysis: `trend_structure`, `elliott_waves`, `key_levels`, `key_level_fibonacci`, `divergence`, `range_volatility`, `bollinger_bands`, `donchian_breakout`, `supertrend`, `ichimoku`, `z_score`, `moving_averages`, `chart_patterns`, `momentum`, or `candlestick_patterns`.

`analysis-period`
The longer candle the analysis reads, such as `4h`. It must be `1h`, `4h`, `1d`, or `1w`. The candle count is the whole number written immediately after it.

`candles`
How many closed candles of `analysis-period` the analysis reads. At least 2. This number is written after the period, as in `analysis-period 4h 200`.

`dry-run`
The default. Prices the idea and writes a paper option. It does not return an order payload.

`backtest`
Walks stored option snapshots only, in `user_folder/data/databases/options.sqlite`. An option buy pays the stored ask and an option sell receives the stored bid. The model price is not a fill. A missing bid or ask skips that fill.

`live`
Reads Derive collateral and returns unsigned option orders. The plugin does not sign them.

`percent`
The share of free collateral a new option premium may use. The default is 5. `5` and `5%` are the same. The size can be a fraction of the nearest contract. Live uses that contract's listed amount step and minimum. A backtest uses those fields when the snapshot has them, and otherwise uses 0.01 BTC or 0.1 ETH.

`mm-profit-target`
Optional. The default is 1. `1` and `1%` are one percent. The new mark is the average of the bid and the ask. A buy is fair when the model price is within this percentage below that mark, so the ask may sit above the model. A target sale accepts a bid this percentage below the model. The sell day uses the same allowance. The sell still receives the bid. The model is not the fill.

`mm-profit-stop`
Optional. The default is 2. An invalidation sale accepts a bid this percentage below the model. A sale that closes an option because the analysis reversed uses the same allowance. The sell still receives the bid. When the bid is outside it, the option stays and the new direction is not bought.

`start`
Backtest only. `start 30d` begins 30 days before the run. If that time is before the first snapshot, the walk starts at the first snapshot and says so in `spanNote`. Omit it and the walk starts at the first snapshot. A start after the last snapshot does not walk. `start` on a dry-run or a live call is an error.

`buy-delta-days`
Required. The listed expiry is UTC today plus this many days. A whole number of at least 1. A weekend or a holiday uses the next listed expiry.

`sell-delta-days`
Required, and lower than `buy-delta-days`. The option is sold on that UTC day after entry when the bid is favourable, and at the market on the next UTC day. That sale runs inside the no-sale window. A missing or zero bid sells at the last real bid when that bid is at least the intrinsic value. The closed row marks `optionFill` as `last-bid`, and live sends that price as the limit. An in-the-money option whose last bid is below intrinsic is held through expiry. After expiry, the next run books the intrinsic value of Derive's published settlement index, with `optionFill` `settlement` and `settlementPrice`. Live sends no option order. Until that price is published, the option stays open. A backtest uses a stored `settlementPrice` after expiry, or the first index printed after expiry.

`no-sale-candles`
Optional. A whole number of at least 0. The default is 0. Zero does not wait: the target sale and the invalidation stop can run on the fill. Any larger number waits that many 30-minute candles after the option starts, and during the wait those two sales are skipped. The sell day and expiry still run. Below 4, the index compared with the invalidation and the target is the last 30-minute close. At 4 or more, that index is the Fourier low-pass with this cutoff. An option this version finds already open starts the window on the first run. A later restart does not extend it.

`model`
`Black-Scholes`, `Binomial`, or `Heston`. The default is Black-Scholes. This prices the decision. It is not the backtest fill.

`competition`
Optional. Limits the book to `NVDA`, `US100`, `US500`, `WTI`, `ANT`, `GOLD`, and `XAU`, and the long option to absolute delta 0.10 to 0.60.

`message`
Optional. On dry-run and live, posts to the KeyGen thread and to Telegram. The first note of the run names the plugin, the subaccount collateral, each underlying's price at the start, the smoothed index, and each open option's entry, invalidation, and target, the marked value of the options still held, and the sum of that value and the collateral. It ends with `No trade` when nothing opens or closes. A later note lists an open or a close, and does not repeat those figures. When the open option stays, that note says the existing option is being kept and gives the entry, the invalidation, and the new target. A chart-pattern open names the pattern. Backtest posts nothing.

`keygen`
Optional KeyGen id. Omit it for the preferred KeyGen. An Ethereum address is rejected.

`tradingAccount`
Optional Derive subaccount id. Omit it and the pass uses the first subaccount.

The analysis periods and the chart-pattern confidence come from `trade-desk.yaml` on the node. The plugin does not read that file. The agent passes the desk lines in with the call.

## Examples

```text
/trade-bot-derive-naked ETH chart_patterns analysis-period 4h 200 buy-delta-days 14 sell-delta-days 7 no-sale-candles 8
```

Dry-run, the default. Two hundred closed 4-hour ETH candles, chart patterns, and 5 percent of the paper collateral.

```text
/trade-bot-derive-naked BTC chart_patterns analysis-period 4h 200 backtest start 30d 25 buy-delta-days 21 sell-delta-days 10 no-sale-candles 8
```

Backtest from 30 days ago, or from the first stored snapshot if that is later. Option buys pay the stored ask and option sells receive the stored bid. A contract still held is marked at the current bid. With no bid, an in-the-money contract is marked at intrinsic and the last bid is still shown. `bookValueUsdc` adds those marks to the cash. Twenty-five percent of that tape's paper collateral.

```text
/trade-bot-derive-naked ETH supertrend analysis-period 1d 120 live message buy-delta-days 14 sell-delta-days 7 no-sale-candles 8
```

Live. The note is posted. The orders are unsigned.

```text
/trade-bot-derive-naked ETH,BTC ichimoku analysis-period 4h 200 10 buy-delta-days 10 sell-delta-days 3 no-sale-candles 8 model Heston
```

ETH runs first, then BTC. Each new package uses 10 percent of the collateral still free.

Version **v1.0.1**.
