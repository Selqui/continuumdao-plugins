# Plugins for ContinuumDAO Multi-Party Agent Wallet

This repository holds plugins for a ContinuumDAO Multi-Party Agent (MPA) Wallet node. Each plugin is one directory. Later plugins are added as sibling directories. They are not published to the node catalog from this repository until a node with veCTM signs a release.

## Layout

```text
<plugin-name>/
  mpa-plugin.json
  extension/index.js
  skills/<plugin-name>/SKILL.md
  prompts/<plugin-name>.md
  README.md
```

`mpa-plugin.json` names the skill, the slash prompt, the entrypoint, the permissions, and the Variables the node fills in. The entrypoint never receives those Variable values.

## Plugins

| Directory | What it does |
|---|---|
| [`trade-bot-macd-uniswap`](trade-bot-macd-uniswap/) | MACD 12/26/9 pullback entries on Uniswap V4, bought and sold with USDC. v1.0.0. |
| [`postman`](postman/) | Skill and slash prompt for the catalog Postman MCP server. Local files stay under `data/postman`. Draft 0.1.0, not yet published. |
| [`kairos-fixed-rate-borrow`](kairos-fixed-rate-borrow/) | Kairos fixed-rate USDC and USDT borrows on Aave V3 Ethereum. Quotes fees and the early-exit penalty, then opens, locks, repays, or closes. Draft 0.1.0, not yet published. |
| [`trade-bot-hyperliquid-perp`](trade-bot-hyperliquid-perp/) | Hyperliquid perpetual decision from a market name and one technical-analysis type. Optional momentum, candlestick, and MACD crossover confirmation. Optional `keygen` selects the KeyGen. Omit it for the chat's preferred KeyGen. Optional `message` posts spot USDC, unrealised PnL, and each open, close, or rule update on that KeyGen's thread for dry-run and live. Backtest does not post. v1.3.3. |
| [`options-data-storage`](options-data-storage/) | Stores several underlyings in one run. The default venue is Derive. Rysk and Paradex are stored when they are named. Paradex stores BTC and ETH. The open book stays inside absolute delta 0.05 to 0.95 and 1 to 180 days, in `user_folder/data/databases/options.sqlite`. A named contract is kept outside those limits. A cron message calls the tool. v1.0.7. |
| [`options-charts`](options-charts/) | Draws payoff, smile, volatility surface, term structure, 25-delta, and open-interest charts from that database. Venues are Derive, Rysk, and Paradex. The plugin returns a checked figure document. v1.0.1. |
| [`options-mm-derive`](options-mm-derive/) | Derive options market maker. Two post-only limits per listed contract from a tested volatility surface, hedged with the same-currency perpetual. Default cron is 30 minutes, with at most 10 signatures a pass. Dry-run and backtest are paper. Live is unsigned. v1.1.1. |
| [`fetch-ohlcv-candles`](fetch-ohlcv-candles/) | Stores Hyperliquid, Derive, Arcus, GMX, and The Graph (Uniswap v4) candles listed in the skill YAML into `user_folder/data/databases/ohlcv.sqlite`. Each source has `enabled`. A cron message calls the tool. v1.0.0. |
| [`trade-bot-derive-analysis-options`](trade-bot-derive-analysis-options/) | Derive option spreads from one technical-analysis type. Several underlyings run in the order given, and each underlying can hold one entry per chart pattern. A side with an invalidation and a target becomes a bull call or a bear put. Chart patterns may open an iron condor, a long straddle, or a long strangle. The word `message` posts the subaccount balance and each open, close, or no-trade note on one KeyGen thread and to Telegram. The word `surface` prices the spread from the tested volatility surface. `target-range-percent` places the short strike along the entry-to-target range. v1.1.3. |
| [`trade-bot-derive-naked`](trade-bot-derive-naked/) | Long Derive call or put plus a perpetual hedge. The cron is every 30 minutes. Analysis runs when a new `analysis-period` candle closes. A bullish idea buys a call above the entry and shorts the perpetual. A bearish idea buys a put and goes long the perpetual. The target does not sell the option. `percent` covers the option and the perpetual. Backtest fills use the stored bid and ask. v1.0.1. |

## Install on a node

Copy a plugin directory to `user_folder/plugins/<plugin-name>/` on the node. In the node UI, open **AI Plugins**, review the permission card, and approve it before the entrypoint can run. The chat command is `/<plugin-name>`.

Leave `.trust.json`, `.mpa-state.json`, and `.position-state.json` on the node. Those files are local approval and position state, not part of the plugin source.
