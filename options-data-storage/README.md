# options-data-storage

Version **v1.0.7**.

A cron message, or a chat turn, calls one tool and appends Derive, Rysk, and Paradex option snapshots to a SQLite file in the user folder. A later backtest can price those snapshots with Black-76, a binomial tree, or Heston through `@continuumdao/quantlib`. Snapshots live in `user_folder/data/databases/options.sqlite`. The tool creates that directory and file when they are missing.

## What one call stores

One call stores every named token on the venues named in that call. `underlyings` is the list, such as `["ETH", "BTC"]` or `"ETH, BTC"`. The default venue is Derive. Pass `venues` as `rysk`, `paradex`, or `derive, rysk, paradex`, to store those venues. A venue that is not named is not read. Each Derive expiry becomes one document. Each Rysk token and chain becomes one document. Each Paradex underlying becomes one document. Documents from the same call share one timestamp. A failure on one token does not drop the others.

`derive`, `rysk`, and `paradex` still accept extra tokens and named contracts for that venue. Passing `rysk` names Rysk for those extra contracts. Passing `paradex` names Paradex for those extra contracts.

On Derive, each token stores every open expiry inside the expiry window, then keeps the strikes inside the delta band. On Rysk, each token stores inventory and the at-the-money price for the expiries inside that window. It then quotes the two put strikes just below that price and the two call strikes just above it.

A full Derive name such as `ETH-20261225-3000-C` is stored even when that contract sits outside the delta band or the expiry window. The other strikes on its expiry still have to pass both limits. A Rysk object with `underlying`, `strike`, `expiry`, and `isPut` is the same kind of exception, and it also requests one taker quote.

## Tool

The tool is `plugin_options_data_storage_store_options_data`.

| Argument | Default | Meaning |
|---|---|---|
| `underlyings` | none | Tokens stored on the named venues. `["ETH", "BTC"]` or `"ETH, BTC"`. |
| `venues` | `derive` | `derive`, `rysk`, `paradex`, or a list of those. A venue that is not named is not stored. |
| `derive` | none | Extra Derive tokens or names such as `ETH-20261225-3000-C`. |
| `rysk` | none | Extra Rysk tokens. A token quotes the two puts below the money and the two calls above it. A contract object quotes that strike. |
| `paradex` | none | Extra Paradex tokens or names such as `BTC-USD-1JAN27-30000-C`. BTC and ETH are the stored books. |
| `expiryStartDays` | `1` | Start of the expiry window, in days from now. `minDays` is the same argument. |
| `expiryDurationDays` | `179` | Length of that window, in days. The far edge is the start plus this duration. |
| `maxDelta` | `0.95` | Largest absolute delta kept on a Derive ladder. |
| `minDelta` | `0.05` | Smallest absolute delta kept on a Derive ladder. |
| `maxDays` | `180` | Far edge in days from now, used only when `expiryDurationDays` is omitted. |
| `spreads` | none | Spread definitions written onto the matching snapshot. |
| `pruneBefore` | none | Delete snapshots older than this unix time or UTC date `YYYY-MM-DD`. |
| `keygen` | preferred KeyGen | KeyGen id whose Ethereum address is the Rysk taker. Used only when a Rysk contract asks for a quote. |

`minDelta` and `maxDelta` must satisfy `0 <= minDelta <= maxDelta <= 1`. `expiryStartDays` and `expiryDurationDays` must be at least 0. A day is 86400 seconds. Omit an argument to keep its default. The default window starts 1 day from now and lasts 179 days, through 180 days from now.

The tool returns `file`, `limits`, `pruned`, `pruneBefore`, `documents`, and `errors`. Each entry in `documents` has `venue`, `underlying`, `ts`, `tickerCount`, `spreadCount`, and `requested`. `errors` lists a ladder that could not be read, a named contract the venue did not list, or a quote that did not return a price. A failed expiry does not drop the expiries that succeeded. The call throws when it stored nothing and `pruneBefore` was omitted.

## Derive

A currency is two to twelve letters or digits, such as `ETH` or `BTC`. The tool lists open instruments, keeps expiries inside the day window, and requests the full strike ladder for each of those expiries. Expiries outside the window are not requested. That is the cut that keeps an `ETH` run from pulling every dated listing.

On each ladder it then drops strikes whose absolute delta is outside `minDelta` and `maxDelta`. Calls and puts share one band. A row with no delta stays, so a missing Greek does not delete the quote. A named instrument stays even when its delta or its expiry is outside the limits.

Each stored ticker keeps:

| Field | Source |
|---|---|
| `instrumentName`, `type`, `strike`, `expiry`, `time` | Instrument. `time` is the year fraction from the snapshot. |
| `bid`, `ask`, `mark`, `bidAskWidth` | Best bid, best ask, and mark. Width is ask minus bid. |
| `iv`, `bidIv`, `askIv` | Mark, bid, and ask implied vol. |
| `delta`, `gamma`, `theta`, `vega`, `rho` | Derive `option_pricing`. |
| `index`, `forward` | Index and forward when Derive publishes them. |
| `openInterest`, `volume` | Derive `stats.oi` and `stats.v`, stored as numbers when present. A missing value is omitted. Rysk quotes have no open interest. Older snapshots stay valid without the field. |

Heston in `@continuumdao/quantlib` needs at least five strikes on an expiry with a finite mark implied vol, a positive index, and a future expiry. The default band is wide enough for that smile on a normal expiry. An expiry that the band thins below five strikes is still stored. A later fit falls back to Black-76 for that expiry.

## Rysk

`ETH` stores the listed strikes and expiries inside the day window, plus the at-the-money price. For each of those expiries it quotes the two higher put strikes just below that price and the two lower call strikes just above it, and stores the book delta with each quote. Rysk publishes the book as expiry to strikes, with a delta and an index on each listed combination. The stored inventory is strike to expiries. The delta band does not filter Rysk. Each quote becomes one ticker.

A quote object looks like this:

```json
{ "underlying": "ETH", "strike": 3000, "expiry": 1767225600, "isPut": false, "quantity": "1", "chainId": 1 }
```

`quantity` defaults to `"1"`. `chainId` defaults to `1`. `expiry` is unix seconds. `isPut` may be omitted when `type` is `put` or `call`.

Each quote is one taker RFQ, with the taker selling (`isTakerBuy` false). A named token asks for those four premiums on every expiry in the window. The address is the preferred KeyGen, or the KeyGen passed as `keygen`. When that address is missing, or the asset is not listed on the chain, the inventory is still stored and the error says the quote was skipped.

An integer quote price is treated as strike-asset units with 6 decimals, which is USDT on Ethereum and USDT0 on HyperEVM. `"3500000"` is stored as mark `3.5`. A price that already contains a decimal point is stored as that number. The mark is the premium. The ticker delta is the book delta for that strike. `iv` and the other Greeks stay null. A later run can price it with a Derive Heston fit for the same underlying, or with Black-76 and a supplied vol.

A named Rysk expiry outside the window stays in the stored inventory, together with the expiries that passed the window.

## Paradex

`BTC` and `ETH` store every listed option for that currency whose expiry is inside the day window, then keep the strikes inside the delta band. A full name such as `BTC-USD-1JAN27-30000-C` is stored even when that contract sits outside the delta band or the expiry window. The other strikes on its expiry still have to pass both limits.

The tool reads the public Paradex markets list and the `market=ALL` summary. It does not import the Paradex library, and it does not sign. A JWT is not required.

Each stored ticker keeps bid, ask, mark, mark implied vol, delta, gamma, theta, vega, rho, underlying price, open interest, and volume. An empty bid or ask stays empty. Paradex does not publish bid implied vol or ask implied vol. The underlying price is stored as the index and the forward.

## Spreads

`spreads` is optional. Each definition has `name` and `legs`. A leg has `instrumentName`, or `type`, `strike`, and `expiry`, plus `size`. Positive size is long. The long leg is bought at the ask and sold at the bid. The short leg is sold at the bid and bought at the ask.

Optional `venue` (`derive` or `rysk`) and `underlying` choose which snapshot receives the definition. Without them, the definition is applied to every snapshot in the call. A missing leg is named on the spread, and `netMark`, `netBid`, and `netAsk` are null. When every leg is priced, the snapshot stores `netMark`, `netBid`, `netAsk`, `netBidAskWidth`, and the net delta, gamma, theta, and vega.

## Database

SQLite, through Node `node:sqlite`. The file is `user_folder/data/databases/options.sqlite`.

The table is `option_snapshots`:

| Column | Meaning |
|---|---|
| `id` | Row id. Load order is `ts`, then `id`. |
| `ts` | Snapshot time, unix seconds. |
| `venue` | `derive`, `rysk`, or `paradex`. |
| `underlying` | Currency, stored in upper case. |
| `document` | The snapshot JSON. |

An index on `(venue, underlying, ts)` matches the quantlib load query `load({ venue, underlying, from, to })`. `from` and `to` are optional unix seconds.

The JSON document is the object `buildSnapshot` returns, plus `requested` and `limits`.

A Derive document has `ts`, `venue`, `underlying`, `tickers`, `spreads`, `requested`, and `limits`. `requested` is the instrument names that were named, or the currency when the expiry came from a bare `ETH`.

A Rysk document also has `spot` and `inventory`. `inventory` is the filtered strike and expiry map. `tickers` are the quotes. `requested` starts with the currency when the book was asked for, then one object per named contract.

A Paradex document has `ts`, `venue`, `underlying`, `tickers`, `spreads`, `requested`, and `limits`. One document holds every kept expiry for that underlying.

`limits` on every document is `{ minDelta, maxDelta, minDays, durationDays, maxDays }` for the call that wrote it. `minDays` is the start. `durationDays` is the length. `maxDays` is the far edge.

`pruneBefore` deletes rows whose `ts` is older than the cutoff, for every venue and underlying. A unix time is seconds. `YYYY-MM-DD` is UTC midnight at the start of that day, and a UTC instant such as `2026-01-01T00:00:00Z` is that second. The row at the cutoff stays. The delete runs before this call's snapshots are written, so the new rows stay even when the cutoff is later than now. When any row is removed, the file is compacted so the disk space comes back. `pruned` is the number of rows removed. Omit `pruneBefore` and nothing is deleted. A call that only passes `pruneBefore` does not read a venue.

A later backtest reads the documents and passes them to `replaySnapshots`. Replay buys at the ask and sells at the bid. Rysk quotes have a mark and no bid or ask, so a replay that needs a two-sided market should use the Derive documents.

## Cron

A node cron job is a scheduled agent message. This plugin does not register the schedule. The message loads the skill once, then calls `plugin_options_data_storage_store_options_data` once. That is the name the node registers. Hyphens in the plugin name are underscores in the tool name. The tool is added to the list when the skill loads. It is not in the Continuum catalog, so a search there will not find it. Do not call `agent_load_skill` a second time. The host ends the turn when the same tool call is repeated, and the storage call never runs.

Derive books are read from the public Derive API. The plugin does not import the Derive library. That library loads `viem/accounts`, and the plugin host rejects the import before the storage tool can be registered. Rysk is imported only when the call names that venue.

Names written after `derive` go in `derive`. Names written after `rysk` go in `rysk`. Names written after `paradex` go in `paradex`. Pass `venues` as `derive, rysk, paradex`. Leave those names out of `underlyings`. A token in `underlyings` is stored on every named venue.

This stores Derive `ETH`, `BTC`, `US100`, `US500`, and `VVV`, Rysk `ETH` and `BTC`, and Paradex `ETH` and `BTC`, at minute 45 of every hour. The schedule expression is `45 * * * *` in UTC. Rysk lists `ETH` and `BTC`. `WBTC` and `WETH` are not Rysk books. Bid, ask, mark, and width are already stored on every Derive and Paradex ticker, so this call does not pass `spreads`. Naming `ETH` and `BTC` is enough. Each Rysk expiry is quoted as the two puts just below the at-the-money price and the two calls just above it. The expiry window and `maxDelta` stay at their defaults.

```text
Call plugin_options_data_storage_store_options_data once with venues ["derive", "rysk", "paradex"], derive ["ETH", "BTC", "US100", "US500", "VVV"], rysk ["ETH", "BTC"], and paradex ["ETH", "BTC"].
```

Store ETH and BTC on Derive, the default venue, and drop snapshots from before 1 January 2026:

```text
Call plugin_options_data_storage_store_options_data with underlyings ETH, BTC and pruneBefore 2026-01-01.
```

Store a tighter near-dated book, and one far Derive contract that would otherwise be outside the window:

```text
Call plugin_options_data_storage_store_options_data with derive ETH and ETH-20271225-3000-C, expiryStartDays 7, expiryDurationDays 53, minDelta 0.1, maxDelta 0.9.
```

Add a Rysk quote only when a live premium on every run is intended:

```text
Call plugin_options_data_storage_store_options_data with rysk {"underlying":"ETH","strike":3000,"expiry":1767225600,"isPut":false,"quantity":"1"}.
```

## Layout

```text
options-data-storage/
  mpa-plugin.json
  extension/index.js        tool registration
  extension/capture.js      venue reads, limits, snapshot build
  extension/derivePublic.js public Derive reads
  extension/paradexPublic.js public Paradex reads
  extension/sqliteStore.js  create, append, load
  extension/userFolder.js   user folder from the installed path
  skills/options-data-storage/SKILL.md
  prompts/options-data-storage.md
  test/store.test.js
```

The installed entrypoint is `user_folder/plugins/options-data-storage/extension/index.js`. The user folder is the directory that contains `plugins`.

## Tests

From this directory:

```text
npm test
```

The tests create a temporary user folder, append a Derive ladder with Greeks and a call vertical, append Rysk quotes for a listed book, append Paradex BTC and ETH tickers, and check that a bare `ETH` drops expiries and deltas outside the defaults while a named contract outside the window is kept. They do not call Derive, Rysk, Paradex, or Mongo. The test file imports `@continuumdao/quantlib` from `lib/quantlib` in this repository. The entrypoint imports the published package.
