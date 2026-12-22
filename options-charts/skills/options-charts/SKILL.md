---
name: options-charts
description: Draw payoff, smile, volatility surface, term structure, 25-delta, and open-interest charts from the stored options database.
---

# options-charts

The tool is `plugin_options_charts_show_options_chart`. Loading this skill puts that name on the tool list. Call it next, once. It is not a Continuum catalog tool, so do not search the catalog and do not activate a tool group. If this skill is already in the turn, do not call `agent_load_skill` again.

## Arguments

- `underlying` is the currency, such as `ETH`. Required.
- `chart` is `payoff`, `smile`, `smile3d`, `surface`, `surfaceFit`, `heston`, `term`, `risk`, `oiStrike`, or `oiExpiry`. Required.
- `venue` is `derive`, `rysk`, or `paradex`. Required. If it is missing, stop and ask. Do not assume Derive. Paradex snapshots are the stored BTC and ETH books.
- `structure` is the payoff. `call`, `put`, `vertical`, `straddle`, `strangle`, `riskReversal`, `butterfly`, `ironCondor`, or `custom`. The default is `call`.
- `size` multiplies every payoff leg. The default is 1.
- `legs` is the custom payoff text. Each leg is `call` or `put`, an optional `YYYYMMDD` expiry, a strike, and a size, such as `call 20261211 165 -1, call 20270115 190 1`. A leg without the date uses the selected expiry. The figure window can edit each leg and sends the edited text back.
- `slice` opens one expiry of the fitted surface or the Heston surface. Omit it for the 3D surface.

Pass `structure`, `size`, `legs`, and `view` (`slice`) inside `action.inputs`. Omit `action` when those words are absent.

The tool returns a figure document. The node draws it. Do not draw SVG or HTML. Do not call the tool again for a button click. The figure window sends the next action itself.

Previous and Next step one stored snapshot. Charts that are one expiry also have Previous expiry and Next expiry. Every chart except the payoff and the open-interest charts has From, To, and Skip. Apply redraws that range. At most 36 snapshots are kept. Smile history draws one curve for each of them. Open interest by strike and by expiry open on the latest snapshot. Their Date box jumps to the latest snapshot on that day, and Step is how many snapshots Previous and Next move. The fitted surface opens as the whole surface. Slice shows one expiry. Open interest is read from the ticker when the snapshot has it. A snapshot without that field still draws the other charts.

This plugin reads `user_folder/data/databases/options.sqlite`. It does not write that file. It does not read candle data. It does not sign.
