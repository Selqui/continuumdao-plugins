# trade-bot-derive-naked

Decides a long Derive option and a perpetual hedge from one or more market names and one technical analysis. A bullish idea buys a call above the entry and shorts the perpetual at the touch. A bearish idea buys a put below the entry and buys the perpetual. The book holds at most one long call and one long put on each underlying. The target does not sell the option. The option is sold when price trades through the invalidation, or on the sell day.

The operator sets a node cron every 30 minutes. That message loads the skill once and calls the decision once. The plugin does not run a loop and does not take a management-period argument. Each run checks the index, the hedge, the invalidation, the strike, a reopen, and the sell day. The analysis runs only when a new `analysis-period` candle has closed.

Dry-run and backtest use a paper balance of 1000 USDC. Live reads Derive collateral and returns unsigned orders. The plugin does not sign them.

## Flow

```mermaid
flowchart TD
  startNode[Cron or chat] --> mode{"dry-run, backtest, or live"}
  mode -->|backtest| window[Clamp start to the option database]
  mode -->|dry-run or live| prices
  window --> prices[Replay price since the last check]
  prices --> inv{Through invalidation}
  inv -->|yes| closeBoth[Sell the option at the bid and flatten its hedge]
  inv -->|no| day{Sell day or the next UTC day}
  day -->|yes| closeBoth
  day -->|no| strike{Price through the strike}
  strike -->|yes| flat[Flatten only the hedge]
  strike -->|no| back{Hedge is flat and price is back through the entry}
  back -->|yes| reopen[Reopen the hedge at the touch]
  back -->|no| hold[Leave the book]
  closeBoth --> candle{New analysis-period candle closed}
  flat --> candle
  reopen --> candle
  hold --> candle
  candle -->|no| net[Send the net perpetual if it changed]
  candle -->|yes| analysis[Analyse the closed candles once]
  analysis --> idea{Clear idea and an empty slot}
  idea -->|no| net
  idea -->|long| call[Buy the call above the entry at the ask]
  idea -->|short| put[Buy the put below the entry at the ask]
  call --> budget{Premium plus perp margin fits percent}
  put --> budget
  budget -->|no| net
  budget -->|yes| openHedge[Open the hedge at the touch]
  openHedge --> net
```

A bullish strike touch is an index price above the call strike. The reopen is a later price below the entry. A bearish strike touch is an index price below the put strike, and the reopen is a later price above the entry. A hedge stays off when price is already through the strike. A short opened below the strike carries a buy stop at the strike, and a long opened above the strike carries a sell stop at the strike. If the path both stops out and trades through the strike, the stop wins. A backtest buy of an option pays the stored ask. A backtest sell receives the stored bid.

Chat command:

```text
/trade-bot-derive-naked <market[,market...]> <analysisType> analysis-period <period> <candles> [dry-run|backtest|live] [percent] [start <Nd>] buy-delta-days <n> sell-delta-days <n> [model <Black-Scholes|Binomial|Heston>] [competition] [message] [keygen <id>] [tradingAccount <id>]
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
The default. Prices the idea and writes a paper option and a paper perpetual. It does not return an order payload.

`backtest`
Walks stored option snapshots only, in `user_folder/data/databases/options.sqlite`. An option buy pays the stored ask and an option sell receives the stored bid. The model price is not a fill. A missing bid or ask skips that fill.

`live`
Reads Derive collateral and returns unsigned option and perpetual orders. The plugin does not sign them. A new perpetual is sent before an option buy, at the touch. A perpetual that only reduces the open hedge follows the option and is reduce-only.

`percent`
The share of free collateral a new package may use. The default is 5. The budget covers the option premium and the perpetual's initial margin. `5` and `5%` are the same. The size can be a fraction of the nearest contract. Live uses that contract's listed amount step and minimum. A backtest uses those fields when the snapshot has them, and otherwise uses 0.01 BTC or 0.1 ETH. A later reopen does not take a second slice. Its margin has to fit in the collateral still free.

`start`
Backtest only. `start 30d` begins 30 days before the run. If that time is before the first snapshot, the walk starts at the first snapshot and says so in `spanNote`. Omit it and the walk starts at the first snapshot. A start after the last snapshot does not walk. `start` on a dry-run or a live call is an error.

`buy-delta-days`
Required. The listed expiry is UTC today plus this many days. A whole number of at least 1. A weekend or a holiday uses the next listed expiry.

`sell-delta-days`
Required, and lower than `buy-delta-days`. The option is sold on that UTC day after entry when the bid is favourable, and at the market on the next UTC day. An in-the-money option is not sold early because price passed the target. That sale also flattens the hedge. A missing or zero bid sells at the last real bid when that bid is at least the intrinsic value. The closed row marks `optionFill` as `last-bid`, and live sends that price as the limit. An in-the-money option whose last bid is below intrinsic is held through expiry. After expiry, the next run books the intrinsic value of Derive's published settlement index, with `optionFill` `settlement` and `settlementPrice`. Live sends no option order. Until that price is published, the option stays open. A backtest uses a stored `settlementPrice` after expiry, or the first index printed after expiry. The perpetual can still be flattened while the option is held.

`model`
`Black-Scholes`, `Binomial`, or `Heston`. The default is Black-Scholes. This prices the decision. It is not the backtest fill.

`competition`
Optional. Limits the book to `NVDA`, `US100`, `US500`, `WTI`, `ANT`, `GOLD`, and `XAU`, and the long option to absolute delta 0.10 to 0.60.

`message`
Optional. On dry-run and live, posts to the KeyGen thread and to Telegram. The first note of the run names the plugin, the subaccount collateral, each underlying's price at the start, the entry, target, and invalidation of each open option, the marked value of the options still held, and the sum of that value and the collateral. It ends with `No trade` when nothing opens or closes. A later note lists an open or a close, and does not repeat those figures. When the open option stays, that note says the existing option is being kept and gives the new entry, target, and invalidation. A chart-pattern open names the pattern. Backtest posts nothing.

`keygen`
Optional KeyGen id. Omit it for the preferred KeyGen. An Ethereum address is rejected.

`tradingAccount`
Optional Derive subaccount id. Omit it and the pass uses the first subaccount.

The analysis periods and the chart-pattern confidence come from `trade-desk.yaml` on the node. The plugin does not read that file. The agent passes the desk lines in with the call.

## Examples

```text
/trade-bot-derive-naked ETH chart_patterns analysis-period 4h 200 buy-delta-days 14 sell-delta-days 7
```

Dry-run, the default. Two hundred closed 4-hour ETH candles, chart patterns, and 5 percent of the paper collateral.

```text
/trade-bot-derive-naked BTC chart_patterns analysis-period 4h 200 backtest start 30d 25 buy-delta-days 21 sell-delta-days 10
```

Backtest from 30 days ago, or from the first stored snapshot if that is later. Option buys pay the stored ask and option sells receive the stored bid. A contract still held is marked at the current bid. With no bid, an in-the-money contract is marked at intrinsic and the last bid is still shown. `bookValueUsdc` adds those marks to the cash. Twenty-five percent of that tape's paper collateral.

```text
/trade-bot-derive-naked ETH supertrend analysis-period 1d 120 live message buy-delta-days 14 sell-delta-days 7
```

Live. The note is posted. The orders are unsigned.

```text
/trade-bot-derive-naked ETH,BTC ichimoku analysis-period 4h 200 10 buy-delta-days 10 sell-delta-days 3 model Heston
```

ETH runs first, then BTC. Each new package uses 10 percent of the collateral still free.

Version **v1.0.1**.
