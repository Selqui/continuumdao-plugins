import { payoffFromTrades } from '@continuumdao/quantlib'

function finite(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function spotOf(rows) {
  for (const row of rows ?? []) {
    const spot = finite(row?.index) ?? finite(row?.forward) ?? finite(row?.spot)
    if (spot > 0) return spot
  }
  return null
}

/** Payoff of the option quotes a dry-run would place or replace. The hedge is a perpetual, so it stays off the chart. */
export function dryRunFigure(currency, rows, decision) {
  const byName = new Map((decision?.contracts ?? []).map((row) => [row.instrumentName, row]))
  const legs = []
  for (const action of decision?.actions ?? []) {
    if (action.kind !== 'place' && action.kind !== 'replace') continue
    const contract = byName.get(action.instrumentName)
    const amount = finite(action.amount)
    if (!contract || !(amount > 0) || finite(contract.strike) == null) continue
    legs.push({
      type: contract.type,
      strike: contract.strike,
      expiry: contract.expiry,
      size: action.side === 'sell' ? -amount : amount,
      premium: finite(action.limitPrice) ?? 0,
      delta: contract.delta,
    })
  }
  const spot = spotOf(rows)
  if (!legs.length || !(spot > 0)) return null
  return payoffFromTrades({
    underlying: currency,
    spot,
    structure: 'quotes',
    legs,
    venue: 'derive',
  })
}
