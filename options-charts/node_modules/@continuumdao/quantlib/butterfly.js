/*
 * Strike interval whose undiscounted call prices are arbitrage-free.
 * QuantLib: SmileSectionUtils::af in ql/termstructures/volatility/smilesectionutils.cpp.
 * A call slope must sit between -1 and 0, and must not decrease in strike.
 */

import { black76 } from './black.js'

function finite(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function callPrice(forward, strike, vol, time) {
  return black76({ type: 'call', strike, forward, vol, time, rate: 0 }).price
}

function slope(calls, strikes, left, right) {
  return (calls[right] - calls[left]) / (strikes[right] - strikes[left])
}

/** True when the call segment through i stays convex and inside [-1, 0]. */
function arbitrageFree(calls, strikes, i0, i, i1) {
  if (i === 0) return true
  const im = i - 1 >= i0 ? i - 1 : 0
  if (!(strikes[i] > strikes[im])) return false
  const q1 = slope(calls, strikes, im, i)
  if (q1 < -1 || q1 > 0) return false
  if (i >= i1) return true
  if (!(strikes[i + 1] > strikes[i])) return false
  const q2 = slope(calls, strikes, i, i + 1)
  return q1 <= q2 && q2 <= 0
}

/**
 * Drop wings that break call convexity.
 * rows need strike, iv, forward, and time. Returns the kept rows.
 * Fewer than two strikes in the arbitrage-free region returns [].
 */
export function butterflyStrikes(rows) {
  const byStrike = new Map()
  for (const row of rows ?? []) {
    const strike = finite(row.strike)
    const iv = finite(row.iv)
    const forward = finite(row.forward) ?? finite(row.index)
    const time = finite(row.time)
    if (!(strike > 0) || !(iv > 0) || !(forward > 0) || !(time > 0)) continue
    const prev = byStrike.get(strike)
    if (!prev) byStrike.set(strike, { ...row, strike, iv, forward, time })
  }
  const ordered = [...byStrike.values()].sort((a, b) => a.strike - b.strike)
  if (ordered.length < 2) return []
  const strikes = ordered.map((row) => row.strike)
  const forward = ordered[0].forward
  const calls = ordered.map((row) => callPrice(row.forward, row.strike, row.iv, row.time))
  let center = 0
  for (let i = 1; i < strikes.length; i += 1) {
    if (Math.abs(strikes[i] - forward) < Math.abs(strikes[center] - forward)) center = i
  }
  let left = center
  let right = center
  let done = false
  while (!done) {
    done = true
    let free = true
    while (free && right < strikes.length - 1) {
      right += 1
      free = arbitrageFree(calls, strikes, left, right, right)
        && arbitrageFree(calls, strikes, left, right - 1, right)
    }
    if (!free) right -= 1
    free = true
    while (free && left > 1) {
      left -= 1
      free = arbitrageFree(calls, strikes, left, left, right)
        && arbitrageFree(calls, strikes, left, left + 1, right)
    }
    if (!free) left += 1
    if (right < left) right = left
    if (left > 1) {
      ordered.splice(left - 1, 1)
      strikes.splice(left - 1, 1)
      calls.splice(left - 1, 1)
      left -= 1
      if (right > 0) right -= 1
      done = false
    }
    if (right < strikes.length - 1) {
      ordered.splice(right + 1, 1)
      strikes.splice(right + 1, 1)
      calls.splice(right + 1, 1)
      if (right > 0) right -= 1
      done = false
    }
  }
  if (!(right > left)) return []
  return ordered.slice(left, right + 1)
}
