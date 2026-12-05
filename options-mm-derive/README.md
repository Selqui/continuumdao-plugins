# options-mm-derive

This plugin is a market maker for listed options on Derive. It stands on both sides of each chosen contract: a bid to buy and an ask to sell. The gap between those two prices is the spread. A trader who sells to the bid, or buys the ask, pays that spread. The account is paid for supplying the quote.

The book that results is a set of option positions. A buy fill makes the account long. A sell fill makes it short. Those positions move with the coin, so the plugin hedges the net delta with the perpetual on the same coin. Delta is how much the option price moves when the coin moves by 1. A book with net delta near zero does not rise and fall with the coin. What remains is the spread, the change in implied volatility, and time.

Dry-run and backtest are paper. Live returns one unsigned batch when a quote or the hedge must change, and no batch when the resting quotes are still inside the half-spread. The plugin does not sign.

## Which options are quoted

A listed option is one contract already on the Derive book. Its name looks like `ETH-20261225-3000-C`. That is the right to buy one ETH for 3000 USDC on 25 December 2026. The same strike with a `P` at the end is the right to sell. Each name is its own market. The plugin places orders on those markets. It does not package them into a bull call, a straddle, or any other structure.

The default pass places two resting limit orders on one contract:

- A buy order, the bid. If someone sells to it, the account becomes long that option.
- A sell order, the ask. If someone buys it, the account becomes short that option.

The fair price is what the volatility model says that contract is worth. The bid is the fair price minus a half-spread. The ask is the fair price plus the same half-spread. The half-spread is an argument, in price points of the option. Worked example, using round numbers so the arithmetic is visible: the model says the 3000-strike ETH call is worth 120. The half-spread is 5. The bid is 115 and the ask is 125.

Both prices stay on the maker side of the current book. If 115 is already at or above the best ask, the bid is lowered to the best bid. If 125 is already at or below the best bid, the ask is raised to the best ask. When the fair price sits inside a tighter book and the model quote is behind that book, each side improves the touch by one tick and stays on its own side of fair. If either side would still rest strictly behind the touch, that strike is skipped. A strike that can bid and offer is still skipped when its expected value over the next 30 minutes is not positive. That value is the chance of a fill, from the day's volume scaled to 30 minutes, times the smaller edge after gamma and vega, minus 0.20 USDC for the two-signature batch. No reported volume means no expected fill. A replace has to clear another 0.10 USDC for that signature. When no name can be posted, no option orders are sent and resting orders are left in place. Each order is sent with `timeInForce: post_only`. Derive rejects a post-only order that would trade immediately, so a stale price cannot turn into a take.

Which contract gets those two orders:

- The operator names the coins, for example `ETH` and `SOL`. Every name is a Derive underlying that has listed options.
- The expiry must sit inside a window of days from now. The default starts at 7 days and runs for 179 days, so the one-day book is left alone. `expiryStartDays` and `expiryDurationDays` change it. `expiryStartDays` of 1 includes the near expiries.
- Absolute delta must sit inside a band. A 0.50-delta option moves about half as much as the coin. The default band is 0.05 to 0.95. `minDelta` and `maxDelta` change it. A contract with no published delta is skipped.
- The contract must pass the model test below. A failed test means no new orders, and any bid or ask already resting on that name is cancelled.
- Of the contracts that pass, the default walks every expiry in the window, nearest first. On an expiry it tries the name whose absolute delta is closest to `targetDelta` and whose fair price is still above the half-spread. `targetDelta` defaults to 0.25. A strike that cannot bid and offer is skipped for the next name, and an expiry where none can is skipped for the next expiry. `quoteNames` raises the count. `fullBook` quotes every contract that can carry both sides, on every expiry in the window.

Size uses free collateral, the cash the account can still commit. The argument `percent` is the share of that cash the quotes may use. The default is 5, so 1,000 USDC of paper collateral allows 50 USDC, and 10,000 USDC of free collateral allows 500 USDC. The default spends that whole sum on the one quoted contract. `fullBook` splits the same sum in equal parts across the contracts that passed. Each part is turned into a number of contracts by dividing by the fair price, then rounded down to the exchange amount step. A result below one step places no order on that name. The bid and the ask on one name use the same size.

After a fill the next quote leans against the inventory. Suppose the bid in the example is hit, so the account is long 1 call. The next ask is lowered, so the long is easier to sell, and the next bid is also lowered, so the account is less willing to buy a second call. A short position does the opposite: the bid moves up and the ask moves up. The shift is the number of contracts held times a price-point multiplier. This version keeps that multiplier at 0, so a fill does not move the next quote. The perpetual hedge still sees the position.

An order that is already resting at the touch is left alone while the new model price stays within the half-spread of the resting price. A resting price strictly behind the current touch is replaced. Once the model price moves by more than the half-spread, the resting order is replaced. A replace is one cancel-and-new-order on that same name, side, and size.

This version quotes the public book. Request-for-quote send, replace, and execute are a later version.

## How the fair price is built

Implied volatility is the volatility number that, put into a pricing formula, reproduces the option's market price. Plotted against strike and expiry it is a surface. The plugin fits that surface, tests it, and prices each quote from it.

The steps, in order:

1. **Take known events out of the variance.** Total variance is implied volatility squared, times the time to expiry. A known event (an unlock, a listing, a macro print) adds a jump of variance on its date. The size of that jump is the gap in at-the-money total variance at the expiry that contains the event, measured against the expiries on either side. The fit uses the surface with those jumps subtracted. The quote adds them back, so the jump stays on the event date and is not smoothed across the neighbouring expiries. An event that would drive the remaining variance to zero or below rejects that expiry.

2. **Drop strikes that break the call-price shape.** A call price must fall as the strike rises, and the slope of that fall must stay between -1 and 0 and must not become steeper as the strike rises. Strikes outside that region are removed before the fit. A slice with fewer than two strikes left is not quoted.

3. **Fit one smile per expiry.** The first model is raw SVI. It describes total variance against log-moneyness, `log(strike / forward)`, with five parameters. A slice needs six usable strikes. The fit reports a vega-weighted root-mean-square volatility error. Mark implied vol that sits outside the bid implied vol and the ask implied vol is dropped before the fit. The parameters must satisfy `b >= 0`, `|rho| < 1`, `sigma > 0`, a non-negative variance floor, and `b(1+|rho|) <= 4`.

4. **Join the expiries into one surface when more than one expiry fits.** SSVI uses one skew, rho, for the whole surface, and a power-law width, phi, of the at-the-money total variance. A thin expiry then borrows its level from the other expiries instead of being skipped. The surface is kept when its error is at or below the cap. Its closed-form checks are `theta * phi(theta) * (1 + |rho|) <= 4` and `eta * (1 + |rho|) <= 4 / (1 - rho^2)`.

5. **Relax the power law when that surface misses the cap.** eSSVI keeps the same one rho and replaces the power-law phi with a cubic spline, one phi value at each expiry's at-the-money total variance. Short expiries can then be wider or narrower than a power law allows.

6. **Price a thin slice with SABR when the surface does not cover it.** SABR is a smile in four numbers: alpha, beta, rho, and nu. Beta is fixed at 1, which is the lognormal case, and the other three are fit. A slice that fits neither SVI, nor the surface, nor SABR is skipped.

7. **Test the surface that was chosen.** On a grid of log-moneyness, Durrleman's function `g(k)` must stay at or above zero. That is the condition that the option prices imply a real probability density. Across neighbouring expiries, total variance at the same log-moneyness must not fall as expiry lengthens. A quote is kept only where both hold. The smile must also have a finite slope and a finite 25-delta risk reversal, so a broken wing is not quoted. The error of the fit must sit at or below the cap.

8. **Put the event variance back and price the contract.** The quoted volatility is the fitted volatility plus the events whose dates fall on or before that expiry. The price, and the Greeks, come from Black-76 at that volatility. Black-76 prices an option off the forward. The book sums delta, vanna, and volga. Vanna is how vega changes when the coin moves. Volga is how vega changes when volatility moves. A large vanna means the perp hedge has to be revised when implied vol moves. A large volga widens the half-spread.

## The perpetual hedge

The options are quoted so that the account is paid the spread. The coin's direction is hedged away. The hedge instrument is the perpetual on the same coin, in the same subaccount: `ETH-PERP` for an ETH option book, `SOL-PERP` for a SOL book.

Net delta is the sum of each option position times that option's model delta, plus the signed size of the perpetual. A long perpetual adds delta. A short perpetual subtracts it. The target is zero.

The hedge is placed in bands, so a small wobble does not churn the perpetual:

- Inside the dead-band, `minResidual`, the perpetual is left alone.
- Between the dead-band and the outer band, one post-only limit on the perpetual, at the touch, for the residual size. The size is rounded down to the perpetual amount step.
- Past the outer band, one TWAP. The duration is at least 60 seconds and the number of slices is at least 2. A large residual is spread over time instead of crossed in one take.

Positions are the live option positions and the live perpetual on the KeyGen's subaccount.

## Cadence

The default schedule is a cron every 30 minutes. The pass is not a resident loop, and it is not tied to a 15-minute candle. The quote uses the option chain, the forward, and the fitted volatility.

A quiet pass leaves the resting quotes up and signs nothing. A quote is replaced only after the new limit has moved by more than the half-spread. `fullBook` can sign up to 10 orders in one pass. The hedge is included in that same batch when it has to trade.

## Run

Copy this directory to `user_folder/plugins/options-mm-derive/` on the node. Approve `net:https` and `user_folder:write` before the entrypoint can run. The chat command is `/options-mm-derive`. The tool is `plugin_options_mm_derive_options_mm_decision`. Call it once per pass. It does not sign.

The pricing code is `@continuumdao/quantlib` in this repository at `lib/quantlib`, version 0.3.2. A node that copies only this plugin directory needs that package installed beside it. The copy under `options-mm-derive/node_modules` is that package.

Dry-run and live check that the KeyGen address is registered with Derive. A registration lasts about 7 days. Backtest skips the check. The plugin does not sign the login or the registration.

- An unregistered address returns `decision: login` and `ctm_derive_build_owner_login_multisign`. Wait 1 minute, then call this tool again with the same arguments.
- A saved owner login returns `decision: register` and `ctm_derive_build_set_session_key_multisign`. Wait 1 minute, then call this tool again.
- Do not open a second copy of the same signature. Other nodes auto-agree, and this node auto-broadcasts.
- Live with no KeyGen address returns `Collateral cannot be read without a KeyGen address.`

Each quoting pass then:

- Loads the chain for the named coins, inside the delta band and the expiry window.
- Fits the surface above. The volatility error cap is 0.02. The option amount step is 0.01. The perpetual amount step is 0.001.
- Walks every expiry in the window, nearest first, and on each expiry the contract whose absolute delta is closest to `targetDelta` and which can carry both a bid and an offer. `targetDelta` defaults to 0.25. A strike that cannot do both is skipped for the next name, and an expiry where none can is skipped for the next expiry. `quoteNames` raises that to two or more. The budget goes to those names. `fullBook` quotes every contract that can carry both sides and splits the budget across them, up to 10 signatures.
- Compares the new quotes with the open orders. A new contract is a place. A resting order whose limit has moved by more than the half-spread is a replace. A resting order strictly behind the touch is a replace. A contract that is no longer quoted is a cancel. A resting order at the touch and inside the half-spread is left unsigned.
- Adds the perpetual hedge for the band the net delta sits in.

Dry-run is the default. It uses the latest Derive snapshot in `user_folder/data/databases/options.sqlite` when that file has the coin. Those snapshots come from `options-data-storage`. When the file is missing, the pass reads the public Derive tickers. Paper collateral is 1000 USDC. The result is the fitted model, the contracts that failed a test, the quotes, and the hedge. It does not return an order payload.

Backtest replays every stored Derive snapshot for each coin, in time order. A missing database is an error. Each bar refits the surface, applies the same tests, and fills the stored bids and asks. A stored bid at or above the resting ask sells. A stored ask at or below the resting bid buys. The ledger for each coin is `spreadPnl`, `greekPnl`, and `hedgePnl`. Paper collateral is 1000 USDC.

Live reads free collateral, positions, and open orders for the KeyGen subaccount. It fetches the public chain for the expiry window. The default window starts at 7 days, so the one-day book is left alone. A pass that finds the resting quotes still inside the half-spread returns no batch. When a quote or the hedge has to change, they come back as one `batch` payload, with `signed: false`. When that payload has `signatures`, call `create_compose_eip712_multi_sign_request` once. That is the existing EIP-712 compose request. The group agrees once, and each order keeps its own Derive signature.

A perpetual order with no limit price means `signatures` is absent. Read the public perpetual ticker. A buy rests at the venue bid. A sell rests at the venue ask. Call this tool again with the same arguments and `perpLimitPrice` set to that price, and with one underlying. The next result has `signatures`. If `keyGenId` is empty, set it to the KeyGen id for this pass before the compose call.

A cancel is a personal-sign, so it is a separate payload: `ctm_derive_build_cancel_multisign`. Open it after the batch has broadcast.

The result is `results`, one object per coin, in the order given. A failure before that list is `error` and the later coins do not run.

## Arguments

- `underlyings` — one or more Derive names, comma-separated, in the order to run them. `ETH` or `ETH, SOL`. Required.
- `mode` — `dry-run`, `backtest`, or `live`. Default `dry-run`. A dry-run that would place or replace option quotes also opens the payoff of those quotes. The result still lists the contracts, the limits, and the hedge.
- `halfSpread` — option price points around fair. Default `1`. The worked example above uses `5`.
- `percent` — share of free collateral for the quoted contracts. Default `5`. Paper collateral is 1000 USDC, so the default budget is 50 USDC, spent on the one quoted contract.
- `quoteNames` — how many contracts to quote, both sides. The search starts at the nearest expiry in the window and continues through the window. Default `1`.
- `fullBook` — quote every contract that passes, split the budget across them, and sign at most 10 orders. Set `expiryStartDays` to `1` with this to include near expiries. A resting quote inside the half-spread is still left unsigned.
- `minDelta` — absolute delta floor. Default `0.05`. A contract with no published delta is skipped.
- `maxDelta` — absolute delta cap. Default `0.95`.
- `targetDelta` — absolute delta the quoted contract should be closest to. Default `0.25`. The perpetual hedge stays at zero.
- `expiryStartDays` — nearest expiry, in days from now. Default `7`.
- `positions` and `openOrders` — live reads these from the KeyGen subaccount. A passed list is used on dry-run.
- `expiryDurationDays` — length of the window after that start. Default `179`.
- `minResidual` — perpetual dead-band, in coin delta. Inside it, no hedge. Default `0`.
- `outerResidual` — residual above which the hedge is a TWAP. Default is no outer band, so every hedge that trades is one post-only limit.
- `message` — omit it, or include the word. On dry-run and live the plugin posts one note to the KeyGen thread and the same text to Telegram: the collateral, the quotes, the hedge, the skipped strike with the highest trade score and how many others were skipped, and why a resting quote was replaced, cancelled, or left in place. The first KeyGen post opens a thread titled `options-mm-derive`. Later posts reply on that thread. The same text is sent to Telegram when a webhook is configured. Backtest does not post, even when the word is present. Omit `message` and nothing is posted.
- `keygen` — KeyGen id. Omit it for the preferred KeyGen. Dry-run and live check that address. Live also reads its collateral. The note uses that KeyGen.
- `tradingAccount` — Derive subaccount id. Live reads collateral, positions, and open orders from that account, and writes the same id on each order. Omit it and the pass uses the first subaccount, which is the empty fallback when a trading account also exists.
- `perpLimitPrice` — public perpetual bid for a buy hedge, or ask for a sell hedge. The first live result omits `signatures` until this is set. Pass it with one underlying.

## Examples

A dry-run is the default. This quotes ETH from the latest stored snapshot, or from the public book when that snapshot is missing, with a half-spread of 1 and 5 percent of 1000 USDC:

```text
/options-mm-derive ETH
```

ETH, then SOL. Each coin is its own fit and its own hedge, sized from the full 1000 USDC paper collateral:

```text
/options-mm-derive ETH, SOL
```

The worked example: half-spread of 5, so a fair price of 120 quotes 115 and 125. Ten percent of paper collateral, and only contracts from 7 days out through another 30 days:

```text
/options-mm-derive ETH halfSpread 5 percent 10 expiryStartDays 7 expiryDurationDays 30
```

A backtest replays the stored ETH tape. The ledger splits spread PnL, the greek path, and the perpetual hedge. Widen the dead-band so a small residual does not trade the perpetual:

```text
/options-mm-derive ETH backtest minResidual 0.5
```

Live on the preferred KeyGen. The pass quotes one contract. When its limits are still inside the half-spread, there is no batch. When a quote or the hedge changes, open `create_compose_eip712_multi_sign_request` once:

```text
/options-mm-derive ETH live minResidual 0.1 outerResidual 1
```

The same live pass, with one note on the KeyGen thread and on Telegram:

```text
/options-mm-derive ETH live message
```

A larger book, including expiries inside 7 days. The budget is split across every contract that passes, and a pass signs at most 10 orders:

```text
/options-mm-derive ETH live fullBook expiryStartDays 1
```

The same live pass on a named KeyGen, with a tighter delta band:

```text
/options-mm-derive ETH, SOL live keygen <KeyGen id> minDelta 0.1 maxDelta 0.6
```
