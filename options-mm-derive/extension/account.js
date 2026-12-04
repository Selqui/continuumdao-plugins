/**
 * The live pass works from one Derive subaccount.
 * Omit tradingAccount and the first id is used. That first id is the empty fallback when a trading account also exists.
 */

function finite(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/**
 * Room for a new order. Derive's initial_margin is the margin credit still available:
 * a trade is rejected when that figure would fall through zero. On a cash account it
 * equals the deposit, so subtracting it from the account value leaves about zero.
 */
export function spendableCollateral(margin) {
  const health = finite(margin && margin.initialMargin)
  if (health != null) return health
  const free = finite(margin && margin.freeOnEquity)
  return free != null ? free : 0
}

export function tradingSubaccount(subaccounts, requested) {
  const ids = (subaccounts ?? [])
    .map((id) => Number(id))
    .filter((id) => Number.isInteger(id) && id > 0)
  if (!ids.length) return { error: 'No Derive subaccount, so collateral cannot be read.' }
  if (requested == null) return { subaccountId: ids[0] }
  const wanted = Number(requested)
  if (!Number.isInteger(wanted) || wanted <= 0) {
    return { error: 'tradingAccount must be a Derive subaccount id.' }
  }
  if (!ids.includes(wanted)) {
    return { error: `tradingAccount ${wanted} is not one of this KeyGen's subaccounts: ${ids.join(', ')}.` }
  }
  return { subaccountId: wanted }
}
