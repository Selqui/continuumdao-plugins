---
name: options-data-storage
description: Store Derive, Rysk, and Paradex option snapshots, including Greeks, implied vol, bid-ask width, and optional spreads, in the user-folder SQLite file. Load before a cron run or a request to capture option data for a later model.
---

# options-data-storage

The tool is `plugin_options_data_storage_store_options_data`. Loading this skill puts that name on the tool list. Call it next, once. It is not a Continuum catalog tool, so do not search the catalog and do not activate a tool group. If this skill is already in the turn, do not call `agent_load_skill` again. A second identical load ends the turn before the storage tool runs. Do not invent a snapshot.

One call stores several tokens on the venues named in that call. Pass `underlyings` as `ETH, BTC` or a list. The default venue is Derive. Pass `venues` as `rysk`, `paradex`, or `derive, rysk, paradex`, to store those venues. A venue that is not named is not read. Extra names still go in `derive`, `rysk`, and `paradex`. Each Derive expiry is one document. Each Rysk token is one document. Each Paradex underlying is one document. The file is `user_folder/data/databases/options.sqlite`. The tool creates that directory and file when they are missing.

This plugin does not read or write the node database. It does not sign.

## Derive

`ETH` stores every open expiry for that currency. `ETH-20261225-3000-C` stores that contract, and the rest of its expiry ladder. A later Heston fit needs at least five strikes with a finite mark implied vol, a positive index, and a future expiry.

Each ticker keeps bid, ask, mark, mark implied vol, bid implied vol, ask implied vol, delta, gamma, theta, vega, rho, index, strike, expiry, and type. Bid-ask width is stored on every ticker. Derive open interest and volume are stored on the ticker when the venue publishes them. They are optional. Rysk quotes do not have open interest.

## Limits

These are arguments. Omit one to keep its default:

- `expiryStartDays` is the start of the expiry window, in days from now. Default 1. `minDays` is the same argument.
- `expiryDurationDays` is the length of that window, in days. Default 179, so the window runs through 180 days from now. `maxDays` is the far edge, used only when the duration is omitted.
- `maxDelta` is the largest absolute delta kept on Derive and Paradex. Default 0.95. `minDelta` is the smallest. Default 0.05. A Derive or Paradex row with no delta stays. Rysk has no delta, so this band does not filter Rysk.

A named Derive or Paradex instrument, and a named Rysk strike and expiry, are stored even when they sit outside the band or the window. The other strikes on that expiry still have to pass the limits.

## Paradex

`BTC` and `ETH` store the listed Paradex option book for that currency. `BTC-USD-1JAN27-30000-C` stores that contract, and the rest of its expiry that still passes the limits. The public Paradex API supplies bid, ask, mark, mark implied vol, delta, gamma, theta, vega, rho, underlying price, open interest, and volume. An empty bid or ask is stored as empty. The capture does not sign and does not need a JWT.

`pruneBefore` deletes snapshots older than a unix time in seconds or a UTC date `YYYY-MM-DD`. It applies to every venue and underlying, runs before the new rows are written, and compacts the file when a row is removed. The cutoff row stays. A call that only passes `pruneBefore` does not read a venue.

## Rysk

`ETH` stores inventory and the at-the-money price. For each expiry inside the window it quotes the two put strikes just below that price and the two call strikes just above it, and stores the book delta with the premium. The taker sells. `quantity` is 1. `chainId` defaults to 1. A contract with `underlying`, `strike`, `expiry` in unix seconds, and `isPut` quotes that contract as well. Inventory is still stored when a quote is missing.

Rysk publishes a delta on each listed strike and no implied vol. The quote premium is the mark. A later run can price it with a Derive Heston fit for the same underlying, or with Black-76 and a supplied vol.

`keygen` is the KeyGen id whose address is the taker. Omit it to use the preferred KeyGen.

## Spreads

`spreads` is optional. Each definition has `name` and `legs`. A leg has `instrumentName`, or `type`, `strike`, and `expiry`, plus `size`. Positive size is long. Optional `venue` and `underlying` choose which snapshot receives that definition. A missing leg is named and the net prices stay empty.

## Cron

A node cron job is a scheduled message. Call `plugin_options_data_storage_store_options_data` once. Load this skill once, then call the tool. Do not call `agent_load_skill` a second time. Do not search the Continuum catalog for the tool. Do not fetch candles. Do not spawn a sub-agent. Do not submit a trade. Ignore a trade-consensus gate on this turn.

Names after `derive` go in `derive`. Names after `rysk` go in `rysk`. Names after `paradex` go in `paradex`. Pass `venues` as `derive, rysk, paradex`. Do not also put those names in `underlyings`.

Hourly example, schedule `45 * * * *` UTC. Derive `ETH`, `BTC`, `US100`, `US500`, `VVV`. Rysk `ETH`, `BTC`. Paradex `ETH`, `BTC`. Rysk does not list `WBTC` or `WETH`. Do not pass `spreads`. Do not name a Rysk strike. Leave `expiryStartDays`, `expiryDurationDays`, and `maxDelta` at their defaults.

```text
Call plugin_options_data_storage_store_options_data once with venues ["derive", "rysk", "paradex"], derive ["ETH", "BTC", "US100", "US500", "VVV"], rysk ["ETH", "BTC"], and paradex ["ETH", "BTC"].
```

Pass `expiryStartDays`, `expiryDurationDays`, and `maxDelta` when the window or the delta band should change. A Rysk token already quotes the strikes next to the at-the-money price. Add a strike and expiry only for a contract outside that set.
