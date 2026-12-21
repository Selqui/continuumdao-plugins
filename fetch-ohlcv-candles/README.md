# fetch-ohlcv-candles

Version **v1.0.0**.

A cron message, or a chat turn, calls one tool and stores Hyperliquid, Derive, Paradex, Arcus, GMX, and The Graph (Uniswap v4) candles in `user_folder/data/databases/ohlcv.sqlite`. Markets, intervals, `maxCandles`, `maxLookbackDays`, and `enabled` are set in `skills/fetch-ohlcv-candles/ohlcv-sources.yaml`. The tool creates the database when it is missing. It does not sign.

Chart and agent candle fetches use that file when it exists. They ask the venue only for the missing tail and one fillable gap. If the file is absent, those fetches behave as they do today and do not create it. Copying the file to the same path on another node makes those reads work there. The destination needs a node library that includes the read path (`@continuumdao/ctm-mpc-defi` 0.2.77 or newer). The plugin is only required to keep filling the file.

## Install

Copy this directory to `user_folder/plugins/fetch-ohlcv-candles/` on the node. In the node UI, open **AI Plugins**, review the permission card, and approve it before the entrypoint can run. The chat command is `/fetch-ohlcv-candles`.

The entrypoint must stay at `plugins/fetch-ohlcv-candles/extension/index.js`. That path is how the plugin finds the user folder when `MPC_AUTH_USER_FOLDER` is unset. The node sets that variable when it runs the plugin.

Permissions are `net:https` and `user_folder:write`. The plugin loads six DeFi modules: Hyperliquid, Derive, Paradex, Arcus, GMX, and Uniswap v4. It does not read or write the node database.

## Tool

The tool registered by the plugin is `fetch_ohlcv_candles`. The agent calls it as `plugin_fetch_ohlcv_candles_fetch_ohlcv_candles`. It takes no arguments. One call reads the skill YAML and syncs every enabled series.

Load the skill `fetch-ohlcv-candles` once, then call the tool once. If the skill is already in the turn, do not call `agent_load_skill` again. A second identical load ends the turn before the tool runs. Do not call `ctm_hyperliquid_fetch_ohlcv`, `ctm_derive_fetch_ohlcv`, `ctm_paradex_fetch_ohlcv`, `ctm_arcus_fetch_ohlcv`, `ctm_gmx_fetch_ohlcv`, `ctm_uniswap_v4_fetch_ohlcv`, `load_defi_protocol`, or `agent_load_mcp_server` on that turn. Do not spawn a sub-agent. Do not sign.

The call returns:

| Field | Meaning |
|---|---|
| `file` | `data/databases/ohlcv.sqlite`, relative to the user folder. |
| `series` | Number of series this run attempted, including ones skipped after a source-wide failure. |
| `disabled` | Sources left out because `enabled` is `false`. |
| `failures` | Groups of `{ source, reason, series }`. One reason is listed once, with every series it covered. |
| `results` | One row per series: `series`, `ok`, and either `pages` plus `gaps`, or `reason`. |
| `gaps` | Fillable and expired holes, each tagged with its series label. |

A series label is `source market interval`, such as `hyperliquid ETH 1h`.

## What one call does

For each enabled series the tool clamps the YAML limits to the venue cap, then:

1. Refreshes from the last stored bar through now, in chunks of at most `maxCandles`.
2. Requests one slice of the oldest gap that a later fetch can still fill. That slice is at most `maxCandles` bars long.
3. Stops a cold series (no stored bars yet) at the lookback floor, an empty body, a page that does not move the earliest bar, or eight pages.

A short venue response is kept. Only the bars that came back are written. The request is not treated as complete, so the leftover bars stay in `gaps`. An empty body stores nothing and is not retried in the same run. The forming candle is stored and replaced on the next refresh.

A gap older than `maxLookbackDays` is expired. It is reported and not requested. The open tail after the last stored bar is not a gap. It is the refresh. When a source has no day cap, a cold or short history gets one leading slice of `maxCandles` bars immediately before the first stored bar, so the next run can keep walking backward. An empty response leaves that slice as a gap.

A failed fetch does not stop the run. The tool records it under `failures` and continues with the other sources. A missing API key, an auth error, HTTP 401, 403, or 429, a rate limit, or a venue that does not answer (connection refused, DNS, timeout, reset, or HTTP 502, 503, or 504) is recorded once for that source. Later series on that source are not requested again in this run. A single bad market, such as an unknown GMX symbol, does not skip the next market on that source. Tell the user each failure. Do not retry those sources on this turn.

## YAML

Edit `skills/fetch-ohlcv-candles/ohlcv-sources.yaml`. The parser accepts maps, dash list items, inline `[a, b]` lists, numbers, `true`, `false`, and `#` comments. GMX symbols that contain brackets are plain text. They are not lists, because they do not start with `[`.

`enabled: false` skips that source after it is recognised. A missing `enabled` stays on. A number above the venue cap is clamped down. Omitting `maxCandles` uses the hard cap. For Hyperliquid, Derive, and The Graph, omitting `maxLookbackDays` uses the hard day cap. For Arcus and GMX the hard cap has no day limit, so omitting `maxLookbackDays` leaves it unset, and a positive value only shortens the walk.

`pauseSeconds` waits that many seconds between venue requests for that source, including the pages inside one series. The first request is immediate. Omitting it, or setting `0`, does not wait. The shipped Arcus value is `1`, so a cold backfill of eight pages stays under the Arcus rate limit.

The YAML key `uniswap-v4` is stored as the source id `the-graph`. The shipped file uses `the-graph`.

The shipped file is all six sources on: Hyperliquid ETH and BTC, Derive ETH and BTC perps, Paradex ETH and BTC perps, Arcus ETH and BTC, GMX ETH and BTC, and two Uniswap v4 Ethereum pools. That is 80 series.

### Venue caps and shipped settings

| Source | Hard cap | Shipped YAML | Intervals the parser accepts |
|---|---|---|---|
| `hyperliquid` | 3000 bars, 3001 days | 3000 / 3001. ETH, BTC. `15m` `30m` `1h` `4h` `8h` `1d` `1w` `1M` | `1m` `3m` `5m` `15m` `30m` `1h` `2h` `4h` `8h` `12h` `1d` `3d` `1w` `1M` |
| `derive` | 3000 bars, 3001 days | 3000 / 3001. ETH-PERP, BTC-PERP. `15m` `30m` `1h` `4h` `1d` `1w` | `1m` `5m` `15m` `30m` `1h` `4h` `1d` `1w` |
| `paradex` | 3000 bars, 3001 days | 3000 / 3001. ETH-USD-PERP, BTC-USD-PERP. `15m` `30m` `1h` `4h` `1d` `1w` | `1m` `3m` `5m` `15m` `30m` `1h` `4h` `1d` `1w` |
| `arcus` | 1500 bars, no day cap | 1500, no `maxLookbackDays`, `pauseSeconds: 1`. ETH, BTC. `15m` `30m` `1h` `4h` `8h` `1d` `1w` | `1m` `3m` `5m` `15m` `30m` `1h` `2h` `4h` `8h` `12h` `1d` `3d` `1w` |
| `gmx` | last 500 bars, no day cap | 500 bars and 5 days, so a 15-minute series does not ask for history GMX cannot return. `15m` `1h` `4h` `1d` `1w` | `1m` `5m` `15m` `1h` `4h` `1d` `1w` `1M` |
| `the-graph` | 3000 bars, 3001 days | 3000 / 3001. Ethereum `eth-usdc-0-3` and `eth-wbtc-0-3`. `15m` `30m` `1h` `4h` `8h` `1d` `1w` `1M` | `1m` `5m` `15m` `30m` `1h` `2h` `4h` `6h` `8h` `12h` `1d` `2d` `3d` `1w` `1M` |

One Arcus call of 1500 bars is about 15 days at `15m` and about 62 days at `1h`. The cron keeps walking back while each chunk returns bars and moves the earliest open time.

### Markets

Each market is one list item. `chainId` on the market overrides `chainId` on the source. When both are omitted, the defaults are Hyperliquid `999`, Derive `1`, Paradex `1`, Arcus `4663`, GMX `42161`, and The Graph `1`.

| Source | YAML fields | Stored `market` |
|---|---|---|
| Hyperliquid | `coin`, optional `dex` | The full coin. A builder perp is `coin: xyz:NVDA` with no `dex` field. `dex` is only for a bare coin, and it is not applied again when `coin` already contains `:`. |
| Derive | `marketKind` (`perp`, `option`, or `index`) and `currency` or `instrumentName` | `perp:ETH-PERP` for `currency: ETH` and `marketKind: perp`. A full `instrumentName` is used as given. |
| Paradex | `coin` or `market` | `perp:ETH-USD-PERP` when `coin` is `ETH`. A full `market` such as `BTC-USD-PERP` is kept. |
| Arcus | `coin` | `perp:ETH-USD` when `coin` is `ETH`. A coin that already contains `-` is kept. |
| GMX | `symbol` | The full API symbol. The shipped names are `ETH/USD [ETH-USDC]` and `BTC/USD [WBTC.b-USDC]`. |
| The Graph | `poolPreset`, optional `quoteToken` | `preset:eth-usdc-0-3`. A `quoteToken` other than `token0` is appended, as `preset:<poolPreset>:<quote>`. |

An unknown source or an interval that source does not list throws before any venue call.

### The Graph

Uniswap v4 pool candles are fetched through The Graph and stored under the source id `the-graph`. The gateway answers 403 until `THE_GRAPH_API_KEY` is set in agent Variables. The plugin host passes that value into `uniswapV4FetchOhlcvCandlesFromVenue`. The plugin never sees it. A missing key or a rate limit is a source-wide failure: both shipped pools are listed once, and Hyperliquid, Derive, Arcus, and GMX still run. Sub-hour candles are built from swaps, and each swap row is read through `sqrtPriceX96`. Hourly and daily candles use `PoolHourData` and `PoolDayData`.

## Database

The file is `user_folder/data/databases/ohlcv.sqlite`. One table, `candles`:

| Column | Meaning |
|---|---|
| `source` | `hyperliquid`, `derive`, `paradex`, `arcus`, `gmx`, or `the-graph`. |
| `chain_id` | Chain id used for that series. |
| `market` | Market key from the table above. |
| `interval` | Candle size, such as `1h`. |
| `open_time_ms` | Bar open, unix milliseconds. |
| `open`, `high`, `low`, `close` | Prices, stored as text. |
| `volume` | Volume as text. GMX candles have no volume, so this is empty. |

The primary key is `(source, chain_id, market, interval, open_time_ms)`. A later write of the same bar replaces it, which is how the forming candle is updated. The file uses the default journal mode, so a copy of this one file is complete after a clean close. Copy it while a sync is not mid-write. There is no node identity in the file.

Chart fetches and the public DeFi candle functions do not create this file. They only read and extend it when it is already there. The plugin is what creates it.

Each run puts `data/databases` in the user folder's group, mode `2770`, and `ohlcv.sqlite` mode `660`. SQLite creates the file as `0644`, so the mode is set after the file exists. The node app runs as `nextjs` and is in that group, so its chart fetch can write the tail and the journal. A journal, WAL, or shared-memory file left beside the database is given the same mode.

## Cron

The catalog job `fetch-ohlcv-candles` is shipped **disabled**, with Telegram notify off, on `*/15 * * * *` in UTC. Turn it on from the node after the plugin is approved and the YAML lists the series you want. Each run is one skill load and one tool call. The final message should report failures, then fillable gaps (series, start, end, missing bars), then expired holes, then sources left off. If every enabled series is current and there is no fillable gap and no failure, it says the candle database is up to date.

## Tests

From this directory:

```bash
npm test
```

That runs the YAML expansion checks and the failure-policy checks. Venue limits, cache hits, partial responses, and expired gaps are covered in `@continuumdao/ctm-mpc-defi`.
