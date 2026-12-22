# options-charts

Version **v1.0.1**.

One tool reads `user_folder/data/databases/options.sqlite` and returns a `continuum/figure/v1` document. The node app and the Telegram Mini App draw it. The plugin does not import Vega or Plotly, and it does not start a process.

The file is written by `options-data-storage`. This plugin only reads it. It does not read `ohlcv.sqlite`. It does not sign.

The tool is `plugin_options_charts_show_options_chart`. The chat command is `/options-charts`. The grey text after it lists every argument. A required argument drops off once it is typed. An optional argument stays until its own word is typed.

```text
/options-charts <underlying> [payoff|smile|smile3d|surface|surfaceFit|heston|term|risk|oiStrike|oiExpiry] <derive|rysk|paradex> [structure <name>] [size <n>] [legs <spec>] [slice]
```

## Arguments

- `underlying` — currency, such as `ETH` or `BTC`. Required. Stored in upper case.
- `chart` — `payoff`, `smile`, `smile3d`, `surface`, `surfaceFit`, `heston`, `term`, `risk`, `oiStrike`, or `oiExpiry`. Required.
- `venue` — `derive`, `rysk`, or `paradex`. Required. Rysk draws only what that venue stored. A Rysk quote has a premium and no implied vol, bid, ask, or open interest, so the vol and open-interest charts are empty. A payoff uses that premium. Paradex draws the stored BTC or ETH book, including mark implied vol and open interest when those fields were stored.
- `structure` — payoff legs. `call`, `put`, `vertical`, `straddle`, `strangle`, `riskReversal`, `butterfly`, `ironCondor`, or `custom`. Default `call`.
- `size` — multiplies every payoff leg. Default `1`.
- `legs` — custom payoff text. Each leg is `call` or `put`, an optional `YYYYMMDD` expiry, a strike, and a size, such as `call 20261211 165 -1, call 20270115 190 1`. A leg without the date uses the selected expiry. Positive size is long. A strike with no stored mark uses premium 0. The figure window edits these legs in place.
- `slice` — one expiry of the fitted surface or the Heston surface, quoted points and the model curve. Omit it for the 3D surface.

From, To, and Skip are on every chart except the payoff and the two open-interest charts. They open on the first stored day for this underlying and today, and the boxes cannot go outside that. Skip keeps every nth snapshot, so a long history still fits. At most 36 snapshots are kept, and fewer on smile history when one snapshot has many strikes. Apply redraws the chart. Smile history draws one curve for each kept snapshot. The other charts step through those snapshots with Previous and Next.

Open interest by strike and by expiry open on the latest stored snapshot. Date jumps to the latest snapshot on that day. Step is how many stored snapshots Previous and Next move. Each of those buttons names the snapshot it opens.

The first call uses the latest snapshot. A chart that is one expiry starts at the nearest expiry. Previous and Next move one frame and stop at the ends. They do not wrap. A figure button calls this same tool. Typing in an input does not.

## Payoff

Profit against spot at expiry. The premium is the stored mark. The spot axis runs from half the forward to one and a half times the forward, in 41 points. Size multiplies every leg. The default structure is a long at-the-money call, size 1.

`call` is the at-the-money call. `put` is the at-the-money put. `vertical` is long that call and short the next higher call. `straddle` is the at-the-money call and put. `strangle` is the put below the money and the call above it. `riskReversal` is long that call and short that put. `butterfly` is long the lowest call, short two of the middle call, and long the highest call. `ironCondor` is long the lowest put, short the put below the money, short the call above the money, and long the highest call.

`custom` reads `legs`. Each leg is `call` or `put`, an optional expiry date, a strike, and a size, separated by commas. `call 100 -1` uses the selected expiry. `call 20261211 165 -1` uses that expiry.

Previous and Next step the snapshot. The structure, size, and legs stay as they are.

## Smile

Mark, bid, and ask implied vol against strike for one expiry. A series is drawn only when that vol is stored.

Previous time and Next time step the snapshot. Previous expiry and Next expiry step the expiry, nearest first.

## Smile history

Mark implied vol against strike, with one curve for each stored snapshot of one expiry.

From, To, and Skip are the same history controls as the other charts. This chart draws one curve for each kept snapshot. Previous expiry and Next expiry step the expiry.

## Quoted volatility surface

Mark implied vol against strike and expiry for one snapshot. The default frame is the latest snapshot. A complete grid is a surface. A grid with holes is a scatter.

Previous and Next step the snapshot. There is no expiry button. One frame is every listed expiry at that time.

## Fitted volatility surface

This is the smile fit the Derive market maker uses before it quotes. It is not a Black–Scholes, binomial, or Heston surface. Those models turn one volatility into a premium. They do not choose how implied vol changes with strike. The quoted surface is already the stored mark vol.

The fit keeps a contract when its expiry is 1 to 180 days out, its absolute delta is 0.05 to 0.95, and its mark vol sits inside the bid and ask vol when both are stored. Wings that break call convexity are dropped. An expiry with no usable smile is dropped.

Jumps in at-the-money variance between neighbouring expiries are taken out as event variance, and the continuous vols are what get fitted. With two or more expiries left, one SSVI surface (Gatheral and Jacquier) is fit across them: one correlation and two power-law wing parameters, shared by every expiry. It is kept when the root-mean-square gap in implied vol is at most 0.02. Otherwise an extended SSVI is tried at the same cap, with one correlation and a wing parameter per expiry. If neither surface fits, each expiry is fit on its own: raw SVI when that expiry has at least six strikes and the same cap, otherwise SABR. The chart title ends with the name that was used: `ssvi`, `essvi`, `svi`, or `sabr`.

Each kept expiry is then checked for butterfly arbitrage, and the set of expiries is checked for calendar arbitrage. A failure is named in the caption and left off the chart. There is one fit per snapshot. The drawn curve puts the event variance back, samples 24 strikes from the lowest remaining strike to the highest, and the 3D chart interpolates those points onto log-moneyness from −0.4 to 0.4.

The first picture is the 3D surface. Previous and Next step the snapshot.

The word `slice` replaces that picture with one expiry: the quoted mark vols and the fitted curve. Previous expiry and Next expiry stay on that slice. Slice again returns to the surface.

## Heston surface

One Heston model for the snapshot. A quote is used when its mark vol is positive and, if both a bid and an ask vol are stored, the mark sits inside them. An expiry needs five strikes or it is left out of the fit. The fit minimises the relative gap between the Heston premium and the Black-76 premium of the stored mark vol. The chart turns that premium back into Black-76 implied vol on log-moneyness from −0.4 to 0.4, for every stored expiry. The caption says when the smile is too thin to fit, and when the Feller condition fails. The surface is still drawn in that second case.

Previous and Next step the snapshot. `slice` shows one expiry: the quoted mark vols and the Heston curve. Slice again returns to the surface.

## ATM term structure

At-the-money implied vol against expiry for one snapshot. The at-the-money vol is the average of the call and the put within 5 percent of the forward. When neither is that close, the nearest stored vol is used.

Previous and Next step the snapshot.

## 25-delta risk reversal and butterfly

Two lines against expiry for one snapshot. The risk reversal is the 25-delta call implied vol minus the 25-delta put implied vol. The butterfly is the average of those two vols, minus the at-the-money vol. A wing is used only when a stored delta is within 0.1 of 0.25 or −0.25.

Previous and Next step the snapshot.

## Open interest by strike

Call and put open interest as bars against strike, for one expiry and one snapshot. The field is the optional `openInterest` number on each ticker. A ticker without it is left off. Rysk quotes have none. Smile, surface, and payoff do not read this field.

Date, Step, and Apply choose the snapshot. Previous and Next move by Step and name the snapshot they open. Previous expiry and Next expiry step the expiry. A snapshot with no open interest keeps the buttons and says so in the caption.

## Open interest by expiry

Call, put, and total open interest against expiry for one snapshot. Each line is the sum of the stored `openInterest` numbers on that side.

Date, Step, and Apply choose the snapshot. Previous and Next move by Step and name the snapshot they open.

## Examples

ETH smile on the latest Derive snapshot. After `ETH` the grey line still shows the chart names and the later arguments. After `smile` those chart names drop off. The venue is still required:

```text
/options-charts ETH smile derive
```

A straddle, two contracts:

```text
/options-charts ETH payoff derive structure straddle size 2
```

A custom spread, long the 3000 call and short the 2800 put:

```text
/options-charts ETH payoff derive structure custom legs call 3000 1, put 2800 -1
```

Two expiries, each named with `YYYYMMDD`:

```text
/options-charts ETH payoff derive structure custom legs call 20261211 165 -1, call 20270115 190 1
```

Quoted surface, then the fitted surface, then one fitted expiry:

```text
/options-charts ETH surface derive
```

```text
/options-charts ETH surfaceFit derive
```

```text
/options-charts ETH surfaceFit derive slice
```

Heston surface:

```text
/options-charts ETH heston derive
```

Smile history, term structure, 25-delta, and both open-interest charts:

```text
/options-charts ETH smile3d derive
```

```text
/options-charts ETH term derive
```

```text
/options-charts ETH risk derive
```

```text
/options-charts ETH oiStrike derive
```

```text
/options-charts ETH oiExpiry derive
```

BTC payoff on Rysk. The stored quotes are premiums, so this chart can draw:

```text
/options-charts BTC payoff rysk
```

BTC smile on the stored Paradex book:

```text
/options-charts BTC smile paradex
```

The figure window sends a later click. The chat command does not.

## Install

Copy this directory to `user_folder/plugins/options-charts/`. The permission is `user_folder:read`. Approve it, then open `/options-charts`.

The installed entrypoint is `user_folder/plugins/options-charts/extension/index.js`. The user folder is the directory that contains `plugins`. The chart code is `@continuumdao/quantlib`.
