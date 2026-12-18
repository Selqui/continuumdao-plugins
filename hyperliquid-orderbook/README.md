# hyperliquid-orderbook

Refreshes a local book of take-profit targets for the top 100 Hyperliquid wallets by day volume.

`refresh_orderbook` takes `invalidationOffsetMode` and `invalidationOffsetPct` from `trade-desk.yaml`. When that stop is ATR and above 5 percent of one ATR, a finished run writes `.counterparty-book.json`. At 5 percent or less, the tool does not refresh and posts that note to KeyGen and Telegram. The pattern bot reads the file only when `stop-by-book` is on.
