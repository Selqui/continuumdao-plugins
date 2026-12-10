---
name: trade-bot-derive-naked
description: Decide a long Derive call or put for one or more underlyings. Load before a dry-run, a backtest, or a live decision. A contract address is rejected. The cron is every 30 minutes.
---

# trade-bot-derive-naked

The tool is `plugin_trade_bot_derive_naked_derive_naked_decision`. Loading this skill puts that name on the tool list. Call it once, after `options-analysis` has loaded. It is not a Continuum catalog tool, so do not search the catalog to find this decision. Do not load this plugin as an MCP server. If this skill is already in the turn, do not call `agent_load_skill` again. A second identical load ends the turn before the decision runs. **This plugin never signs and never posts a multi-sign request.** An open or a close returns an unsigned payload. The agent opens the sign request.

The catalog MCP server `options-analysis` must be loaded with `agent_load_mcp_server` before this decision. If that load fails, stop. Do not call the decision tool.

Do not call an `analyze_` chart tool in the same turn, and do not draw a chart from this result. The plugin returns the decision or the backtest ledger.

The designed cron is every 30 minutes. One message loads this skill once and calls the decision once. Do not run a loop. Do not wait for the analysis candle inside the turn. The plugin checks prices on every call and runs the analysis only when a new `analysisPeriod` candle has closed.

## Arguments

- `underlyings` is one or more Derive underlyings in the order to run them, such as `ETH` or `ETH, BTC`. A `0x` contract address is an error. `asset` is accepted as that same list.
- `analysisType` is one of: `trend_structure`, `elliott_waves`, `key_levels`, `key_level_fibonacci`, `divergence`, `range_volatility`, `bollinger_bands`, `donchian_breakout`, `supertrend`, `ichimoku`, `z_score`, `moving_averages`, `chart_patterns`, `momentum`, `candlestick_patterns`.
- `analysisPeriod` is `1h`, `4h`, `1d`, or `1w`. `candleCount` is how many closed candles of that period to analyse. At least 2.
- `analysisSettings` is the shared desk settings. Read them with one command: `grep -E '^[ \t]*[A-Za-z][A-Za-z0-9]*:' /app/agent_llm_config/trade-desk.yaml`. Pass the `universal` lines, the `keyLevels` lines, the `keyLevelFibonacci` lines, the `minConfidenceCandles` line, and the nine `classicPatterns` lines. Do not pass the headers, `version`, or `llmFallback`. The plugin does not read the file.
- `mode` is `dry-run`, `backtest`, or `live`. Dry-run is the default. Only `live` reads Derive collateral.
- `buyDeltaDays` and `sellDeltaDays` are required. `sellDeltaDays` is below `buyDeltaDays`.
- `noSaleCandles` is optional. A whole number of at least 0. The default is 0, and then the option can be sold on the fill. A larger number waits that many 30-minute candles. Below 4, pass the last 30-minute close through as the index. At 4 or more it is the Fourier cutoff.
- `model` is `Black-Scholes`, `Binomial`, or `Heston`. The default is Black-Scholes. A backtest fill does not use this price.
- `percent` is the share of free collateral a new option premium may use. The default is 5. The size can be a fraction of the nearest contract. Live sizes to that contract's listed amount step and minimum. A backtest uses those fields when the snapshot has them, and otherwise uses the BTC minimum of 0.01 or the ETH minimum of 0.1.
- `mmProfitTarget` is optional. The default is 1, meaning one percent. `1` and `1%` are the same. The new mark is the average of the bid and the ask. A buy is fair when the model is within this percentage below that mark. A target sale accepts a bid this percentage below the model. The sell day uses this same allowance.
- `mmProfitStop` is optional. The default is 2. An invalidation sale, and a sale when the analysis reverses, accepts a bid this percentage below the model.
- `startDays` is only for `backtest`. `30` is thirty days before the run. Omit it to start at the first snapshot.
- `competition` limits the book to `NVDA`, `US100`, `US500`, `WTI`, `ANT`, `GOLD`, and `XAU`, and to absolute delta 0.10 to 0.60 on the long option.
- `message` is optional. Omit it and nothing is posted. When it is on, and `mode` is not `backtest`, the plugin posts the notes below.
- `keygen` is optional. Omit it for the preferred KeyGen.
- `tradingAccount` is the Derive subaccount id. Omit it and the pass uses the first subaccount.

## Registration

Dry-run and live check whether the KeyGen Ethereum address is registered with Derive. Backtest does not. A registration lasts about 7 days. The plugin does not sign.

When the result `decision` is `login`, call `tool` once with `toolArguments`. That is `ctm_derive_build_owner_login_multisign`. Then wait `waitSeconds`, which is 1 minute. Call this decision tool again with the same arguments.

When the result `decision` is `register`, the owner login is saved. Call `tool` once with `toolArguments`. That is `ctm_derive_build_set_session_key_multisign`. Then wait `waitSeconds`, which is 1 minute. Call this decision tool again with the same arguments.

## Decision

Each call reads the 30-minute index, including the candle still forming. When `noSaleCandles` is 4 or more, a Fourier low-pass removes cycles shorter than that. Below 4, the index is the last close. When `noSaleCandles` is 0, the target sale and the invalidation stop can run immediately. Otherwise they wait that many 30-minute candles. The sell day still sells when the bid is favourable, and the next UTC day sells at the bid. A target is reached by the smoothed index or by the high or low of the latest closed 30-minute candle or the forming candle. A target sale accepts a bid down to `mmProfitTarget` below the model. An invalidation sale accepts a bid down to `mmProfitStop` below the model. When that bid is outside the allowance, the option is flagged and the next run sells it once the bid is inside the allowance, even if the index has moved back. A call sells when the smoothed index is below the idea's invalidation. A put sells when it is above. A wick through the invalidation does not sell. The option strike is not a sale. There is no perpetual.

A new closed analysis candle is the only time a new idea is read. A clear long idea buys the nearest listed call above the entry. A clear short idea buys the nearest listed put below the entry. No further strike is tried. On a dry-run or a live call, a buy or a sale that misses a fair price waits 60 seconds, reads the book again, and tries that same option once more. A backtest does not wait. A new idea in the same direction updates the target and the invalidation, and can sell on that run when the new target is already reached and the bid is fair. A new idea in the other direction sells the open option when its bid is within `mmProfitStop` of the model, even inside the no-sale window, and then buys the new direction. When that bid is outside the allowance, the open option stays and the new option is not bought. Each underlying still holds at most one long call and one long put.

Report `results` in order. Each result is one underlying. `analysisRan` says whether this call analysed a new candle. Quote `analysisCandleOpen` when it is set. Quote `spanNote` on a backtest. Call `continuum__ctm_derive_build_place_order_multisign` once per option payload, with `subaccountId` from that action. That tool is in `defi:derive:orders`. If it is not on the list, activate that group once and then call it. Do not call `load_defi_protocol`, `get_defi_protocol_skill`, `search_continuum_tools`, `get_multi_sign_gas_options`, `agent_read_file`, or `agent_grep` to place the order. Do not set `useCustomGas`. Wait until each request is broadcast before the next.

## Messages

When `message` is on, dry-run and live post after the decision. Without it, and on a backtest, nothing is posted. Do not call `send_keygen_message` or `send_telegram_message` for this text.

The first note of the run is the only one that names `trade-bot-derive-naked`. It then gives the subaccount collateral, each underlying's price at the start of the run, the smoothed index, and each open option's entry, invalidation, and target, the marked value of the options still held, and the sum of that value and the collateral. When nothing opens or closes, that note ends with `No trade`. When an option opens or closes, a second note lists those lines and does not repeat the name, the price, the option value, or the total. When the open option stays and the target or the invalidation moves, that note says the existing option is being kept and gives the entry, the invalidation, and the new target. A chart-pattern open names the pattern, such as `Bear Flag`. The first KeyGen post opens a thread titled `trade-bot-derive-naked`. Later posts reply on that thread. Quote `messages`. If `telegramSent` is true, say the same text went to Telegram. If `keyGenError` or `telegramError` is set, quote it. The decision still stands.

## Backtest

A backtest uses stored Derive snapshots in `user_folder/data/databases/options.sqlite`. It does not read the live book. Buys pay the stored ask. Sells receive the stored bid. A missing bid or ask skips a new fill. A held option whose bid is missing or zero is sold at the last real bid when that bid is at least the intrinsic value. The closed row then has `optionFill` `last-bid` and `optionFillTs`. Live sends that price as the limit. An in-the-money option whose last bid is below intrinsic is held through expiry. After expiry, a live or dry-run reads `public/get_option_settlement_prices`. When that expiry has a price, the closed row has reason `settlement`, `optionFill` `settlement`, `settlementPrice`, and `optionPrice` equal to the intrinsic value of that index. Live sends no option order. Until the price is published, the option stays open and the reason is `The settlement price is not published yet.` A backtest uses a stored `settlementPrice` on a snapshot after expiry, or the first index printed after expiry. Do not treat a model price as a fill.

Quote `ledger` and `skipped`. Quote `span` and `spanNote`. An `opened` row names the option price. A `target` row names the previous target and the new target while that option stays open. A `closed` row names the reason and the option price. When `optionFill` is `last-bid`, say the sale used the last stored bid. When `optionFill` is `settlement`, say the option was cashed after expiry at the published settlement price. Quote `settlementPrice`. A final `open` row is still held. Quote `latestBid` and `intrinsic`. `optionPrice` is the current bid when the contract is quoted, the intrinsic value when the bid is gone and the option is in the money, and the last real bid otherwise. Quote `optionValue` and `bookValueUsdc`. `bookValueUsdc` is the cash plus the marked options.
