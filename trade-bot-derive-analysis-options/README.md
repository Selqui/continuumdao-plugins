# trade-bot-derive-analysis-options

Decides a Derive option spread from one technical-analysis type. A clear side with an invalidation and a target becomes a bull call or a bear put. `chart_patterns` may also open an iron condor, a long straddle, or a long strangle. The plugin does not sign.

Fair value comes from the stored options database through the same pricing code as the `options-analysis` MCP server. Dry-run and live fall back to Black-Scholes when that snapshot or strike is missing. A backtest uses only the stored tape, and it refuses to start when the tape is shorter than `buy-delta-days`.

## Command

```text
/trade-bot-derive-analysis-options <market> <interval> <candles> <analysisType> [dry-run|backtest|live] [competition] buy-delta-days <n> sell-delta-days <n> [model <Black-Scholes|Binomial|Heston>] [percent] [keygen <id>]
```

`interval` is `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `1d`, or `1w`. `model` defaults to Black-Scholes. `percent` defaults to 50. `competition` keeps the trade on `NVDA`, `US100`, `US500`, `WTI`, `ANT`, `GOLD`, or `XAU`, with absolute delta from 0.10 to 0.60.

A pattern episode is bought once. The same analysis type, pattern name, and side does not open a second spread.

## Backtest ledger

Each row has `candle`, the structure, `target` and `invalidation` or the channel bounds, the options `bought` and `sold`, `pnl`, and `balanceUsdc`. Paper collateral starts at 1000 USDC.

Version **v0.1.0**.
