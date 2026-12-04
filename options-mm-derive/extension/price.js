/**
 * Derive signs a limit as an 18-decimal integer and rejects more than 12 decimal places.
 * The price must also be a multiple of the instrument tick. Bids round down, asks round up.
 */

function finite(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function decimalPlaces(value) {
  const text = String(value)
  if (/e/i.test(text)) return 12
  const dot = text.indexOf('.')
  return dot < 0 ? 0 : Math.min(text.length - dot - 1, 12)
}

/** A tick multiple, or null when the bid would be zero. Without a tick, 12 decimal places. */
export function snapToTick(price, tick, side) {
  const px = finite(price)
  if (!(px > 0)) return null
  const step = finite(tick)
  if (!(step > 0)) {
    const places = Math.min(decimalPlaces(px), 12)
    const text = px.toFixed(places).replace(/0+$/, '').replace(/\.$/, '')
    const trimmed = Number(text)
    return trimmed > 0 ? trimmed : null
  }
  const places = decimalPlaces(step)
  const scale = 10 ** (places + 6)
  const stepUnits = Math.round(step * scale)
  const priceUnits = Math.round(px * scale)
  if (!(stepUnits > 0)) return null
  const ratio = priceUnits / stepUnits
  const units = side === 'sell' ? Math.ceil(ratio - 1e-9) : Math.floor(ratio + 1e-9)
  if (!(units > 0)) return null
  return Number((units * step).toFixed(places))
}

export function priceText(price, tick) {
  const n = finite(price)
  if (n == null) return null
  const places = finite(tick) > 0 ? decimalPlaces(tick) : Math.min(decimalPlaces(n), 12)
  const text = n.toFixed(places)
  if (!text.includes('.')) return text
  return text.replace(/0+$/, '').replace(/\.$/, '')
}

/**
 * Live quotes and the perp limit use the venue tick.
 * tickFor(name) returns that tick, or null when the instrument cannot be read.
 * A contract whose bid rounds to zero is left unordered.
 */
export async function snapLiveLimits(decision, perpLimitPrice, tickFor) {
  const actions = Array.isArray(decision && decision.actions) ? decision.actions : []
  const names = new Set()
  for (const action of actions) {
    if (!action || !action.instrumentName) continue
    if (action.limitPrice != null || action.kind === 'hedge') names.add(String(action.instrumentName).toUpperCase())
  }
  const ticks = new Map()
  for (const name of names) {
    let tick = null
    try {
      tick = await tickFor(name)
    } catch {
      tick = null
    }
    ticks.set(name, finite(tick) > 0 ? Number(tick) : null)
  }
  const dropped = new Set()
  for (const action of actions) {
    if (!action || action.limitPrice == null || action.kind === 'hedge' || action.kind === 'cancel') continue
    const name = String(action.instrumentName || '').toUpperCase()
    const tick = ticks.get(name)
    action.tick = tick
    const snapped = snapToTick(action.limitPrice, tick, action.side)
    if (snapped == null) {
      dropped.add(name)
      continue
    }
    action.limitPrice = snapped
  }
  if (decision) {
    decision.actions = actions.filter((action) => {
      if (!action || action.kind === 'hedge' || action.kind === 'cancel') return true
      return !dropped.has(String(action.instrumentName || '').toUpperCase())
    })
  }
  let perp = finite(perpLimitPrice)
  const hedge = (decision && decision.actions || []).find((action) => action && action.kind === 'hedge')
  if (hedge && perp != null) {
    const tick = ticks.get(String(hedge.instrumentName || '').toUpperCase())
    hedge.tick = tick
    perp = snapToTick(perp, tick, hedge.side)
  }
  return perp
}
