---
name: options-mm-derive
description: Quote listed Derive options from a tested volatility surface and hedge net delta with the same-currency perpetual. Load before a dry-run, a backtest, or a live pass.
---

# options-mm-derive

The tool is `plugin_options_mm_derive_options_mm_decision`. Loading this skill puts that name on the tool list. Call it once. It is not a Continuum catalog tool, so do not search the catalog and do not activate a tool group. Do not load this plugin as an MCP server. If this skill is already in the turn, do not call `agent_load_skill` again. A second identical load ends the turn before the decision runs. **This plugin never signs and never posts a multi-sign request.** Live returns one batch for the quotes and the hedge. The agent opens that one compose request. A cancel is a second request.

The default schedule is a cron every 30 minutes. Do not run it as a resident loop. Do not wait for a 15-minute candle. A 15-minute cron is only used when this pass is capped at about 10 signatures. A 60-minute cron is used when the dead-band is widened.

## Arguments

- `underlyings` is one or more Derive names in order, such as `ETH` or `ETH, SOL`.
- `mode` is `dry-run`, `backtest`, or `live`. Dry-run is the default.
- `halfSpread` is the option price width around fair. The default is 1.
- `percent` is the share of free collateral, split equally across the contracts that pass. The default is 5. Paper collateral is 1000 USDC.
- `minDelta` and `maxDelta` bound absolute delta. The defaults are 0.05 and 0.95.
- `expiryStartDays` and `expiryDurationDays` bound the listed expiries. The defaults are 1 and 179.
- `minResidual` is the perpetual dead-band. `outerResidual` is the size above which the hedge is a TWAP.
- `keygen` is optional. Omit it for the preferred KeyGen.
- `positions` and `openOrders` are the live book. On live, read them with `ctm_derive_fetch_positions` and `ctm_derive_fetch_open_orders` for the KeyGen subaccount and pass them in when the decision tool does not already have them.

## Registration

Dry-run and live check whether the KeyGen Ethereum address is registered with Derive. Backtest does not. A registration lasts about 7 days. The plugin does not sign. Other nodes auto-agree, and this node auto-broadcasts, so do not stop for a person to sign.

When the result `decision` is `login`, call `tool` once with `toolArguments`. That is `ctm_derive_build_owner_login_multisign`. Then wait `waitSeconds`, which is 1 minute. Call this decision tool again with the same arguments. Do not open the register tool before that wait.

When the result `decision` is `register`, the owner login is saved. Call `tool` once with `toolArguments`. That is `ctm_derive_build_set_session_key_multisign`. Then wait `waitSeconds`, which is 1 minute. Call this decision tool again with the same arguments.

A result that has `results` is the quoting pass. The login key is registered. If a second check is still `login` or `register`, say that step did not finish. Do not open a second copy of the same signature.

## One pass

Dry-run returns the fitted model, the contracts that failed a test, the quotes, and the perpetual hedge.

Backtest replays `user_folder/data/databases/options.sqlite`. Those snapshots come from `options-data-storage`. The ledger is `spreadPnl`, `greekPnl`, and `hedgePnl`.

Live returns one `batch` payload for the quotes and the hedge. When `toolArguments.signatures` is present, call `create_compose_eip712_multi_sign_request` once with `toolArguments`. That is the existing EIP-712 compose request: one agree, and one Derive signature per order. Leave `ctm_derive_build_place_order_multisign` and `ctm_derive_build_replace_order_multisign` uncalled for these orders. Each of those opens its own sign request. `deferred` is the count left for the next cron run, which is another compose request.

A perpetual order with no limit price means `signatures` is absent. Read the public perpetual ticker. A buy rests at the venue bid. A sell rests at the venue ask. Call this decision tool again with the same arguments and `perpLimitPrice` set to that price. Pass one underlying on that call. The next result has `signatures`. If `keyGenId` is missing, set it to the KeyGen id for this pass before the compose call.

A cancel is a personal-sign, so it is its own payload. Call `ctm_derive_build_cancel_multisign` for that one. Wait 1 minute after the batch broadcast before opening a cancel.
