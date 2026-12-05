---
name: options-mm-derive
description: Quote listed Derive options from a tested volatility surface and hedge net delta with the same-currency perpetual. Load before a dry-run, a backtest, or a live pass.
---

# options-mm-derive

The tool is `plugin_options_mm_derive_options_mm_decision`. Loading this skill puts that name on the tool list. Call it once. It is not a Continuum catalog tool, so do not search the catalog and do not activate a tool group. Do not load this plugin as an MCP server. If this skill is already in the turn, do not call `agent_load_skill` again. A second identical load ends the turn before the decision runs. **This plugin never signs and never posts a multi-sign request.** Live returns one batch for the quotes and the hedge. The agent opens that one compose request. A cancel is a second request.

The default schedule is a cron every 30 minutes. Do not run it as a resident loop. Do not wait for a 15-minute candle. A quiet pass leaves the resting quotes up and returns no batch.

## Arguments

- `underlyings` is one or more Derive names in order, such as `ETH` or `ETH, SOL`.
- `mode` is `dry-run`, `backtest`, or `live`. Dry-run is the default. A dry-run that would place or replace option quotes also opens the payoff of those quotes. The result still lists the contracts, the limits, and the hedge the live call would send.
- `halfSpread` is the option price width around fair. The default is 1.
- `percent` is the share of free collateral for the quoted contracts. The default is 5. Paper collateral is 1000 USDC.
- `quoteNames` is how many contracts to quote. The default is 1. Each name is the next contract whose absolute delta is closest to `targetDelta`, which can carry both a bid and an offer, and whose trade score over the next 30 minutes is positive after gamma, vega, and the 0.20 USDC two-signature batch. The note includes that trade score. No reported volume means no expected fill. A strike that fails is skipped. The budget is split across those names only.
- `fullBook` quotes every contract that passes, splits the budget across them, and signs at most 10 orders. A resting quote inside the half-spread is still left unsigned. Pair it with `expiryStartDays` 1 to include the near book.
- `minDelta` and `maxDelta` bound absolute delta. The defaults are 0.05 and 0.95.
- `targetDelta` is the absolute delta the quoted contract should be closest to. The default is 0.25. The perpetual hedge stays at zero.
- `expiryStartDays` and `expiryDurationDays` bound the listed expiries. The defaults are 7 and 179. The one-day book is left alone unless `expiryStartDays` is set to 1. Without `fullBook`, the pass walks every expiry in that window, nearest first, and quotes the contract whose absolute delta is closest to `targetDelta` and which can bid and offer. An expiry where none can is skipped.
- `minResidual` is the perpetual dead-band. `outerResidual` is the size above which the hedge is a TWAP.
- `message` posts one note on dry-run and live, to the KeyGen thread and to Telegram. Omit it and nothing is posted. Backtest does not post. The note names the collateral, the quotes, and the hedge. When several strikes are skipped, it gives the reason for the one with the highest trade score and the number of others skipped. It also says why a resting quote was replaced or cancelled, and why a resting quote was left in place. The first KeyGen post opens a thread titled `options-mm-derive`. Later posts reply on that thread. The same text goes to Telegram when that webhook is configured. Do not call `send_keygen_message` or `send_telegram_message`. Quote `messages`. If `telegramSent` is true, say the same text went to Telegram. If `keyGenError` or `telegramError` is set, quote it. The decision still stands.
- `keygen` is optional. Omit it for the preferred KeyGen.
- `tradingAccount` is the Derive subaccount id the live pass reads and trades. Omit it and the pass uses the first subaccount Derive returns, which is the empty fallback when a trading account also exists. The result and the note name that id.
- Live reads positions and open orders for that subaccount. A resting quote at the touch whose new limit is within the half-spread is not signed again. A resting price strictly behind the venue touch is replaced. A strike that cannot carry both a bid and an offer is skipped, and a resting order on that strike is cancelled. Collateral in the note is Derive's initial margin, the credit still available for a new order. A perpetual already in the account is already taken out of that credit. When the new short quotes need more than that credit, the pass places no option orders. The result field is `quoteSkipped`. A perpetual hedge can still be sent. Say that sentence when it is present.

## Registration

Dry-run and live check whether the KeyGen Ethereum address is registered with Derive. Backtest does not. A registration lasts about 7 days. The plugin does not sign. Other nodes auto-agree, and this node auto-broadcasts, so do not stop for a person to sign.

When the result `decision` is `login`, call `tool` once with `toolArguments`. That is `ctm_derive_build_owner_login_multisign`. Then wait `waitSeconds`, which is 1 minute. Call this decision tool again with the same arguments. Do not open the register tool before that wait.

When the result `decision` is `register`, the owner login is saved. Call `tool` once with `toolArguments`. That is `ctm_derive_build_set_session_key_multisign`. Then wait `waitSeconds`, which is 1 minute. Call this decision tool again with the same arguments.

A result that has `results` is the quoting pass. The login key is registered. If a second check is still `login` or `register`, say that step did not finish. Do not open a second copy of the same signature.

## One pass

Dry-run returns the fitted model, the contracts that failed a test, the quotes, and the perpetual hedge.

Backtest replays `user_folder/data/databases/options.sqlite`. Those snapshots come from `options-data-storage`. The ledger is `spreadPnl`, `greekPnl`, and `hedgePnl`.

Live returns one `batch` payload when a quote or the hedge has to be signed. When `payloads` is empty, the resting quotes still stand. Sign nothing. When `toolArguments.signatures` is present, call `create_compose_eip712_multi_sign_request` once with `toolArguments`. That is the existing EIP-712 compose request: one agree, and one Derive signature per order. Leave `ctm_derive_build_place_order_multisign` and `ctm_derive_build_replace_order_multisign` uncalled for these orders. Each of those opens its own sign request.

A perpetual order with no limit price means `signatures` is absent. Read the public perpetual ticker. A buy rests at the venue bid. A sell rests at the venue ask. Call this decision tool again with the same arguments and `perpLimitPrice` set to that price. Pass one underlying on that call. The next result has `signatures`. If `keyGenId` is missing, set it to the KeyGen id for this pass before the compose call.

A cancel is a personal-sign, so it is its own payload. Call `ctm_derive_build_cancel_multisign` for that one. Wait 1 minute after the batch broadcast before opening a cancel.
