# options-charts

Version **v1.0.0**.

One tool reads `user_folder/data/databases/options.sqlite` and returns a `continuum/figure/v1` document. The node app and the Telegram Mini App draw it. The plugin does not import Vega or Plotly, and it does not start a process.

The file is written by `options-data-storage`. This plugin only reads it. It does not read `ohlcv.sqlite`. It does not sign.

The tool is `plugin_options_charts_show_options_chart`. The slash command is `/options-charts`.

## Arguments

Each line is one argument. `chart` and `underlying` are required. `venue` defaults to `derive`. Omit `action` on the first call. A figure button sends `action` back to this same tool. Typing in an input does not call the plugin. A click sends the button id and the current input values.

```text
chart: payoff
venue: derive
underlying: ETH
```

`chart` is one of `payoff`, `smile`, `smile3d`, `surface`, `surfaceFit`, `term`, `risk`, `oiStrike`, `oiExpiry`.

`venue` is the venue stored on the snapshot. `derive` is the default. `rysk` draws only what that venue stored. Rysk quotes have no open interest, and they usually have no implied vol, so the vol charts for Rysk are empty unless a vol was stored.

`underlying` is the currency, such as `ETH` or `BTC`. It is stored in upper case.

`action` is absent on the first call. After a click it is `{ "button": "<id>", "inputs": { } }`. The input ids are `snapshot`, `expiry`, `structure`, `size`, `legs`, and `view`. A disabled button is rejected.

The first call uses the latest snapshot. A chart that is one expiry starts at the nearest expiry. Previous and Next move one frame and stop at the ends. They do not wrap.

## Payoff

Profit against spot at expiry. The premium is the stored mark. The spot axis runs from half the forward to one and a half times the forward, in 41 points. Size multiplies every leg. The default structure is a long at-the-money call, size 1.

```text
chart: payoff
venue: derive
underlying: ETH
```

`structure` chooses the legs. Pass it in `action.inputs` on the first call, or type it into the figure and click Previous or Next.

```text
structure: call
structure: put
structure: vertical
structure: straddle
structure: strangle
structure: riskReversal
structure: butterfly
structure: ironCondor
structure: custom
size: 1
legs: call 3000 1, put 2800 -1
```

`call` is the at-the-money call. `put` is the at-the-money put. `vertical` is long that call and short the next higher call. `straddle` is the at-the-money call and put. `strangle` is the put below the money and the call above it. `riskReversal` is long that call and short that put. `butterfly` is long the lowest call, short two of the middle call, and long the highest call. `ironCondor` is long the lowest put, short the put below the money, short the call above the money, and long the highest call.

`custom` reads `legs`. Each leg is `call` or `put`, a strike, and a size, separated by commas. Positive size is long. A strike with no stored mark uses premium 0.

Previous and Next step the snapshot. The structure, size, and legs stay as they are.

## Smile

Mark, bid, and ask implied vol against strike for one expiry. A series is drawn only when that vol is stored.

```text
chart: smile
venue: derive
underlying: ETH
```

Previous time and Next time step the snapshot. Previous expiry and Next expiry step the expiry, nearest first.

## Smile history

Strike, snapshot time, and mark implied vol for one expiry. Every stored time for that expiry is on the chart. A complete grid is a surface. A grid with holes is a scatter.

```text
chart: smile3d
venue: derive
underlying: ETH
```

Previous expiry and Next expiry step the expiry. There is no snapshot button. This chart is the full history.

## Quoted volatility surface

Mark implied vol against strike and expiry for one snapshot. The default frame is the latest snapshot. A complete grid is a surface. A grid with holes is a scatter.

```text
chart: surface
venue: derive
underlying: ETH
```

Previous and Next step the snapshot. There is no expiry button. One frame is every listed expiry at that time.

## Fitted volatility surface

The surface from `fitMarket`, the same fit the Derive market maker uses. The error cap is 0.02. Each expiry that passes the filters is sampled at 24 strikes from its lowest listed strike to its highest, with event variance added back. The 3D chart draws those curves on log-moneyness from −0.4 to 0.4. An expiry that fails is named in the caption. The chart does not fit the book a second time.

```text
chart: surfaceFit
venue: derive
underlying: ETH
```

The first picture is the 3D surface. Previous and Next step the snapshot.

Slice replaces that picture with one expiry: the quoted mark vols and the fitted curve. Previous expiry and Next expiry stay on that slice. Slice again returns to the surface.

```text
chart: surfaceFit
venue: derive
underlying: ETH
action.inputs.view: slice
```

## ATM term structure

At-the-money implied vol against expiry for one snapshot. The at-the-money vol is the average of the call and the put within 5 percent of the forward. When neither is that close, the nearest stored vol is used.

```text
chart: term
venue: derive
underlying: ETH
```

Previous and Next step the snapshot.

## 25-delta risk reversal and butterfly

Two lines against expiry for one snapshot. The risk reversal is the 25-delta call implied vol minus the 25-delta put implied vol. The butterfly is the average of those two vols, minus the at-the-money vol. A wing is used only when a stored delta is within 0.1 of 0.25 or −0.25.

```text
chart: risk
venue: derive
underlying: ETH
```

Previous and Next step the snapshot.

## Open interest by strike

Call and put open interest as bars against strike, for one expiry and one snapshot. The field is the optional `openInterest` number on each ticker. A ticker without it is left off. Rysk quotes have none. Smile, surface, and payoff do not read this field.

```text
chart: oiStrike
venue: derive
underlying: ETH
```

Previous time and Next time step the snapshot. Previous expiry and Next expiry step the expiry. A snapshot with no open interest keeps the buttons and says so in the caption.

## Open interest by expiry

Call, put, and total open interest against expiry for one snapshot. Each line is the sum of the stored `openInterest` numbers on that side.

```text
chart: oiExpiry
venue: derive
underlying: ETH
```

Previous and Next step the snapshot.

## Examples

A chat turn loads the skill and calls the tool once. Leave `action` empty unless the first picture should open on a payoff structure or on the fitted slice.

ETH smile, latest snapshot, nearest expiry:

```text
/options-charts Show the ETH smile
```

```json
{ "chart": "smile", "underlying": "ETH" }
```

ETH payoff as a straddle on the latest Derive snapshot:

```text
/options-charts ETH payoff, straddle
```

```json
{
  "chart": "payoff",
  "venue": "derive",
  "underlying": "ETH",
  "action": { "inputs": { "structure": "straddle", "size": "1" } }
}
```

A custom spread, long the 3000 call and short the 2800 put:

```json
{
  "chart": "payoff",
  "underlying": "ETH",
  "action": {
    "inputs": {
      "structure": "custom",
      "size": "1",
      "legs": "call 3000 1, put 2800 -1"
    }
  }
}
```

Quoted surface, then the fitted surface, then one fitted expiry:

```json
{ "chart": "surface", "underlying": "ETH" }
```

```json
{ "chart": "surfaceFit", "underlying": "ETH" }
```

```json
{
  "chart": "surfaceFit",
  "underlying": "ETH",
  "action": { "inputs": { "view": "slice" } }
}
```

Smile history for the nearest ETH expiry, 25-delta, and both open-interest charts:

```json
{ "chart": "smile3d", "underlying": "ETH" }
```

```json
{ "chart": "term", "underlying": "ETH" }
```

```json
{ "chart": "risk", "underlying": "ETH" }
```

```json
{ "chart": "oiStrike", "underlying": "ETH" }
```

```json
{ "chart": "oiExpiry", "underlying": "ETH" }
```

BTC on Rysk, when those snapshots are in the file:

```json
{ "chart": "smile", "venue": "rysk", "underlying": "BTC" }
```

A later click is the same tool. Next snapshot on the smile keeps the expiry the window is showing:

```json
{
  "chart": "smile",
  "venue": "derive",
  "underlying": "ETH",
  "action": {
    "button": "nextSnapshot",
    "inputs": { "snapshot": 1767225600, "expiry": 1769904000 }
  }
}
```

The host sends that click. The chat does not call the tool again for a button.

## Install

Copy this directory to `user_folder/plugins/options-charts/`. The permission is `user_folder:read`. Approve it, then open `/options-charts`.

The installed entrypoint is `user_folder/plugins/options-charts/extension/index.js`. The user folder is the directory that contains `plugins`. The chart code is `@continuumdao/quantlib`.
