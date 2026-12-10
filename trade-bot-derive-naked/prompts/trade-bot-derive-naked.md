---
description: Long Derive option from one or more markets and one analysis type
argument-hint: <market[,market...]> <analysisType> [analysis-period <period> <candles>] [dry-run|backtest|live] [percent] [mm-profit-target <n>] [mm-profit-stop <n>] [start <Nd>] [buy-delta-days <n>] [sell-delta-days <n>] [no-sale-candles <n>] [model <name>] [competition] [message] [keygen <id>] [tradingAccount <id>]
---

Load the `trade-bot-derive-naked` skill once, then follow it. Do not load that skill a second time.

Load the catalog MCP server `options-analysis` with `agent_load_mcp_server` before the decision. If that load fails, stop and say so. Do not call the decision tool.

The decision tool is `plugin_trade_bot_derive_naked_derive_naked_decision`. Loading the skill puts that name on the tool list. Call it once. It is not a Continuum catalog tool. Do not search the catalog for it. Do not load this plugin as an MCP server.

The plugin runs the analysis itself. Do not call an `analyze_` chart tool in this turn. Do not draw a chart from this result. The cron is every 30 minutes. Do not wait for a candle and do not loop.

- Markets: ${1:-}
- Analysis type id: ${2:-}
- Remainder: ${@:3}

The first argument is one or more Derive underlyings, separated by commas, such as `ETH` or `ETH,BTC`. Keep that order. Pass the list as `underlyings`. If it is empty, stop and ask. If any name is a contract address, stop and ask for the market name.

The second argument is the analysis type. It must be one of the fifteen ids in the skill. If it is empty, stop and ask which id to use.

Before the call, read `/app/agent_llm_config/trade-desk.yaml` with the one grep in the skill. Pass the `universal` lines, the `keyLevels` lines, the `keyLevelFibonacci` lines, the `minConfidenceCandles` line, and the nine `classicPatterns` lines as `analysisSettings`. Do not pass the section headers, `version`, or `llmFallback` lines. Do not invent those numbers.

Read the remainder from the left.

- `analysis-period` takes the next token, `1h`, `4h`, `1d`, or `1w`. Pass it as `analysisPeriod`. The next whole number is the candle count. Pass it as `candleCount`. Both are required.
- `buy-delta-days` takes the next whole number. Pass it as `buyDeltaDays`. It is required.
- `sell-delta-days` takes the next whole number. Pass it as `sellDeltaDays`. It is required and must be below `buyDeltaDays`.
- `no-sale-candles` takes the next whole number, at least 0. Pass it as `noSaleCandles`. When the word is absent, pass 0. It is not `percent`.
- `mm-profit-target` takes the next number. `1` and `1%` are one percent. Pass it as `mmProfitTarget`. When the word is absent, pass 1. It is not `percent`.
- `mm-profit-stop` takes the next number. Pass it as `mmProfitStop`. When the word is absent, pass 2. It is not `percent`.
- `model` takes the next token: `Black-Scholes`, `Binomial`, or `Heston`. Pass it as `model`. When the word is absent, the plugin uses Black-Scholes.
- `start` takes the next token, a whole number of days with a `d` suffix, such as `30d`. Pass the number as `startDays`. It is only for `backtest`. When the word is absent, omit it.
- A remaining number, or a number with `%`, is `percent`. Otherwise `percent` is 5. The day counts, the candle count after `analysis-period`, the number after `no-sale-candles`, and the numbers after `mm-profit-target` and `mm-profit-stop` are not `percent`.
- `backtest`, `dry-run`, and `live` choose `mode`. If none is present, use `dry-run`.
- The word `competition` turns that switch on. Leave it off when the word is absent.
- When the word `message` is present, pass `message` true. Otherwise leave it off. On dry-run and live the plugin then posts the notes. Backtest does not post, even when the word is present.
- `keygen` takes the next token, the KeyGen id. Pass it as `keygen`. Omit it to use the preferred KeyGen for this chat.
- `tradingAccount` takes the next number, the Derive subaccount id. Pass it as `tradingAccount`. Omit it and live uses the first subaccount.

Dry-run and live check whether the KeyGen Ethereum address is registered with Derive. Backtest does not. Registration lasts about 7 days. If `decision` is `login`, call `tool` once with `toolArguments`, wait `waitSeconds` (1 minute), then call this decision tool again with the same arguments. Do not stop for a person to sign. If that next result is `register`, call `tool` once with `toolArguments`, wait `waitSeconds`, then call this decision tool again. That call continues the analysis. Report `results` when they are present. If the same `decision` is still there after the wait, say that step did not finish and do not open a second copy of that signature.

Quote `analysisRan` and `analysisCandleOpen` for each underlying. Quote `spanNote` when a backtest sets it. Sign each option payload with `ctm_derive_build_place_order_multisign`. Wait until each request is broadcast before the next. This plugin does not sign.
