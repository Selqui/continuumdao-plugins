---
description: Show a stored options chart in the figure window.
argument-hint: <underlying> [payoff|smile|smile3d|surface|surfaceFit|heston|term|risk|oiStrike|oiExpiry] <derive|rysk|paradex> [structure <name>] [size <n>] [legs <spec>] [slice]
---

Load the `options-charts` skill, then call `plugin_options_charts_show_options_chart` once.

The command line is: ${ARGUMENTS:-}

The first word is the underlying, such as `ETH`. Pass it as `underlying`. If it is missing, stop and ask.

The chart word is `payoff`, `smile`, `smile3d`, `surface`, `surfaceFit`, `heston`, `term`, `risk`, `oiStrike`, or `oiExpiry`. Pass it as `chart`. If none is present, stop and ask.

Read the rest from the left. Leave a named argument off when its word is absent.

- `derive`, `rysk`, or `paradex` sets `venue`. If none is present, stop and ask. Do not assume Derive.
- `structure` takes the next word. Pass it as `action.inputs.structure`. Absent, a payoff uses `call`.
- `size` takes the next number. Pass it as `action.inputs.size`. Absent, a payoff uses 1.
- `legs` takes the following words up to the next argument word. Pass them as `action.inputs.legs`. Each leg is `call` or `put`, an optional `YYYYMMDD` expiry, a strike, and a size, such as `call 20261211 165 -1`. A leg without the date uses the selected expiry.
- The word `slice` sets `action.inputs.view` to `slice`. Absent, a fitted surface or a Heston surface opens in 3D.

Leave `action` off when none of `structure`, `size`, `legs`, or `slice` is present. Leave `action.button` empty. The figure window sends later clicks.
