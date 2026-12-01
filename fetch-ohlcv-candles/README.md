# fetch-ohlcv-candles

A cron message, or a chat turn, calls one tool and appends Hyperliquid, Derive, Arcus, GMX, and The Graph (Uniswap v4 pools) candles to `user_folder/data/databases/ohlcv.sqlite`. Markets, intervals, `maxCandles`, `maxLookbackDays`, and `enabled` are set in `skills/fetch-ohlcv-candles/ohlcv-sources.yaml`. `enabled: false` skips that source.

The tool creates the database when it is missing. Each run refreshes stored series through the present, then fills one venue-sized slice of the oldest gap that is still inside the source limit. A short response is stored. Bars the venue did not return stay in the gap list. A gap older than `maxLookbackDays` is reported and not requested. Arcus has no day cap unless the YAML sets one.

Chart and agent fetches read this file when it exists and call the venue only for the missing tail. If the file is absent, those fetches behave as they do today and do not create it.
