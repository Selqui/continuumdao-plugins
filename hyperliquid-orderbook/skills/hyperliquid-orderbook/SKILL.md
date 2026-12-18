---
name: hyperliquid-orderbook
description: Refresh the public Hyperliquid take-profit book for the top 100 wallets by day volume. Load before the cron refresh. Does not sign.
---

# hyperliquid-orderbook

One tool, `refresh_orderbook`. The agent calls it as `plugin_hyperliquid_orderbook_refresh_orderbook`.

The wide stop is the trade desk setting. Read `/app/agent_llm_config/trade-desk.yaml` and pass `invalidationOffsetMode` and `invalidationOffsetPct`. Do not invent them. Do not pass a separate `startAtrPct`.

When `invalidationOffsetMode` is `atr` and `invalidationOffsetPct` is above 5, the tool stores that percent on the book and refreshes it. When the desk stop is 5 percent of one ATR or less, or the mode is not `atr`, the tool does not call Hyperliquid and does not replace the book. It posts that note to the preferred KeyGen, titled `Hyperliquid order book`, and sends the same text to Telegram.

The tool keeps the 100 wallets with the highest day volume. It reads each master position and every sub-account. Take-profit orders are read for accounts that hold a perp. When more than 100 of those accounts hold a perp, it reads the 100 with the largest position notional and still writes the book. Say how many smaller accounts were left unread when `orderReadsSkipped` is set. No take-profit orders is still a success and writes a fresh book. Fewer than 50 answers leaves the previous book in place.

This plugin does not open or close a position. The pattern bot reads the book only when `stop-by-book` is on and the trade desk ATR stop is above 5 percent.
