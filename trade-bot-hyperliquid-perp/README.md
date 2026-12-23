# trade-bot-hyperliquid-perp

Decides a Hyperliquid perpetual from a market name, a candle window, and one technical analysis. A clear idea can open a position or close the one that is open. Optional rules can move the stop, trail it, add size, or remove size once price has moved from the entry toward the target. Dry-run and backtest use a paper balance. Live returns an unsigned payload. The plugin does not sign it and does not post it.

The word `message` posts an account note before that decision on dry-run and live. The note is the spot USDC still available, the perp account value, the unrealised profit or loss of its open perpetuals, and the open position on the market being traded. Omit `keygen` and that KeyGen is the preferred one for this chat. The same text goes to the KeyGen and, when a Telegram webhook is configured, to that operator chat. Backtest does not send it.

The market name does not have to be saved on the node. A contract address is rejected. Periods and entry settings come from `trade-desk.yaml`. Candlestick analysis and MACD crossover run inside the plugin. A separate request for a chart still uses the chart tools.

## Setup

On the other nodes in the group, open Node => AI Agent => Cron and set `auto-accept-sign-request` to Active and Instant. On this node, set `auto-sign-and-broadcast` to Active and Instant in the same place. A node can hold only one Instant job, so the accept job stays on the other nodes and the broadcast job stays on this one.

Each run checks only this node, the one where the command is entered. The check passes when `auto-sign-and-broadcast` is Active and Instant. It does not read the other nodes. If that job is not both Active and Instant, the result includes `setupNotice`. That text starts with the path `Node => AI Agent => Cron`, tells you to set `auto-accept-sign-request` to Active and Instant on the other nodes, and tells you to set `auto-sign-and-broadcast` on this node. It then says you may miss trades if you rely on a person, or on AI actionable agreement and broadcasting, which can be slow.

## Arguments

- `asset` — Hyperliquid market name, such as `BTC`. A `0x` contract address is rejected.
- `interval` — `1m`, `3m`, `5m`, `15m`, `30m`, `1h`, `2h`, `4h`, `8h`, `12h`, `1d`, `3d`, `1w`, `1M`.
- `candleCount` — number of candles. An integer of at least 2.
- `analysisType` — `trend_structure`, `elliott_waves`, `key_levels`, `key_level_fibonacci`, `divergence`, `range_volatility`, `bollinger_bands`, `donchian_breakout`, `supertrend`, `ichimoku`, `z_score`, `moving_averages`, `chart_patterns`, `momentum`, `candlestick_patterns`, `macd_crossover`.
- `mode` — `dry-run` (default), `backtest`, or `live`.
- `momentum` — omit it (default) or `on`. When on, an open must match the momentum idea. A close does not use it.
- `candlestick` — omit it (default) or `on`. When on, an open must match the candlestick idea. A close does not use it.
- `macd` — omit it (default) or `on`. When on, an open must match the MACD crossover idea: a bullish cross below zero after the pullback for a long, or the mirror above zero for a short. A close does not use it.
- `percent` — a positive number, default `50`. The fraction of the notional Hyperliquid will allow.
- `no-sale-candles` — a whole number, default `1`. An opposite idea does not close the position until this many candles have passed since it opened. The candle that contains the fill counts as none passed, so `1` keeps the position through that candle and the next candle can change direction. `0` allows a change on the opening candle. A stop, target, or liquidation still closes. A same-direction idea can still move the stop and target.
- `reclaim` — omit it to open as soon as the idea is clear. The trigger candle is candle 0. A whole number of bars is how long the open waits for a wick through the original invalidation and a candle close back through that level. If that many bars pass with no wick, or with no reclaim close, the idea is dropped. Once recorded, the wait keeps its own side, entry, invalidation, and target, even if a later run no longer sees that pattern. A triangle, wedge, or channel bounce opens on that run and clears any stored wait. A pennant or flag bounce opens on that run when the latest closed candle is still holding the near-side stop and has not spanned both sides. If that candle traded through the stop, or spanned both sides, the bounce waits for a later candle that closes back through the stop and closes in the bounce direction. The trade desk defines a bounce as `insideEntry: bounce`: while price is inside the pattern, the limit rests on the near edge. A bounce open keeps the idea target, the same target the pattern would use after a break on the far side.
- `stop-to-entry` — optional `XX YY`, such as `50 5`. `XX` is above 0 and at most 100. `YY` is 0 or more and below `XX`. Moves the stop once.
- `trailing-stop` — optional `XX YY`, such as `50 5`. Each value is above 0 and at most 100, and `YY` is below `XX`, so the trigger price stays ahead of the stop. Sets the stop back from the previous close, and tightens it on later closes.
- `add-to-position` — optional `XX YY`, such as `50 25`. Each value is above 0 and at most 100. Adds that percent of free collateral once.
- `remove-from-position` — optional `XX YY`, such as `75 50`. Each value is above 0 and at most 100. Closes that percent of the position once. `100` closes it.
- `message` — omit it, or include the word. On dry-run and live, the plugin posts the account note below before it fetches candles or decides. Backtest does not post.
- `keygen` — omit it to use the preferred KeyGen for this chat, or pass a KeyGen id. An Ethereum address is rejected. The plugin reads that KeyGen's leverage, perp account value, and open perpetual, and posts notes to that KeyGen. A live open is sized from the perp account value. An empty spot balance does not block it. The result includes `keyGenId` when this argument is set. Pass that id to the Hyperliquid build tools.

The four position rules need a target on the open position. `XX` is how far the previous candle close must travel from the entry toward that target. On a long from 10 to 20, `50` means the previous close is 15 or higher. On a short from 20 to 10, `50` means the previous close is 15 or lower.

## Account message

Include `message` on dry-run or live and the plugin reads the selected KeyGen on Hyperliquid before the analysis. Backtest skips that read and does not post, even when the word is present. The decision after a dry-run or live note is unchanged: dry-run stays on paper, and live still returns an unsigned payload.

The note has the account figures and the open position on the market being traded.

- **Spot USDC available** is the KeyGen spot USDC that is not on hold.
- **Perp account** is the Hyperliquid perp account value. A live open is sized from this figure.
- **Unrealised PnL** is the sum of unrealised profit or loss on open perpetual positions. Each position contributes its own unrealised PnL. A book with no open perpetual is `0.00`. Amounts are shown to two decimal places. A profit has a leading `+`.
- **Position** is the open perpetual on this market. It names long or short, the entry, the resting target, and the resting stop as the invalidation. The mark price is the current price. A market with no position says there is no currently open position. A resting unfilled entry is named on that same line, with the side, the entry, the invalidation, and the target. A missing target or stop is left off the line.

The text looks like this:

```text
trade-bot-hyperliquid-perp
Spot USDC available: 0.00. Perp account: 329.00. Unrealised PnL: +1.20.
BTC long. Entry 60399. Target 65000. Invalidation 59000. Price 61000.
```

That text is the body of a KeyGen message on the preferred KeyGen, so the other nodes receive it. Saving the thread needs `user_folder:write`, which this plugin declares. This plugin keeps one thread for each KeyGen address. The first note opens it. The title of that root message is `Hyperliquid account`. Every later note is a reply to that root, with no title, so it does not open a second thread. The root id is stored in `.position-state.json` on the node and is left out of the published archive. `keyGenThreadId` is that root. `keyGenMessageId` is the account note from this run. `positionMessageId` is the position reply when one was posted. If the root message has been deleted, the next note opens a new thread and later notes reply to that one.

A live run with no filled position still reads open orders. The same idea leaves the unfilled entry in place and does not open another. No clear idea leaves it in place as well. A clear idea in the same direction with a different entry, invalidation, or target cancels that entry and opens the new one on that run. The note says the order is updated and names the new prices and the trade idea. A clear idea in the other direction cancels that entry and does not open on that run. The attached stop and target go with the cancel. A later run can open once the cancel has broadcast.

A stop or target that fills between runs is reported on the next run. The note says Closed, then the side, the market, the fill, the entry, and the closed PnL, and the same text goes to Telegram. The first report looks back 24 hours.

When that run does not open, close, cancel, or adjust a position, a second reply on the same thread, and the same text to Telegram, is:

```text
trade-bot-hyperliquid-perp
No trade
Top idea: Head and Shoulders short.
The large pattern is registered. A smaller pattern sets the entry.
Large pattern:
Head and Shoulders short. Target price 42000. Confidence 0.753. Started 2026-12-08 09:00 UTC.
Current pattern: Head and Shoulders short. Target price 42000. Confidence 0.753. Started 2026-12-08 09:00 UTC.
Other candidate:
Falling Wedge long. Target price 53050. Confidence 0.614. Started 2026-12-18 11:00 UTC.
```

When that run opens, closes, or moves a stop, adds, or removes, the second note is posted on the same thread and the same text is sent to Telegram. A same-direction idea that changes the stop or the target posts that note on the thread and sends the same text to Telegram. The line names the market, the side, the entry, and each new price. Backtest does not post it. An open names the side, the market, the price, and the trade idea, such as Head and Shoulders or Double Bottom. A close, an add, and a remove name the side and the market. A stop move names the rule and the new stop. Several actions in one run are one reply, one line each.

```text
trade-bot-hyperliquid-perp
Open long BTC at 60399. Head and Shoulders.
Close short BTC at 59676.64.
Stop-to-entry BTC. Stop set to 60399.
Trailing-stop BTC. Stop set to 60472.
Add long BTC at 61101.
Remove short BTC at 59000.
BTC short levels. Entry 44512. New invalidation 47000. New target 39000.
Current pattern: Head and Shoulders short. Target price 39000. Confidence 0.819. Started 2026-12-08 09:00 UTC.
Other candidate:
Falling Wedge long. Target price 53050. Confidence 0.614. Started 2026-12-18 11:00 UTC.
BTC long order resting. Entry 45409. Invalidation 45364. Target 48092.
BTC long order cancelled. Entry 45409. Invalidation 45364. Target 48092.
BTC long order updated. New entry 46000. New invalidation 45000. New target 49000. Double Bottom.
```

`positionMessage` is that text. `positionMessageId` is the reply. `accountMessage` is still the spot, perp account, PnL, and open-position note.

The same account body is then sent with `sendTelegram`, which uses the node's Telegram webhook when one is configured. `telegramSent` is true when that send is accepted. When no Telegram webhook is configured, the KeyGen post still stands, `telegramSent` is false, and the decision continues. A Telegram send that fails for another reason is returned as `telegramError`. That does not cancel the decision. A failed KeyGen post does. The tool returns that error and does not continue to an order.

An inside bounce stop sits the desk invalidation offset beyond the entry trendline. With `invalidationOffsetMode` `atr`, that offset is `invalidationOffsetPct` percent of one ATR. A long stop is that distance below the line, and a short stop is that distance above it. An open position moves to that stop when it is tighter than the resting stop and still on the protective side of the mark.

A large chart pattern governs while the last close is still more than `approachFractionNear` and no more than `approachFractionFar` of its height from the break line. Those lines live under `classicPatterns` in `trade-desk.yaml`. Omitted, they stay one tenth and one fifth. A large pattern outside that band does not block. Two large patterns inside the band on opposite sides still block every entry. While one large pattern is inside the band, the order opens from a shorter pattern on that side. That shorter pattern sets the entry and the stop. The large pattern sets the target. With no large pattern inside the band, the shorter pattern trades in either direction. When an opposite large pattern is still in the picture, the order keeps the shorter pattern's own target. The no-trade note lists only the large patterns inside that band.

A position opened under a large pattern stays open when a later large pattern is the same direction. That run updates the target and leaves the stop and the size. When that pattern is gone, a same-direction large pattern that remains sets the target. With no large pattern left, one stop sits a quarter of an ATR beyond the current price and the position stays open. An opposite large pattern that is still in the picture leaves the stop and the target. A stop that is already tighter stays. Price at the stored target closes the position.

The plugin sends the account note to KeyGen and to Telegram. The no-trade note goes to both as well. It names the top idea, why it was not acted on, and any large patterns inside the approach band, one per line, in rank order, with its target price, confidence, and the date and time it started. When a shorter pattern is the trade, the note says whether that shorter pattern sets the entry and the stop, and whether the target comes from the larger pattern or stays the own target of the shorter pattern. When an opposite large pattern is still in the picture and a position is already open, the note says the stop and the target stay. It then names the current pattern and each other candidate, with that pattern's target price, confidence, and the date and time it started. Every position reply goes to both: an open, a close, a stop move, an add, a remove, a level update, a resting order, a cancel, and an update of a resting order. A level update names the entry, the new invalidation, and the new target, then the same large-pattern and target lines, then the current pattern and each other candidate, with that pattern's target price, confidence, and the date and time it started. An open does the same after the side, the market, the price, and the trade idea. A resting unfilled entry, and a cancel of one, name the entry, the invalidation, and the target. An update of a resting order names the new entry, the new invalidation, the new target, and the trade idea. The agent should quote `accountMessage` and `positionMessage`, and should not post a second copy of either.

```text
/trade-bot-hyperliquid-perp BTC 4h 200 supertrend message
```

`message` can sit with the other words. Live posts the note, then returns an unsigned payload when the idea calls for one:

```text
/trade-bot-hyperliquid-perp ETH 4h 200 supertrend live message
```

The same word on a backtest does not post:

```text
/trade-bot-hyperliquid-perp ETH 4h 200 supertrend backtest 50 message
```

## Examples

A dry-run is the default. This asks for the current ETH idea on 200 candles of 4h supertrend and does not place a paper trade:

```text
/trade-bot-hyperliquid-perp ETH 4h 200 supertrend
```

A backtest replays the idea across the window. This paper-trades BTC on 400 candles of 4h chart patterns, using half of the notional the account can support:

```text
/trade-bot-hyperliquid-perp BTC 4h 400 chart_patterns backtest 50
```

`momentum`, `candlestick`, and `macd` gate opens only. This requires all three confirmations before a donchian open, and still closes on an opposite idea:

```text
/trade-bot-hyperliquid-perp BTC 30m 400 donchian_breakout backtest momentum candlestick macd
```

Live reads the KeyGen position and returns an unsigned payload when the idea calls for one. An open is a GTC limit at the trade idea entry. A dry-run or live open is skipped when the offer at that entry is at least the order size. That open also reads the mark again just before the order is returned. A long is skipped when that mark is not above the stop. A short is skipped when that mark is not below the stop. A book or mark that cannot be read skips the open too. The note names what happened and is posted to the KeyGen and to Telegram, including when `message` is off. Backtest does not make those checks. Pass `reclaim` to record that open first and place it later, after a wick through the original invalidation and a candle close back through that level. The stored wait keeps those original prices if the pattern later breaks or another idea appears. A triangle, wedge, or channel bounce opens on that run and clears any stored wait. A pennant or flag bounce opens on that run when the latest closed candle is still holding the near-side stop and has not spanned both sides. If that candle traded through the stop, or spanned both sides, the bounce waits for a later candle that closes back through the stop and closes in the bounce direction. That bounce keeps the idea target, the same target the pattern would use after a break on the far side. The reclaim limit is the latest closed candle close, or the current price when that is better and still back through the original invalidation. A long may be above the original entry, and a short may be below it. The stop is then the sweep wick itself: the lowest swept price for a long, and the highest swept price for a short. The target is included when it is still beyond the new entry. A stop is a market trigger. A candlestick idea often has a stop and no target. An opposite idea cancels the resting stop and target, then closes with an immediate-or-cancel order one percent through the mark. If that close does not fill, the next run sends it again until the position is flat or a new idea is in the same direction:

```text
/trade-bot-hyperliquid-perp HYPE 1h 200 z_score live
```

The same command can carry position rules. Words come in any order. A bare number is `percent`. Each rule takes the two numbers that follow it:

```text
/trade-bot-hyperliquid-perp BTC 30m 400 donchian_breakout backtest 50 stop-to-entry 50 5 trailing-stop 50 5 add-to-position 60 25 remove-from-position 80 40
```

### Stop to entry

`stop-to-entry 50 5` runs once. Entry 10 and target 20 put the long stop at `10 + 5% × (20 − 10) = 10.5` after a previous close of 15 or higher. Entry 20 and target 10 put the short stop at `20 − 5% × (20 − 10) = 19.5` after a previous close of 15 or lower.

```text
/trade-bot-hyperliquid-perp ETH 30m 400 supertrend backtest stop-to-entry 50 5
```

### Trailing stop

`trailing-stop 50 5` measures the same 50% trip, then sets the stop back from that close by 5% of the entry-to-target range. The second percent has to be below the first, so that trigger price stays ahead of the stop. Entry 10, target 20, and a close of 15 put a long stop at `15 − 0.5 = 14.5`. A later close of 16 moves it to 15.5. A close that would loosen it leaves the stop where it is. The short from 20 to 10, with a close of 15, puts the stop at 15.5.

```text
/trade-bot-hyperliquid-perp BTC 15m 400 supertrend backtest trailing-stop 50 5
```

### Add and remove

`add-to-position 50 25` adds 25% of the collateral still free under the same notional cap, once the previous close has covered half the distance to the target. `remove-from-position 75 50` later closes half of the position. `remove-from-position 75 100` closes all of it.

```text
/trade-bot-hyperliquid-perp BTC 1h 300 donchian_breakout backtest add-to-position 50 25 remove-from-position 75 50
```

A backtest ledger row records `candle`, the 1-based number of that event in the window. 1 is the oldest candle. The fill is `opened`. A stop move is `stop-to-entry` or `trailing-stop`, an add is `add`, and a partial remove is `remove`. A remove of the whole position closes the trade with reason `remove`. A position still open at the end also has a final `open` row.

![Decision matrix](./decision-matrix.svg)

Version **v1.3.5**.
