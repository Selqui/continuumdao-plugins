/*
 * Smile and smirk from a chain of implied vols.
 * A weight of open interest or volume needs those fields on the rows.
 * SVI is fit on an expiry with at least six strikes. A thinner slice keeps the slope.
 */

import { fitSvi, sviVolatility } from './svi.js'

function finite(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function weightOf(row, weight) {
  if (weight === 'openInterest') return finite(row.openInterest)
  if (weight === 'volume') return finite(row.volume)
  return 1
}

function liquidityPresent(rows) {
  return rows.some((row) => finite(row.volume) != null || finite(row.openInterest) != null)
}

function slopeOf(points, weightName) {
  let total = 0
  let xBar = 0
  let yBar = 0
  const used = []
  for (const point of points) {
    const x = finite(point.logMoneyness)
    const y = finite(point.iv)
    const w = weightName === 'none' ? 1 : weightOf(point, weightName)
    if (x == null || y == null || !(w > 0)) continue
    used.push({ x, y, w })
    total += w
    xBar += w * x
    yBar += w * y
  }
  if (!(total > 0) || used.length < 2) return { slope: null, totalWeight: total }
  xBar /= total
  yBar /= total
  let num = 0
  let den = 0
  for (const point of used) {
    const dx = point.x - xBar
    num += point.w * dx * (point.y - yBar)
    den += point.w * dx * dx
  }
  return { slope: den > 0 ? num / den : null, totalWeight: total }
}

function nearest(points, type, target) {
  let best = null
  for (const point of points) {
    if (point.type !== type || finite(point.delta) == null || finite(point.iv) == null) continue
    const distance = Math.abs(point.delta - target)
    if (!best || distance < best.distance) best = { distance, iv: point.iv }
  }
  if (!best || best.distance > 0.1) return null
  return best.iv
}

function preparedSvi(sviByExpiry, key) {
  if (!sviByExpiry) return null
  if (sviByExpiry.has(key)) return sviByExpiry.get(key)
  const text = key == null || key === 'none' ? 'none' : String(key)
  if (sviByExpiry.has(text)) return sviByExpiry.get(text)
  return { svi: null, reason: 'thin smile' }
}

function pointFrom(row) {
  const strike = finite(row.strike)
  const ref = finite(row.forward) ?? finite(row.index) ?? finite(row.spot)
  const iv = finite(row.iv)
  const logMoneyness = strike > 0 && ref > 0 ? Math.log(strike / ref) : null
  return {
    instrumentName: row.instrumentName ?? null,
    type: row.type ?? null,
    strike,
    expiry: finite(row.expiry),
    moneyness: strike > 0 && ref > 0 ? strike / ref : null,
    logMoneyness,
    iv,
    ivVenue: finite(row.ivVenue),
    ivMark: finite(row.ivMark),
    delta: finite(row.delta),
    volume: finite(row.volume),
    openInterest: finite(row.openInterest),
    forward: finite(row.forward) ?? ref,
    time: finite(row.time),
  }
}

/**
 * One smile per expiry. weight is none, openInterest, or volume.
 * minOpenInterest and minVolume drop thin strikes when liquidity fields exist.
 */
export function optionSmile(rows, options = {}) {
  const weight = options.weight ?? 'none'
  if (weight !== 'none' && weight !== 'openInterest' && weight !== 'volume') {
    throw new Error('weight must be none, openInterest, or volume.')
  }
  const minOpenInterest = options.minOpenInterest == null ? null : Number(options.minOpenInterest)
  const minVolume = options.minVolume == null ? null : Number(options.minVolume)
  const source = rows ?? []
  const hasLiquidity = liquidityPresent(source)
  const floorAsked = minOpenInterest != null || minVolume != null
  const weightAsked = weight !== 'none'
  let reason = null
  if ((weightAsked || floorAsked) && !hasLiquidity) {
    reason = 'no liquidity fields'
  }
  let skipped = 0
  const kept = []
  for (const row of source) {
    const thin = hasLiquidity && (
      (minOpenInterest != null && !(finite(row.openInterest) >= minOpenInterest))
      || (minVolume != null && !(finite(row.volume) >= minVolume))
    )
    if (thin) {
      skipped += 1
      continue
    }
    const point = pointFrom(row)
    if (point.iv == null || point.strike == null) continue
    kept.push(point)
  }
  const byExpiry = new Map()
  for (const point of kept) {
    const key = point.expiry ?? 'none'
    const list = byExpiry.get(key) ?? []
    list.push(point)
    byExpiry.set(key, list)
  }
  const expiries = [...byExpiry.entries()].map(([key, points]) => {
    points.sort((a, b) => a.strike - b.strike || String(a.type).localeCompare(String(b.type)))
    const fit = slopeOf(points, reason ? 'none' : weight)
    const callIv = nearest(points, 'call', 0.25)
    const putIv = nearest(points, 'put', -0.25)
    const sviFit = preparedSvi(options.sviByExpiry, key) ?? fitSvi(points, { now: options.now ?? null })
    const expiry = {
      expiry: key === 'none' ? null : Number(key),
      points,
      slope: fit.slope,
      totalWeight: fit.totalWeight,
      riskReversal25: callIv != null && putIv != null ? callIv - putIv : null,
      svi: sviFit.svi,
      sviReason: sviFit.reason,
    }
    if (options.quoteStrikes) {
      expiry.quoted = options.quoteStrikes.map((strike) => ({
        strike: Number(strike),
        iv: sviFit.svi && Number(strike) > 0
          ? sviVolatility({ strike, forward: sviFit.svi.forward, time: sviFit.svi.time, ...sviFit.svi })
          : null,
      }))
    }
    return expiry
  })
  expiries.sort((a, b) => (a.expiry ?? 0) - (b.expiry ?? 0))
  return {
    weight: reason ? 'none' : weight,
    requestedWeight: weight,
    applied: reason == null,
    reason,
    skipped,
    expiries,
  }
}
