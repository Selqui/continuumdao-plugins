---
name: fetch-ohlcv-candles
description: Store Hyperliquid, Derive, Paradex, Arcus, GMX, and The Graph (Uniswap v4) candles in the user-folder SQLite file. Load before the fetch-ohlcv-candles cron or a request to refresh that candle history.
---

# fetch-ohlcv-candles

The tool is `plugin_fetch_ohlcv_candles_fetch_ohlcv_candles`. Loading this skill puts that name on the tool list. Call it next, once. It is not a Continuum catalog tool, so do not search the catalog and do not activate a tool group. If this skill is already in the turn, do not call `agent_load_skill` again. A second identical load ends the turn before the tool runs.

One call reads `skills/fetch-ohlcv-candles/ohlcv-sources.yaml` in this plugin and writes `user_folder/data/databases/ohlcv.sqlite`. The tool creates that file when it is missing. Edit the YAML to choose markets, intervals, `maxCandles`, and `maxLookbackDays`. Set `enabled: false` on a source to leave it out of the sync. A missing `enabled` stays on. A number above the venue cap is clamped. Arcus has no day cap unless `maxLookbackDays` is set. `pauseSeconds` on a source waits that many seconds between its venue requests. The shipped Arcus value is 1. `the-graph` stores Uniswap v4 pool candles from The Graph. `THE_GRAPH_API_KEY` in agent Variables raises that gateway's rate limit.

The call refreshes each series from the last stored bar through now, then fills one slice of the oldest gap that a later fetch can still reach. A short venue response is stored. The missing bars stay in `gaps`. An expired gap is older than `maxLookbackDays` and is not requested. GMX only returns its latest bars, so `maxLookbackDays` stays at 5, the span of 500 fifteen-minute candles.

A failed fetch does not stop the run. The tool records it under `failures` with the source and the reason, then syncs the other sources. A missing API key, an auth error, or a venue that does not answer is recorded once for that source, and its remaining series are not requested again in this run. Tell the user each failure. Do not retry those sources on this turn.

This plugin does not read or write the node database. It does not sign. Do not call `ctm_hyperliquid_fetch_ohlcv`, `ctm_derive_fetch_ohlcv`, `ctm_paradex_fetch_ohlcv`, `ctm_arcus_fetch_ohlcv`, `ctm_gmx_fetch_ohlcv`, or `ctm_uniswap_v4_fetch_ohlcv` on this turn.

## Cron

A node cron job is a scheduled message. Call `plugin_fetch_ohlcv_candles_fetch_ohlcv_candles` once. Load this skill once, then call the tool. Do not call `agent_load_skill` a second time. Do not spawn a sub-agent.

The final message reports every `failures` entry: source and reason. Then list fillable gaps still waiting, with series, start, end, and missing bars. Name any expired holes the tool left alone. Name any source that was left off. If every enabled series is current and there is no fillable gap and no failure, say that the candle database is up to date.
