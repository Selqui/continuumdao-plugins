---
name: options-data-storage
description: Store Derive and Rysk option snapshots, including Greeks, implied vol, bid-ask width, and optional spreads, in the user-folder SQLite file. Load before a cron run or a request to capture option data for a later model.
---

# options-data-storage

The tool is `plugin_options-data-storage_store_options_data`. If it is missing, say the entrypoint is installed but not approved. Do not invent a snapshot.

One call stores several tokens on the venues named in that call. Pass `underlyings` as `ETH, BTC` or a list. The default venue is Derive. Pass `venues` as `rysk`, or `derive, rysk`, to store those venues. A venue that is not named is not read. Extra names still go in `derive` and `rysk`. Each Derive expiry is one document. Each Rysk token is one document. The file is `user_folder/data/databases/options.sqlite`. The tool creates that directory and file when they are missing.

This plugin does not read or write the node database. It does not sign.

## Derive

`ETH` stores every open expiry for that currency. `ETH-20261225-3000-C` stores that contract, and the rest of its expiry ladder. A later Heston fit needs at least five strikes with a finite mark implied vol, a positive index, and a future expiry.

Each ticker keeps bid, ask, mark, mark implied vol, bid implied vol, ask implied vol, delta, gamma, theta, vega, rho, index, strike, expiry, and type. Bid-ask width is stored on every ticker.

## Limits

These are arguments. Omit one to keep its default:

- `expiryStartDays` is the start of the expiry window, in days from now. Default 1. `minDays` is the same argument.
- `expiryDurationDays` is the length of that window, in days. Default 179, so the window runs through 180 days from now. `maxDays` is the far edge, used only when the duration is omitted.
- `maxDelta` is the largest absolute delta kept on Derive. Default 0.95. `minDelta` is the smallest. Default 0.05. A Derive row with no delta stays. Rysk has no delta, so this band does not filter Rysk.

A named Derive instrument, and a named Rysk strike and expiry, are stored even when they sit outside the band or the window. The other strikes on that expiry still have to pass the limits.

`pruneBefore` deletes snapshots older than a unix time in seconds or a UTC date `YYYY-MM-DD`. It applies to every venue and underlying, runs before the new rows are written, and compacts the file when a row is removed. The cutoff row stays. A call that only passes `pruneBefore` does not read a venue.

## Rysk

`ETH` stores inventory and spot for the expiries inside the window. It does not request quotes. A contract with `underlying`, `strike`, `expiry` in unix seconds, and `isPut` requests one taker quote, with the taker selling. `quantity` defaults to 1. `chainId` defaults to 1. Inventory is still stored when a quote is missing.

Rysk has no implied vol and no Greeks. The quote premium is the mark. A later run can price it with a Derive Heston fit for the same underlying, or with Black-76 and a supplied vol.

`keygen` is the KeyGen id whose address is the taker. Omit it to use the preferred KeyGen.

## Spreads

`spreads` is optional. Each definition has `name` and `legs`. A leg has `instrumentName`, or `type`, `strike`, and `expiry`, plus `size`. Positive size is long. Optional `venue` and `underlying` choose which snapshot receives that definition. A missing leg is named and the net prices stay empty.

## Cron

A node cron job is a scheduled message. The message calls this tool. Example: store `underlyings` `ETH, BTC` on Derive, the default venue. Pass `expiryStartDays`, `expiryDurationDays`, and `maxDelta` when the window or the delta band should change. Name `venues` `derive, rysk` when Rysk should be stored too. Add a Rysk strike and expiry only when a live quote on every run is intended.
