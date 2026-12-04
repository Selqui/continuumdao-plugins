import { payoffFromTrades } from '@continuumdao/quantlib'

function finite(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function orderLegs(action) {
  const qty = finite(action.qty) > 0 ? finite(action.qty) : 1
  if (action.decision === 'open') {
    return [
      ...(action.bought ?? []).map((leg) => ({ ...leg, action: 'buy', quantity: leg.quantity ?? qty, premium: leg.price })),
      ...(action.sold ?? []).map((leg) => ({ ...leg, action: 'sell', quantity: leg.quantity ?? qty, premium: leg.price })),
    ]
  }
  if (action.decision !== 'close') return []
  return (action.legs ?? []).flatMap((leg) => {
    const premium = finite(leg.price) ?? (leg.action === 'buy' ? finite(leg.bid) : finite(leg.ask))
    if (premium == null || finite(leg.expiry) == null || finite(leg.strike) == null) return []
    return [{
      type: leg.type,
      strike: leg.strike,
      expiry: leg.expiry,
      action: leg.action === 'buy' ? 'sell' : 'buy',
      quantity: qty,
      premium,
      delta: leg.delta,
    }]
  })
}

/** Payoff of the first open, or else the first close, on a dry-run. */
export function dryRunFigure(market, spot, actions, when) {
  const list = Array.isArray(actions) ? actions : []
  const action = list.find((row) => row && row.decision === 'open') || list.find((row) => row && row.decision === 'close')
  if (!action || !(finite(spot) > 0)) return null
  const legs = orderLegs(action)
  if (!legs.length) return null
  return payoffFromTrades({
    underlying: market,
    spot,
    structure: action.structure || 'custom',
    legs,
    when,
    venue: 'derive',
  })
}

export function attachDryRunFigure(mode, payload) {
  if (mode !== 'dry-run' || !payload || !Array.isArray(payload.results)) return payload
  const figure = payload.results.map((row) => row && row.figure).find(Boolean)
  if (!figure) return payload
  return {
    ...payload,
    figure,
    results: payload.results.map((row) => {
      if (!row || !row.figure) return row
      const { figure: _omit, ...rest } = row
      return rest
    }),
  }
}
