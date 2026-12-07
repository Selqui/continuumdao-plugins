/*
 * Black-76 and Black-Scholes-Merton prices and Greeks.
 * QuantLib: ql/pricingengines/blackformula.cpp and ql/pricingengines/blackcalculator.cpp
 */

import { normalCdf, normalPdf } from './normal.js'

export const YEAR_SECONDS = 365.25 * 24 * 60 * 60

export function yearFraction(fromSec, toSec) {
  return (Number(toSec) - Number(fromSec)) / YEAR_SECONDS
}

function typeSign(type) {
  const name = String(type ?? '').toLowerCase()
  if (name === 'call' || name === 'c') return 1
  if (name === 'put' || name === 'p') return -1
  throw new Error('type must be call or put.')
}

function finite(name, value) {
  const n = Number(value)
  if (!Number.isFinite(n)) throw new Error(`${name} must be a finite number.`)
  return n
}

/**
 * Black-76 on a forward. Greeks are with respect to the forward.
 * delta is dPrice/dForward. vega is dPrice/dVol. theta and rho are per year.
 */
export function black76(input) {
  const sign = typeSign(input.type)
  const strike = finite('strike', input.strike)
  const forward = finite('forward', input.forward)
  const vol = finite('vol', input.vol)
  const time = finite('time', input.time)
  const rate = input.rate == null ? 0 : finite('rate', input.rate)
  if (strike < 0) throw new Error('strike must be non-negative.')
  if (!(forward > 0)) throw new Error('forward must be positive.')
  if (vol < 0) throw new Error('vol must be non-negative.')
  if (time < 0) throw new Error('time must be non-negative.')

  const discount = Math.exp(-rate * time)
  if (!(time > 0) || vol === 0) {
    const intrinsic = Math.max(sign * (forward - strike), 0) * discount
    const itm = sign * (forward - strike) > 0
    const atm = forward === strike
    let delta = 0
    if (atm) delta = sign * 0.5 * discount
    else if (itm) delta = sign * discount
    return {
      price: intrinsic,
      delta,
      gamma: 0,
      vega: 0,
      theta: 0,
      rho: rate === 0 ? 0 : -time * intrinsic,
      vanna: 0,
      volga: 0,
    }
  }

  const stdDev = vol * Math.sqrt(time)
  const d1 = Math.log(forward / strike) / stdDev + 0.5 * stdDev
  const d2 = d1 - stdDev
  const nd1 = normalCdf(sign * d1)
  const nd2 = normalCdf(sign * d2)
  const price = discount * sign * (forward * nd1 - strike * nd2)
  const pdf = normalPdf(d1)
  const delta = discount * sign * normalCdf(sign * d1)
  const gamma = discount * pdf / (forward * stdDev)
  const vega = discount * forward * pdf * Math.sqrt(time)
  const theta = -(Math.log(discount) * price + 0.5 * vol * vol * time * forward * forward * gamma) / time
  const rho = -time * price
  // QuantLib BlackCalculator::vanna and ::volga. d(d1)/dVol = -d2 / vol.
  const vanna = -discount * pdf * d2 / vol
  const volga = vega * d1 * d2 / vol
  return { price, delta, gamma, vega, theta, rho, vanna, volga }
}

/**
 * Spot Black-Scholes-Merton. dividend is the continuous yield q.
 * delta and gamma are with respect to spot.
 */
export function blackScholesMerton(input) {
  const sign = typeSign(input.type)
  const strike = finite('strike', input.strike)
  const spot = finite('spot', input.spot)
  const vol = finite('vol', input.vol)
  const time = finite('time', input.time)
  const rate = input.rate == null ? 0 : finite('rate', input.rate)
  const dividend = input.dividend == null ? 0 : finite('dividend', input.dividend)
  if (!(spot > 0)) throw new Error('spot must be positive.')
  const forward = spot * Math.exp((rate - dividend) * time)
  const black = black76({ type: input.type, strike, forward, vol, time, rate })
  if (!(time > 0) || vol === 0) {
    const delta = black.delta * (forward / spot)
    return { ...black, delta, gamma: 0, vega: 0 }
  }
  const stdDev = vol * Math.sqrt(time)
  const d1 = Math.log(forward / strike) / stdDev + 0.5 * stdDev
  const d2 = d1 - stdDev
  const dfq = Math.exp(-dividend * time)
  const delta = dfq * sign * normalCdf(sign * d1)
  const gamma = dfq * normalPdf(d1) / (spot * stdDev)
  const vega = spot * dfq * normalPdf(d1) * Math.sqrt(time)
  const discount = Math.exp(-rate * time)
  const theta = -(
    Math.log(discount) * black.price
    + Math.log(forward / spot) * spot * delta
    + 0.5 * vol * vol * time * spot * spot * gamma
  ) / time
  const rho = sign * strike * time * discount * normalCdf(sign * d2)
  const vanna = -dfq * normalPdf(d1) * d2 / vol
  const volga = vega * d1 * d2 / vol
  return { price: black.price, delta, gamma, vega, theta, rho, vanna, volga }
}

function discountOf(rate, time) {
  return Math.exp(-rate * time)
}

function solveVol(target, priceAtVol) {
  let vol = 0.3
  for (let i = 0; i < 60; i += 1) {
    const priced = priceAtVol(vol)
    const diff = priced.price - target
    if (Math.abs(diff) <= Math.max(1e-8, 1e-8 * Math.abs(target))) return vol
    if (!(priced.vega > 1e-10)) break
    vol -= diff / priced.vega
    if (vol < 1e-6) vol = 1e-6
    if (vol > 5) vol = 5
  }
  return null
}

/**
 * Black-76 implied vol of a forward premium.
 * iv is null when the premium is outside no-arbitrage bounds or the solve fails.
 */
export function impliedVolBlack76(input) {
  const strike = finite('strike', input.strike)
  const forward = finite('forward', input.forward)
  const price = finite('price', input.price)
  const time = finite('time', input.time)
  const rate = input.rate == null ? 0 : finite('rate', input.rate)
  typeSign(input.type)
  if (strike < 0) throw new Error('strike must be non-negative.')
  if (!(forward > 0)) throw new Error('forward must be positive.')
  if (time < 0) throw new Error('time must be non-negative.')
  if (price < 0) throw new Error('price must be non-negative.')
  const sign = typeSign(input.type)
  const discount = discountOf(rate, time)
  const intrinsic = Math.max(sign * (forward - strike), 0) * discount
  const upper = discount * (sign > 0 ? forward : Math.max(strike, 0))
  const tol = 1e-8
  if (price < intrinsic - tol) return { iv: null, reason: 'price below intrinsic' }
  if (price > upper + tol) return { iv: null, reason: 'price above the maximum' }
  if (!(time > 0) || Math.abs(price - intrinsic) <= tol) return { iv: 0, reason: null }
  const iv = solveVol(price, (vol) => black76({ type: input.type, strike, forward, vol, time, rate }))
  if (iv == null) return { iv: null, reason: 'implied vol did not converge' }
  return { iv, reason: null }
}

/**
 * Black-Scholes-Merton implied vol of a spot premium.
 * dividend is the continuous yield q. iv is null outside no-arbitrage bounds.
 */
export function impliedVolBlackScholesMerton(input) {
  const strike = finite('strike', input.strike)
  const spot = finite('spot', input.spot)
  const price = finite('price', input.price)
  const time = finite('time', input.time)
  const rate = input.rate == null ? 0 : finite('rate', input.rate)
  const dividend = input.dividend == null ? 0 : finite('dividend', input.dividend)
  if (!(spot > 0)) throw new Error('spot must be positive.')
  if (time < 0) throw new Error('time must be non-negative.')
  if (price < 0) throw new Error('price must be non-negative.')
  const forward = spot * Math.exp((rate - dividend) * time)
  const solved = impliedVolBlack76({ type: input.type, strike, forward, price, time, rate })
  return solved
}

/** q such that spot * exp((rate - q) * time) equals forward. */
export function dividendForForward(spot, forward, time, rate = 0) {
  if (!(time > 0) || !(spot > 0) || !(forward > 0)) return 0
  return rate - Math.log(forward / spot) / time
}
