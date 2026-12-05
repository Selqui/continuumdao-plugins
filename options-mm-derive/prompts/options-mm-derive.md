---
description: Quote listed Derive options and hedge with the perpetual.
argument-hint: <underlyings> [dry-run|backtest|live] [message] [fullBook] [halfSpread <points>] [percent <share>] [quoteNames <count>] [minDelta <floor>] [maxDelta <cap>] [targetDelta <delta>] [expiryStartDays <days>] [expiryDurationDays <days>] [minResidual <delta>] [outerResidual <delta>] [keygen <id>] [tradingAccount <id>] [perpLimitPrice <price>]
---

Load the `options-mm-derive` skill, then call `plugin_options_mm_derive_options_mm_decision` once.

The command line is: ${ARGUMENTS:-}

The first words are Derive names, such as `ETH` or `ETH, SOL`. Stop that list at `dry-run`, `backtest`, `live`, `fullBook`, or a named argument below. Pass the names as `underlyings`. If no name is present, stop and ask.

Read the rest from the left. Leave a named argument off when its word is absent.

- `dry-run`, `backtest`, and `live` choose `mode`. If none is present, use `dry-run`.
- The word `message` sets `message` true. Absent, post nothing.
- The word `fullBook` sets `fullBook` true.
- `halfSpread` takes the next number. Pass it as `halfSpread`. Absent, the plugin uses 1.
- `percent` takes the next number. Pass it as `percent`. Absent, the plugin uses 5.
- `quoteNames` takes the next number. Pass it as `quoteNames`. Absent, the plugin uses 1. `fullBook` ignores it.
- `minDelta` takes the next number. Pass it as `minDelta`. Absent, the plugin uses 0.05.
- `maxDelta` takes the next number. Pass it as `maxDelta`. Absent, the plugin uses 0.95.
- `targetDelta` takes the next number. Pass it as `targetDelta`. Absent, the plugin uses 0.25. This chooses the option. The perpetual hedge stays at zero.
- `expiryStartDays` takes the next number. Pass it as `expiryStartDays`. Absent, the plugin uses 7.
- `expiryDurationDays` takes the next number. Pass it as `expiryDurationDays`. Absent, the plugin uses 179.
- `minResidual` takes the next number. Pass it as `minResidual`. Absent, the plugin uses 0.
- `outerResidual` takes the next number. Pass it as `outerResidual`. Absent, there is no outer band.
- `keygen` takes the next token, the KeyGen id. Pass it as `keygen`. Omit it for the preferred KeyGen.
- `tradingAccount` takes the next number, the Derive subaccount id. Pass it as `tradingAccount`. Omit it and live uses the first subaccount.
- `perpLimitPrice` takes the next number. Pass it as `perpLimitPrice`, with one underlying. Omit it on the first live call.

On dry-run and live, follow the registration steps in the skill. Wait 1 minute after a login or a registration, then call the decision tool again. Do not stop for a person to sign. Do not open a second copy of the same signature.

On live, sign the batch only when it has `signatures`. An empty `payloads` list means the resting quotes still stand. When the perpetual order has no limit price, call this decision tool again with `perpLimitPrice` from the public book, then compose. A cancel, when one is present, is a separate signature. The plugin does not sign.

When `message` is true, dry-run and live post one note. Backtest does not, even when the word is present. Do not call `send_keygen_message` or `send_telegram_message`. The first KeyGen post opens one thread titled `options-mm-derive`. Later posts reply on it. Quote `messages`. If `telegramSent` is true, say Telegram received the same text. If `keyGenError` or `telegramError` is set, quote it. The decision still stands.

The default cron is every 30 minutes.
