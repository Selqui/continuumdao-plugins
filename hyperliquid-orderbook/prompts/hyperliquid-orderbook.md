---
description: Refresh the Hyperliquid counterparty take-profit book
argument-hint:
---

Load the `hyperliquid-orderbook` skill, then call `plugin_hyperliquid_orderbook_refresh_orderbook` once.

Before the call, read `/app/agent_llm_config/trade-desk.yaml` with one grep: `grep -E '^[ \t]*[A-Za-z][A-Za-z0-9]*:' /app/agent_llm_config/trade-desk.yaml`. Pass `invalidationOffsetMode` and `invalidationOffsetPct` from the universal lines. `topWalletsToCheck` defaults to 50. Pass it when this task names a different top-wallets-to-check. Do not invent another number. Pass `sinceLastCandle` true when this task names since-last-candle. Omit it otherwise. An omitted switch does not set a time limit. Pass `recentOrderFactor` when this task names a recent-order-factor. Omit it when the task does not. An omitted factor sets no distance limit. Do not pass a separate wide-stop number. Do not invent those values. Omit a key the grep does not print.

Do not sign. Do not call the pattern bot. When the tool skips, quote its note. That note is already sent to the preferred KeyGen and to Telegram. When it writes the book, say how many wallets answered and the ATR percent it stored. If it does not write and it did not skip, quote the error.
