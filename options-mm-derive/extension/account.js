/**
 * The live pass works from one Derive subaccount.
 * Omit tradingAccount and the first id is used. That first id is the empty fallback when a trading account also exists.
 */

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
