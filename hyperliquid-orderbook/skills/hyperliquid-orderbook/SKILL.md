---
name: hyperliquid-orderbook
description: Refresh the public Hyperliquid take-profit book for the highest day-volume wallets. Load before the cron refresh. Does not sign.
---

# hyperliquid-orderbook

One tool, `refresh_orderbook`. The agent calls it as `plugin_hyperliquid_orderbook_refresh_orderbook`.

The wide stop is the trade desk setting. Read `/app/agent_llm_config/trade-desk.yaml` and pass `invalidationOffsetMode` and `invalidationOffsetPct`. Do not invent them. Do not pass a separate `startAtrPct`.

Pass `sinceLastCandle` true when this task names since-last-candle. Omit it otherwise. An omitted switch does not set a time limit. When it is set, the book keeps a take-profit only if it was placed since the last 30-minute candle closed.

Pass `recentOrderFactor` when this task names a recent-order-factor. Do not invent it. Omit it when the task does not name one. An omitted factor sets no distance limit. A set factor keeps a target only when its distance from the last closed candle is at most `recentOrderFactor` times the trade desk ATR stop. The ATR is 14 bars of that candle. Pass `interval` only when the pattern chart is not 30m.

When `invalidationOffsetMode` is `atr` and `invalidationOffsetPct` is above 5, the tool stores that percent on the book and refreshes it. When the desk stop is 5 percent of one ATR or less, or the mode is not `atr`, the tool does not call Hyperliquid and does not replace the book. It posts that note to the preferred KeyGen, titled `Hyperliquid order book`, and sends the same text to Telegram.

`topWalletsToCheck` is the top-wallets-to-check argument. Omit it and the tool checks the 50 wallets with the highest day volume. Pass it when this task names a different count. Do not invent another number.

The tool reads each chosen master position and every sub-account. Take-profit orders are read for accounts that hold a perp. When more than 100 of those accounts hold a perp, it reads the 100 with the largest position notional and still writes the book. Say how many smaller accounts were left unread when `orderReadsSkipped` is set. No qualifying take-profit is still a success and writes a fresh book. Fewer than 50 answers leaves the previous book in place. When fewer than 50 wallets are requested, every one of them must answer.

This plugin does not open or close a position. The pattern bot reads the book only when `stop-by-book` is on and the trade desk ATR stop is above 5 percent.
