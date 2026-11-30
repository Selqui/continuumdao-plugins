---
description: Derive option spread from a market name and one analysis type
argument-hint: <market> <interval> <candles> <analysisType> [dry-run|backtest|live] [competition] buy-delta-days <n> sell-delta-days <n> [model <Black-Scholes|Binomial|Heston>] [percent] [keygen <KeyGen id>]
---

Load the `trade-bot-derive-analysis-options` skill, then call `derive_options_decision` once.

Load the catalog MCP server `options-analysis` with `agent_load_mcp_server` before that call. If the load fails, stop and say so. Do not call the decision tool.

The plugin runs the analysis itself. Do not call an `analyze_` chart tool in this turn. Do not draw a chart from this result.

- Market name: ${1:-}
- Candle interval: ${2:-4h}
- Number of candles: ${3:-200}
- Analysis type id: ${4:-}
- Remainder: ${@:5}

The market name is a Derive underlying such as `ETH` or `NVDA`. If it is empty, stop and ask. If it is a contract address, stop and ask for the market name.

The analysis type must be one of the fifteen ids in the skill. If it is empty, stop and ask which id to use.

Before the call, read `/app/agent_llm_config/trade-desk.yaml` with the one grep in the skill. Pass the `universal` lines, the `keyLevels` lines, the `keyLevelFibonacci` lines, the `minConfidenceCandles` line, and the nine `classicPatterns` lines as `analysisSettings`. Do not pass the section headers, `version`, or `llmFallback` lines. Do not invent those numbers.

Read the remainder from the left.

- `buy-delta-days` takes the next whole number. Pass it as `buyDeltaDays`. It is required.
- `sell-delta-days` takes the next whole number. Pass it as `sellDeltaDays`. It is required and must be below `buyDeltaDays`.
- `model` takes the next token: `Black-Scholes`, `Binomial`, or `Heston`. Pass it as `model`. When the word is absent, the plugin uses Black-Scholes.
- A remaining number, or a number with `%`, is `percent`. Otherwise `percent` is 50. The day counts and the model token are not `percent`.
- `backtest`, `dry-run`, and `live` choose `mode`. If none is present, use `dry-run`.
- The word `competition` turns that switch on. Leave it off when the word is absent.
- `keygen` takes the next token, the KeyGen id. Pass it as `keygen`. Omit it to use the preferred KeyGen for this chat.

Only `live` may be followed by a multi-sign request, and only when the tool returns an unsigned payload. Each leg is one `ctm_derive_build_place_order_multisign` call, in the payload order. Wait until each request is broadcast before the next. The plugin does not sign. A result of do nothing is finished. Do not invent an order for it.

On a backtest, report `ledger` and `skipped`. Quote `candle`, the structure, `target` and `invalidation` or `rangeLow` and `rangeHigh`, every option bought, every option sold, `pnl`, and `balanceUsdc` on each row. If `analysisError` is set, quote it. Use the `reasons` counts as the explanation.
