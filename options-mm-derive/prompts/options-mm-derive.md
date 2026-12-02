---
description: Quote listed Derive options and hedge with the perpetual.
---

Load the `options-mm-derive` skill, then call `plugin_options_mm_derive_options_mm_decision` once.

Pass `underlyings` and `mode`. Dry-run is the default. Use the arguments the user named. Leave the rest at the skill defaults.

On dry-run and live, follow the registration steps in the skill. Wait 1 minute after a login or a registration, then call the decision tool again. Do not stop for a person to sign. Do not open a second copy of the same signature.

On live, the quotes and the hedge are one batch payload. When it has `signatures`, call `create_compose_eip712_multi_sign_request` once with those arguments. When the perpetual order has no limit price, call this decision tool again with `perpLimitPrice` from the public book, then compose. A cancel, when one is present, is a separate signature. The plugin does not sign.

The default cron is every 30 minutes.
