# options-mm-derive

This plugin is a market maker for listed options on Derive. It stands on both sides of each chosen contract: a bid to buy and an ask to sell. The gap between those two prices is the spread. A trader who sells to the bid, or buys the ask, pays that spread. The account is paid for supplying the quote.

The book that results is a set of option positions. A buy fill makes the account long. A sell fill makes it short. Those positions move with the coin, so the plugin hedges the net delta with the perpetual on the same coin. Delta is how much the option price moves when the coin moves by 1. A book with net delta near zero does not rise and fall with the coin. What remains is the spread, the change in implied volatility, and time.

Dry-run and backtest are paper. Live returns an unsigned order for each place, replace, or cancel. The plugin does not sign.

## Which options are quoted

A listed option is one contract already on the Derive book. Its name looks like `ETH-20261225-3000-C`. That is the right to buy one ETH for 3000 USDC on 25 December 2026. The same strike with a `P` at the end is the right to sell. Each name is its own market. The plugin places orders on those markets. It does not package them into a bull call, a straddle, or any other structure.

For every contract that passes the filters below, the plugin places two resting limit orders:

- A buy order, the bid. If someone sells to it, the account becomes long that option.
- A sell order, the ask. If someone buys it, the account becomes short that option.

The fair price is what the volatility model says that contract is worth. The bid is the fair price minus a half-spread. The ask is the fair price plus the same half-spread. The half-spread is an argument, in price points of the option. Worked example, using round numbers so the arithmetic is visible: the model says the 3000-strike ETH call is worth 120. The half-spread is 5. The bid is 115 and the ask is 125.

Both prices are then pulled back to stay on the maker side of the current book. If 115 is already at or above the best ask, the bid is lowered to the best bid. If 125 is already at or below the best bid, the ask is raised to the best ask. Each order is sent with `timeInForce: post_only`. Derive rejects a post-only order that would trade immediately, so a stale price cannot turn into a take.

Which contracts get those two orders:

- The operator names the coins, for example `ETH` and `SOL`. Every name is a Derive underlying that has listed options.
- Both the call and the put are eligible at each strike. They are separate orders.
- The expiry must sit inside a window of days from now. The default window matches the option store: from 1 day out through 180 days out. `expiryStartDays` and `expiryDurationDays` change it.
- Absolute delta must sit inside a band. A 0.50-delta option moves about half as much as the coin. The default band is 0.05 to 0.95. `minDelta` and `maxDelta` change it. A contract with no published delta is skipped.
- The contract must pass the model test below. A failed test means no new orders, and any bid or ask already resting on that name is cancelled.

Size uses free collateral, the cash the account can still commit. The argument `percent` is the share of that cash the whole book may use. The default is 5, so 10,000 USDC of free collateral allows 500 USDC across every quoted contract. That 500 is split in equal parts across the contracts that passed the filters. Each part is turned into a number of contracts by dividing by the fair price, then rounded down to the exchange amount step. A result below one step places no order on that name. The bid and the ask on one name use the same size.

After a fill the next quote leans against the inventory. Suppose the bid in the example is hit, so the account is long 1 call. The next ask is lowered, so the long is easier to sell, and the next bid is also lowered, so the account is less willing to buy a second call. A short position does the opposite: the bid moves up and the ask moves up. The shade is one argument, in the same price points as the half-spread, multiplied by the number of contracts held.

An order that is already resting is left alone while the new model price stays within the half-spread of the resting price. Once the model price moves by more than that, the resting order is replaced. A replace is one cancel-and-new-order on that same name, side, and size.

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

## One pass

Dry-run and live first check that the KeyGen address is registered with Derive. A registration lasts about 7 days. An unregistered address returns an owner-login signature, waits 1 minute, and is called again. A saved owner login returns the registration signature, waits 1 minute, and is called again. The plugin does not sign either one. Backtest skips this check. Quotes and hedges are produced only once the address is registered.

Each pass then:

- Loads the listed chain for the named coins, inside the delta band and the expiry window.
- Builds the fair prices with the steps above, and shades them by inventory.
- Compares them with the open orders. A new contract is a place. A resting order whose model price has moved by more than the half-spread is a replace. A contract that failed the test is a cancel.
- Places the perpetual hedge for the band the net delta sits in.

Dry-run returns the fits, the tests that failed, the quotes, and the hedge. Backtest replays stored Derive snapshots from `options.sqlite`. Each bar refits the surface, applies the same tests, and fills the stored bids and asks. The ledger splits the result into spread PnL, the path of the Greeks, and the perpetual hedge PnL. Live returns the unsigned place, replace, and cancel payloads, one order at a time, and does not sign them.
