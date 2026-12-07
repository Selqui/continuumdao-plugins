/*
 * Barone-Adesi and Whaley American approximation (1987).
 * QuantLib: ql/pricingengines/vanilla/baroneadesiwhaleyengine.cpp
 */

import { normalCdf, normalPdf } from './normal.js'
import { black76 } from './black.js'

function typeSign(type) {
  const name = String(type ?? '').toLowerCase()
  if (name === 'call' || name === 'c') return 1
  if (name === 'put' || name === 'p') return -1
  throw new Error('type must be call or put.')
}

function blackUndiscounted(sign, strike, forward, stdDev) {
  return black76({
    type: sign > 0 ? 'call' : 'put',
    strike,
    forward,
    vol: stdDev,
    time: 1,
    rate: 0,
  }).price
}

function criticalPrice(sign, strike, riskFreeDiscount, dividendDiscount, variance) {
  const n = 2 * Math.log(dividendDiscount / riskFreeDiscount) / variance
  const m = -2 * Math.log(riskFreeDiscount) / variance
  const bT = Math.log(dividendDiscount / riskFreeDiscount)
  const root = Math.sqrt((n - 1) * (n - 1) + 4 * m)
  let qu
  let su
  let si
  if (sign > 0) {
    qu = (-(n - 1) + root) / 2
    su = strike / (1 - 1 / qu)
    const h = -(bT + 2 * Math.sqrt(variance)) * strike / (su - strike)
    si = strike + (su - strike) * (1 - Math.exp(h))
    if (!(si > strike) || !Number.isFinite(si)) si = su
  } else {
    qu = (-(n - 1) - root) / 2
    su = strike / (1 - 1 / qu)
    const h = (bT - 2 * Math.sqrt(variance)) * strike / (strike - su)
    si = su + (strike - su) * Math.exp(h)
    if (!(si > 0 && si < strike) || !Number.isFinite(si)) si = su
  }

  const kFactor = Math.abs(riskFreeDiscount - 1) > 1e-12
    ? -2 * Math.log(riskFreeDiscount) / (variance * (1 - riskFreeDiscount))
    : 2 / variance
  const qRoot = Math.sqrt((n - 1) * (n - 1) + 4 * kFactor)
  const q = sign > 0 ? (-(n - 1) + qRoot) / 2 : (-(n - 1) - qRoot) / 2
  const tolerance = 1e-6
  for (let iter = 0; iter < 80; iter += 1) {
    const forwardSi = si * dividendDiscount / riskFreeDiscount
    const d1 = (Math.log(forwardSi / strike) + 0.5 * variance) / Math.sqrt(variance)
    const temp = blackUndiscounted(sign, strike, forwardSi, Math.sqrt(variance)) * riskFreeDiscount
    const nd = sign > 0 ? normalCdf(d1) : normalCdf(-d1)
    const np = sign > 0 ? normalPdf(d1) : normalPdf(-d1)
    let lhs
    let rhs
    let bi
    if (sign > 0) {
      lhs = si - strike
      rhs = temp + (1 - dividendDiscount * nd) * si / q
      bi = dividendDiscount * nd * (1 - 1 / q) + (1 - dividendDiscount * np / Math.sqrt(variance)) / q
    } else {
      lhs = strike - si
      rhs = temp - (1 - dividendDiscount * nd) * si / q
      bi = -dividendDiscount * nd * (1 - 1 / q) - (1 + dividendDiscount * np / Math.sqrt(variance)) / q
    }
    if (Math.abs(lhs - rhs) / strike <= tolerance) break
    if (sign > 0) si = (strike + rhs - bi * si) / (1 - bi)
    else si = (strike - rhs + bi * si) / (1 + bi)
    if (!Number.isFinite(si) || si <= 0) {
      si = su
      break
    }
  }
  return si
}

/** American price. When early exercise is never optimal this is the European price. */
export function baroneAdesiWhaley(input) {
  const sign = typeSign(input.type)
  const strike = Number(input.strike)
  const spot = Number(input.spot)
  const vol = Number(input.vol)
  const time = Number(input.time)
  const rate = input.rate == null ? 0 : Number(input.rate)
  const dividend = input.dividend == null ? 0 : Number(input.dividend)
  if (!(strike > 0)) throw new Error('strike must be positive.')
  if (!(spot > 0)) throw new Error('spot must be positive.')
  if (!(vol >= 0)) throw new Error('vol must be non-negative.')
  if (!(time >= 0)) throw new Error('time must be non-negative.')

  const variance = vol * vol * time
  const dividendDiscount = Math.exp(-dividend * time)
  const riskFreeDiscount = Math.exp(-rate * time)
  const forward = spot * dividendDiscount / riskFreeDiscount
  const european = black76({
    type: input.type,
    strike,
    forward,
    vol,
    time,
    rate,
  }).price

  const callNever = dividendDiscount >= 1 && dividendDiscount >= riskFreeDiscount && sign > 0
  const putNever = riskFreeDiscount >= 1 && riskFreeDiscount >= dividendDiscount && sign < 0
  if (callNever || putNever || !(variance > 1e-14)) {
    const intrinsic = Math.max(sign * (spot - strike), 0)
    return { price: Math.max(european, variance > 1e-14 ? european : intrinsic) }
  }

  const sk = criticalPrice(sign, strike, riskFreeDiscount, dividendDiscount, variance)
  const forwardSk = sk * dividendDiscount / riskFreeDiscount
  const d1 = (Math.log(forwardSk / strike) + 0.5 * variance) / Math.sqrt(variance)
  const n = 2 * Math.log(dividendDiscount / riskFreeDiscount) / variance
  const kFactor = Math.abs(riskFreeDiscount - 1) > 1e-12
    ? -2 * Math.log(riskFreeDiscount) / (variance * (1 - riskFreeDiscount))
    : 2 / variance
  const qRoot = Math.sqrt((n - 1) * (n - 1) + 4 * kFactor)
  if (sign > 0) {
    const q = (-(n - 1) + qRoot) / 2
    const a = (sk / q) * (1 - dividendDiscount * normalCdf(d1))
    const price = spot < sk ? european + a * (spot / sk) ** q : spot - strike
    return { price }
  }
  const q = (-(n - 1) - qRoot) / 2
  const a = -(sk / q) * (1 - dividendDiscount * normalCdf(-d1))
  const price = spot > sk ? european + a * (spot / sk) ** q : strike - spot
  return { price }
}
