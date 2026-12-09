---
name: trade-bot-derive-analysis-options
description: Decide Derive option spreads for one or more underlyings and one technical-analysis type. Load before a dry-run, a backtest, or a live decision. A contract address is rejected.
---

# trade-bot-derive-analysis-options

The tool is `plugin_trade_bot_derive_analysis_options_derive_options_decision`. Loading this skill puts that name on the tool list. Call it once, after `options-analysis` has loaded. It is not a Continuum catalog tool, so do not search the catalog to find this decision. Do not load this plugin as an MCP server. If this skill is already in the turn, do not call `agent_load_skill` again. A second identical load ends the turn before the decision runs. **This plugin never signs and never posts a multi-sign request.** An open or a close returns an unsigned payload. The agent opens the sign request.

The catalog MCP server `options-analysis` must be loaded with `agent_load_mcp_server` before this decision. If that load fails, stop. Do not call the decision tool.

Do not call an `analyze_` chart tool in the same turn, and do not draw a chart from this result. The plugin returns the decision or the backtest ledger.

## Arguments

- `underlyings` is one or more Derive underlyings in the order to run them, such as `ETH` or `ETH, BTC`. A list is the same thing. A `0x` contract address is an error. `asset` is accepted as that same list.
- `analysisPeriod` is `1h`, `4h`, `1d`, or `1w`. Analysis runs only when a new candle of that period has closed. Every pass, including a pass that does not analyse, manages the open book on each closed 30-minute candle. A candle still forming is read on a later pass, after it has closed. Quote `analysisRan` and `analysisCandleOpen`.
- `candleCount` is at least 2. When Derive returns fewer candles, the decision uses that series. The result then has `candleNote`, `candlesRequested`, and `candlesUsed`. Quote `candleNote` before the decision.
- `analysisType` is one of: `trend_structure`, `elliott_waves`, `key_levels`, `key_level_fibonacci`, `divergence`, `range_volatility`, `bollinger_bands`, `donchian_breakout`, `supertrend`, `ichimoku`, `z_score`, `moving_averages`, `chart_patterns`, `momentum`, `candlestick_patterns`.
- `analysisSettings` is the shared desk settings. Read them with one command: `grep -E '^[ \t]*[A-Za-z][A-Za-z0-9]*:' /app/agent_llm_config/trade-desk.yaml`. Pass the `universal` lines, the `keyLevels` lines, the `keyLevelFibonacci` lines, the `minConfidenceCandles` line, and the nine `classicPatterns` lines. Do not pass the headers, `version`, or `llmFallback`. The plugin does not read the file.
- `mode` is `dry-run`, `backtest`, or `live`. Dry-run is the default. Dry-run and live read the current Derive option book, every listed expiry. Backtest reads the stored snapshots. Only `live` reads Derive collateral. A dry-run that opens or closes also opens the payoff of those orders. The result still lists the contracts, the strikes, and the prices the live call would send. If `bookNote` is set, the live book was not read and the stored snapshots were used. Quote it.
- `buyDeltaDays` and `sellDeltaDays` are required. `sellDeltaDays` is below `buyDeltaDays`. Both legs share the listed expiry on UTC today plus `buyDeltaDays`. On UTC entry day plus `sellDeltaDays`, the structure closes only when the quote is favourable. It is not forced out the next day. A long leg with no bid is sold at the last bid only when that bid is at least intrinsic. Otherwise it is held and cash-settled after expiry. A short leg with no ask is not bought back above fair.
- `model` is `Black-Scholes`, `Binomial`, or `Heston`. The default is Black-Scholes. Heston fits only the selected expiry. A thin smile is skipped and is not repriced with Black-Scholes. `surface` replaces this engine for that run.
- `surface` is optional. Omit it and the nearest listed strikes are used. When it is on, fair value is the tested volatility surface. The structure, the expiry, and the short strike stay on the chart. The long strike is the one inside absolute delta 0.15 to 0.60 with the most width per unit of debit, or the most credit per unit of wing width, and only when the quotes are at or better than that fair price. A failed surface refuses the trade. Do not fall back to Black-Scholes. On the sell day, close only when the quote is still at or better than that fair price. A target touch and an invalidation still close at the market.
- `competition` limits the book to `NVDA`, `US100`, `US500`, `WTI`, `ANT`, `GOLD`, and `XAU`, and to absolute delta 0.10 to 0.60 on every leg. Gold is `GOLD`. `XAU` is accepted when that is the Derive currency.
- `percent` is the share of collateral the first open may use, including perpetual margin when the hedge is placed immediately. The default is 5. Size follows the listed contract step and minimum. BTC and ETH use their known minimums when the book does not name a step. A later hedge reopen uses whatever collateral is free.
- `targetRangePercent` is the share of the distance from the entry to the analysis target. The default is 100. `80` and `80%` are the same. The short strike of a bull call or a bear put uses that price, and the spread closes when spot trades through it. The stored `target` stays the analysis target. `optionTarget` is the close price and the strike price. An iron condor, a straddle, and a strangle do not use it.
- `message` is optional. Omit it and nothing is posted. When it is on, and `mode` is not `backtest`, the plugin posts the notes below. Dry-run then reads the Derive subaccount only for that note.
- `keygen` is optional. Omit it for the preferred KeyGen. Dry-run and live check that address. Backtest does not. Live also reads its Derive collateral.
- `tradingAccount` is the Derive subaccount id the live pass reads and trades. Omit it and the pass uses the first subaccount Derive returns, which is the empty fallback when a trading account also exists. The result and the note name that id.

## Registration

Dry-run and live check whether the KeyGen Ethereum address is registered with Derive. Backtest does not. A registration lasts about 7 days. The plugin does not sign. Other nodes auto-agree, and this node auto-broadcasts, so do not stop for a person to sign.

When the result `decision` is `login`, call `tool` once with `toolArguments`. That is `ctm_derive_build_owner_login_multisign`. Then wait `waitSeconds`, which is 1 minute. Call this decision tool again with the same arguments. Do not open the register tool before that wait.

When the result `decision` is `register`, the owner login is saved. Call `tool` once with `toolArguments`. That is `ctm_derive_build_set_session_key_multisign`. Then wait `waitSeconds`, which is 1 minute. Call this decision tool again with the same arguments.

A result that has `results` is the analysis. Report it. The login key is registered. If a second check is still `login` or `register`, say that step did not finish. Do not open a second copy of the same signature.

## Decision

A clear long or short idea opens at the trade idea's entry. The long strike is the nearest listed strike beyond that entry. When the idea has no entry, that price is the latest close. The idea's invalidation is the stop, and its target is the target. Each is used when the idea has it, and a price on the wrong side of the entry is left off. A candlestick idea often has an invalidation and no target.

A target makes a bull call or a bear put. The short strike is `targetRangePercent` of the way from the entry to that target. An idea with no target is a long call or a long put at the entry. A long call or a long put is not sold because spot passed a target. An invalidation closes the structure when spot trades through it. A missing invalidation leaves that exit off.

A bull call, a bear put, a long call, and a long put can carry one perpetual. A bullish structure is short the perpetual from the entry until price trades the long call strike, where a buy stop closes it. A bearish structure is long the perpetual until price trades the long put strike, where a sell stop closes it. A later close back through the entry reopens it with that stop. If price is already through that long strike at entry, the hedge stays off. The hedge size is the package loss from spot to the invalidation. That loss uses Black-Scholes at the invalidation even when the decision model is Heston, because the Heston fit is only stored for today's spot. Iron condors, straddles, and strangles are not hedged. The first open fits the spread debit and the hedge margin inside `percent` when the hedge is placed now. A reopen may use the free collateral, including margin returned when the hedge was flattened. The hedge stays off when free collateral is smaller than initial margin, and the note says `Free collateral cannot reopen the perpetual.`

An iron condor, a long straddle, or a long strangle is used only when `analysisType` is `chart_patterns`. A channel with spot inside it is an iron condor. A symmetrical triangle is a long straddle, or a strangle when that straddle is refused. A breakout closes that inside spread, then opens the directional structure for the new idea.

A bull call, a bear put, an iron condor, and a strangle each use a different strike on every leg. A long straddle buys the call and the put at one strike.

The plugin runs the underlyings one after another, in the order supplied. A new chart pattern in the same direction keeps the open options. A new stop or target on that idea replaces the stored one. A level the new idea does not have stays. A change from bullish to bearish, or the other way, closes the open options and flattens their perpetual. Live opens the new structure on a later pass, after those options and that perpetual are off the account. A backtest can open the new structure on the same pass. A breakout closes the inside spread on that pattern and opens the new one. A second entry for the same pattern and direction does nothing. A non-chart analysis has one entry of its own. The same analysis type, pattern name, and side does not open again after that entry has closed, until a bar with no structure ends the episode.

Report `results` in order. Each result is one underlying. Dry-run and live put closes and opens in `actions`. A backtest puts the ledger on that result. Live signs each action's payload before the next action, and each leg before the next leg. After the planned actions, a held option the decision does not use is a close. A planned long stays. A short stays when its long is on the account or this run is buying that long. Sign that close after the planned legs.

## Messages

When `message` is on, dry-run and live post after the decision. Without it, and on a backtest, nothing is posted. Login and register do not. Do not call `send_keygen_message` or `send_telegram_message` for this text.

Every note starts with `trade-bot-derive-analysis-options`, then the Derive collateral value of the subaccount that is trading. When options are open, the note states the mark value of those options and the unrealised PnL, then the entry, target, and invalidation on one line, then the live options. A missing price is left off that line. A same-direction idea that keeps the open options says so, and adds the new entry, target, and invalidation when those move. When none are open, it says `No trade` and the asset price, and does not state a target. The first KeyGen post opens a thread titled `trade-bot-derive-analysis-options`. Later posts reply on that thread. The root id is stored under `keyGenThreads` in `.position-state.json` for that address, and the result names it as `keyGenThreadId`. Quote `messages`. If `telegramSent` is true, say the same text went to Telegram. A failure on one channel does not skip the other. If `keyGenError` or `telegramError` is set, quote it. The decision still stands.

A spread may pay the ask and hit the bid. The extra debit may be as large as the quoted width of the legs, and a wider gap is refused. With `surface` on, each leg still has to be at or better than the surface, and a rich call refuses the structure. On the sell day the close must still be favourable. A hedge open, flatten, or reopen is named in the note.

## Backtest

A backtest uses stored Derive snapshots in `user_folder/data/databases/options.sqlite`. It does not run when that history is shorter than `buyDeltaDays`. It is not cut off at 10 minutes.

Report `ledger` and `skipped`. `candle` is 1-based. 1 is the oldest candle. An `opened` row lists `bought` and `sold`. A `closed` row lists the options sold and the options bought back. Name the structure. Quote `target` and `invalidation`, or `rangeLow` and `rangeHigh`. Quote `pnl` and `balanceUsdc`. If `analysisError` is set, quote it. Use the `reasons` counts as the explanation.

## Live

Live puts `payload` on each open or close action. Option payloads have `kind` `derive-spread`. A new perpetual payload has `kind` `derive-perp` and is signed before the option buy, so the account still has free equity. A perpetual that only flattens the hedge follows the option close and sets `reduceOnly`. The payload contains only the legs that are ready. A bull call and a bear put buy the long first. An iron condor buys both wings first. A short is sent on a later pass, after every long in that structure is a position. A close buys the shorts back before it sells the longs, then flattens the perpetual. Walk actions in order. Call `continuum__ctm_derive_build_place_order_multisign` once per leg, in that action order, with `subaccountId` from that action. Pass `stopLoss` when the perpetual leg sets it, and `reduceOnly` when it sets that. The order tool builds the entry and the stop together. That tool is in `defi:derive:orders`. If it is not on the list, activate that group once and then call it. Do not call `load_defi_protocol`, `get_defi_protocol_skill`, `search_continuum_tools`, `get_multi_sign_gas_options`, `agent_read_file`, or `agent_grep` to place the order. Do not set `useCustomGas`. Wait until each request is broadcast before the next. Do not add a leg that is not in the payload. Finish one underlying's actions before the next underlying. This plugin does not sign. A decision of nothing is finished.
