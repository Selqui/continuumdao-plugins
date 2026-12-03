---
name: options-charts
description: Draw payoff, smile, volatility surface, term structure, 25-delta, and open-interest charts from the stored options database.
---

# options-charts

The tool is `plugin_options_charts_show_options_chart`. Loading this skill puts that name on the tool list. Call it next, once. It is not a Continuum catalog tool, so do not search the catalog and do not activate a tool group. If this skill is already in the turn, do not call `agent_load_skill` again.

`chart` is one of `payoff`, `smile`, `smile3d`, `surface`, `surfaceFit`, `term`, `risk`, `oiStrike`, `oiExpiry`. `venue` defaults to `derive`. `underlying` is the currency, such as `ETH`.

The tool returns a figure document. The node draws it. Do not draw SVG or HTML. Do not call the tool again for a button click. The figure window sends the next action itself.

Previous and Next step one stored snapshot. Charts that are one expiry also have Previous expiry and Next expiry. The fitted surface opens as the whole surface. Slice shows one expiry. Open interest is read from the ticker when the snapshot has it. A snapshot without that field still draws the other charts.

This plugin reads `user_folder/data/databases/options.sqlite`. It does not write that file. It does not read candle data. It does not sign.
