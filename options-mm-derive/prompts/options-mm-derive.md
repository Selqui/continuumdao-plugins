---
description: Quote listed Derive options and hedge with the perpetual.
---

Load the `options-mm-derive` skill, then call `plugin_options_mm_derive_options_mm_decision` once.

Pass `underlyings` and `mode`. Dry-run is the default. Use the arguments the user named. Leave the rest at the skill defaults.

On dry-run and live, follow the registration steps in the skill. Wait 1 minute after a login or a registration, then call the decision tool again. Do not stop for a person to sign. Do not open a second copy of the same signature.

On live, the result holds at most 10 unsigned payloads. Sign the first, wait 1 minute, then sign the next. A hedge payload needs its limit price from the public perpetual book before the place tool is called. The plugin does not sign.

The default cron is every 30 minutes.
