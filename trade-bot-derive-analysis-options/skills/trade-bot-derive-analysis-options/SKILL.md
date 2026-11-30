---
name: trade-bot-derive-analysis-options
description: Decide a Derive option spread from a market name and one technical-analysis type. Load before a dry-run, a backtest, or a live decision. A contract address is rejected.
---

# trade-bot-derive-analysis-options

One tool, `derive_options_decision`. **This plugin never signs and never posts a multi-sign request.** An open or a close returns an unsigned payload. The agent opens the sign request.

The tools of the catalog MCP server `options-analysis` must be loaded with `agent_load_mcp_server` before this decision. If that load fails, stop. Do not call `derive_options_decision`.

Call only `derive_options_decision` for this decision. Do not call an `analyze_` chart tool in the same turn, and do not draw a chart from this result. The plugin returns the decision or the backtest ledger.

## Arguments

- `asset` is the Derive underlying, such as `ETH` or `NVDA`. A `0x` contract address is an error.
- `interval` is a Derive candle interval: `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `1d`, `1w`.
- `candleCount` is at least 2.
- `analysisType` is one of: `trend_structure`, `elliott_waves`, `key_levels`, `key_level_fibonacci`, `divergence`, `range_volatility`, `bollinger_bands`, `donchian_breakout`, `supertrend`, `ichimoku`, `z_score`, `moving_averages`, `chart_patterns`, `momentum`, `candlestick_patterns`.
- `analysisSettings` is the shared desk settings. Read them with one command: `grep -E '^[ \t]*[A-Za-z][A-Za-z0-9]*:' /app/agent_llm_config/trade-desk.yaml`. Pass the `universal` lines, the `keyLevels` lines, the `keyLevelFibonacci` lines, the `minConfidenceCandles` line, and the nine `classicPatterns` lines. Do not pass the headers, `version`, or `llmFallback`. The plugin does not read the file.
- `mode` is `dry-run`, `backtest`, or `live`. Dry-run is the default. Only `live` reads Derive collateral.
- `buyDeltaDays` and `sellDeltaDays` are required. `sellDeltaDays` is below `buyDeltaDays`. Both legs share the listed expiry on UTC today plus `buyDeltaDays`. The close is attempted on UTC entry day plus `sellDeltaDays`.
- `model` is `Black-Scholes`, `Binomial`, or `Heston`. The default is Black-Scholes. Heston fits only the selected expiry. A thin smile is skipped and is not repriced with Black-Scholes.
- `competition` limits the book to `NVDA`, `US100`, `US500`, `WTI`, `ANT`, `GOLD`, and `XAU`, and to absolute delta 0.10 to 0.60 on every leg. Gold is `GOLD`. `XAU` is accepted when that is the Derive currency.
- `percent` is the share of collateral the structure may use. The default is 50. Fewer than one contract means do not trade.
- `keygen` is optional and used on `live`. Omit it for the preferred KeyGen.

## Decision

A bull call or a bear put needs a clear side and both an invalidation price and a target price. If either price is missing, the result names it and does nothing. That gate applies to every analysis type.

An iron condor, a long straddle, or a long strangle is used only when `analysisType` is `chart_patterns`. A channel with spot inside it is an iron condor. A symmetrical triangle is a long straddle, or a strangle when that straddle is refused. A breakout with both prices is a bull call or a bear put.

A bull call, a bear put, an iron condor, and a strangle each use a different strike on every leg. A long straddle buys the call and the put at one strike.

The plugin buys once per pattern episode. A later bar with the same analysis type, pattern name, and side does nothing, including after the spread has closed. A different signal, or a bar with no structure, ends the episode.

A buy is taken only at or below the fair price. A sell is taken only at or above the fair price. A rich call refuses the structure. On the sell day the close must still be favourable. The next UTC day closes at the market.

## Backtest

A backtest uses stored Derive snapshots in `user_folder/data/databases/options.sqlite`. It does not run when that history is shorter than `buyDeltaDays`. It is not cut off at 10 minutes.

Report `ledger` and `skipped`. `candle` is 1-based. 1 is the oldest candle. An `opened` row lists `bought` and `sold`. A `closed` row lists the options sold and the options bought back. Name the structure. Quote `target` and `invalidation`, or `rangeLow` and `rangeHigh`. Quote `pnl` and `balanceUsdc`. If `analysisError` is set, quote it. Use the `reasons` counts as the explanation.

## Live

Live returns `payload` with `kind` `derive-spread`. Pass each leg to `ctm_derive_build_place_order_multisign` in order. Wait until each request is broadcast before the next. This plugin does not sign. A decision of nothing is finished.
