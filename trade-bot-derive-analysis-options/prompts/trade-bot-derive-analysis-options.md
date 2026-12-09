---
description: Derive option spreads for one or more markets and one analysis type
argument-hint: <market[,market...]> <analysisType> [analysis-period <period> <candles>] [dry-run|backtest|live] [competition] [buy-delta-days <n>] [sell-delta-days <n>] [model <name>] [percent] [target-range-percent <percent>] [surface] [message] [keygen <id>] [tradingAccount <id>]
---

Load the `trade-bot-derive-analysis-options` skill once, then follow it. Do not load that skill a second time.

Load the catalog MCP server `options-analysis` with `agent_load_mcp_server` before the decision. If that load fails, stop and say so. Do not call the decision tool.

The decision tool is `plugin_trade_bot_derive_analysis_options_derive_options_decision`. Loading the skill puts that name on the tool list. Call it once. It is not a Continuum catalog tool. Do not search the catalog for it. Do not load this plugin as an MCP server.

The plugin runs the analysis itself. Do not call an `analyze_` chart tool in this turn. Do not draw a chart from this result. The cron is every 30 minutes. Do not wait for a candle and do not loop.

- Markets: ${1:-}
- Analysis type id: ${2:-}
- Remainder: ${@:3}

The first argument is one or more Derive underlyings, separated by commas, such as `ETH` or `ETH,BTC,NVDA`. Keep that order. Pass the list as `underlyings`. If it is empty, stop and ask. If any name is a contract address, stop and ask for the market name.

The second argument is the analysis type. It must be one of the fifteen ids in the skill. If it is empty, stop and ask which id to use.

Before the call, read `/app/agent_llm_config/trade-desk.yaml` with the one grep in the skill. Pass the `universal` lines, the `keyLevels` lines, the `keyLevelFibonacci` lines, the `minConfidenceCandles` line, and the nine `classicPatterns` lines as `analysisSettings`. Do not pass the section headers, `version`, or `llmFallback` lines. Do not invent those numbers.

Read the remainder from the left.

- `analysis-period` takes the next token, `1h`, `4h`, `1d`, or `1w`. Pass it as `analysisPeriod`. The next whole number is the candle count. Pass it as `candleCount`. Both are required. Management stays on the 30-minute index.
- `buy-delta-days` takes the next whole number. Pass it as `buyDeltaDays`. It is required.
- `sell-delta-days` takes the next whole number. Pass it as `sellDeltaDays`. It is required and must be below `buyDeltaDays`.
- `model` takes the next token: `Black-Scholes`, `Binomial`, or `Heston`. Pass it as `model`. When the word is absent, the plugin uses Black-Scholes.
- `target-range-percent` takes the next token, a number or a number with `%`. Pass it as `targetRangePercent`. When the word is absent, omit it and the plugin uses 100. That token is not `percent`. The short strike uses that share of the entry-to-target distance, and the spread closes when spot trades through that price. The open is at the trade idea entry. A target is a bull call or a bear put. An idea with no target is a long call or a long put. A missing invalidation is left off the exit.
- A remaining number, or a number with `%`, is `percent`. Otherwise `percent` is 5. The day counts, the candle count after `analysis-period`, the model token, and the target-range token are not `percent`.
- `backtest`, `dry-run`, and `live` choose `mode`. If none is present, use `dry-run`.
- The word `competition` turns that switch on. Leave it off when the word is absent.
- When the word `surface` is present, pass `surface` true. Otherwise leave it off. The plugin then prices from the tested volatility surface and chooses the long strike inside the delta band. A failed surface refuses the trade. Do not reprice that run with another model.
- When the word `message` is present, pass `message` true. Otherwise leave it off. On dry-run and live the plugin then posts the notes. Backtest does not post, even when the word is present.
- `keygen` takes the next token, the KeyGen id. Pass it as `keygen`. Omit it to use the preferred KeyGen for this chat.
- `tradingAccount` takes the next number, the Derive subaccount id. Pass it as `tradingAccount`. Omit it and live uses the first subaccount.

Dry-run and live check whether the KeyGen Ethereum address is registered with Derive. Backtest does not. Registration lasts about 7 days. If `decision` is `login`, call `tool` once with `toolArguments`, wait `waitSeconds` (1 minute), then call this decision tool again with the same arguments. Do not stop for a person to sign. If that next result is `register`, call `tool` once with `toolArguments`, wait `waitSeconds`, then call this decision tool again. That call continues the analysis. Report `results` when they are present. If the same `decision` is still there after the wait, say that step did not finish and do not open a second copy of that signature.

The tool returns `results` in the same order as `underlyings`. Report each result before the next. A result with `error` is reported and the later results still stand. If a result has `candleNote`, quote it before that result's decision. It means Derive had fewer candles than requested and the decision used the shorter series.

When `message` was passed, dry-run and live post the notes. Without it, and on a backtest, nothing is posted. Do not call `send_keygen_message` or `send_telegram_message` for them. Each note starts with `trade-bot-derive-analysis-options` and the Derive balance of the trading subaccount. When options are open, the next line is their mark value and the unrealised PnL. A close uses the balance after the close. No open and no close is a note that says `No trade`. The first KeyGen post opens one thread titled `trade-bot-derive-analysis-options`. Later posts reply on it. Quote `messages` when they are present. If `telegramSent` is true, say Telegram received the same text. A failure on one channel does not skip the other. If `keyGenError` or `telegramError` is set, quote it. The decision still stands.

Quote `analysisRan` and `analysisCandleOpen` for each underlying. Only `live` may be followed by a multi-sign request. Walk `results` in order. For each result, walk `actions` in order. A new `derive-perp` payload comes before the option buy. A reduce-only perpetual follows the option close. Pass `stopLoss` when the perpetual leg sets it. Each action with a payload is one structure. Each leg of that payload is one `ctm_derive_build_place_order_multisign` call, in the payload order. A short that is not in the payload is not ready: the long is not a position yet. Do not invent that leg. Pass `subaccountId` from that action on every leg. Wait until each request is broadcast before the next leg, and finish that structure before the next action. The plugin does not sign. An action of do nothing is finished. Do not invent an order for it. A later close action is a leftover option the decision does not use. Sign that close after the planned legs.

On a backtest, each result has its own `ledger` and `skipped`. Report them in underlying order. Quote the underlying, `candle`, the structure, the pattern, `target` and `invalidation` or `rangeLow` and `rangeHigh`, every option bought, every option sold, `pnl`, and `balanceUsdc` on each row. If `analysisError` is set, quote it. Use the `reasons` counts as the explanation.
