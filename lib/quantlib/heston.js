/*
 * Analytic Heston price (Gatheral logarithm) and a smile-gated fit.
 * QuantLib: ql/pricingengines/vanilla/analytichestonengine.cpp
 * and ql/models/equity/hestonmodel.hpp (Feller condition).
 */

import { black76 } from './black.js'

function cadd(a, b) {
  return { re: a.re + b.re, im: a.im + b.im }
}
function csub(a, b) {
  return { re: a.re - b.re, im: a.im - b.im }
}
function cmul(a, b) {
  return { re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re }
}
function cdiv(a, b) {
  const d = b.re * b.re + b.im * b.im
  return { re: (a.re * b.re + a.im * b.im) / d, im: (a.im * b.re - a.re * b.im) / d }
}
function cscale(a, s) {
  return { re: a.re * s, im: a.im * s }
}
function cexp(a) {
  const e = Math.exp(a.re)
  return { re: e * Math.cos(a.im), im: e * Math.sin(a.im) }
}
function clog(a) {
  return { re: Math.log(Math.hypot(a.re, a.im)), im: Math.atan2(a.im, a.re) }
}
function csqrt(a) {
  if (a.re === 0 && a.im === 0) return { re: 0, im: 0 }
  const m = Math.hypot(a.re, a.im)
  const re = Math.sqrt((m + a.re) / 2)
  let im = Math.sqrt(Math.max(0, (m - a.re) / 2))
  if (a.im < 0) im = -im
  return { re, im }
}

function fj(phi, j, params) {
  const { kappa, theta, sigma, v0, rho, time, logMoneyness } = params
  if (phi === 0) {
    if (j === 1) {
      const kmr = rho * sigma - kappa
      if (Math.abs(kmr) > 1e-7) {
        return logMoneyness
          + (Math.exp(kmr * time) * kappa * theta - kappa * theta * (kmr * time + 1)) / (2 * kmr * kmr)
          - v0 * (1 - Math.exp(kmr * time)) / (2 * kmr)
      }
      return logMoneyness + 0.25 * kappa * theta * time * time + 0.5 * v0 * time
    }
    return logMoneyness
      - (Math.exp(-kappa * time) * kappa * theta + kappa * theta * (kappa * time - 1)) / (2 * kappa * kappa)
      - v0 * (1 - Math.exp(-kappa * time)) / (2 * kappa)
  }
  const sigma2 = sigma * sigma
  const t0 = kappa - (j === 1 ? rho * sigma : 0)
  const t1 = { re: t0, im: -rho * sigma * phi }
  const phiTerm = { re: -phi * phi, im: phi * (j === 1 ? 1 : -1) }
  const d = csqrt(csub(cmul(t1, t1), cscale(phiTerm, sigma2)))
  const ex = cexp(cscale(d, -time))
  const one = { re: 1, im: 0 }
  const t1d = csub(t1, d)
  let exponent
  // QuantLib switches at 1e-5. Doubles cancel earlier, so the stable branch starts at 1e-3.
  if (sigma > 1e-3) {
    const p = cdiv(t1d, cadd(t1, d))
    const g = clog(cdiv(csub(one, cmul(p, ex)), csub(one, p)))
    const num = cmul(t1d, csub(one, ex))
    const den = cscale(csub(one, cmul(ex, p)), sigma2)
    exponent = cadd(
      cadd(cscale(cdiv(num, den), v0), cscale(csub(cscale(t1d, time), cscale(g, 2)), (kappa * theta) / sigma2)),
      { re: 0, im: phi * logMoneyness },
    )
  } else {
    const td = cmul(cdiv({ re: phi, im: 0 }, cscale(t1, 2)), { re: -phi, im: j === 1 ? 1 : -1 })
    const p = cdiv(cscale(td, sigma2), cadd(t1, d))
    const g = cmul(p, csub(one, ex))
    const first = cdiv(cmul(td, csub(one, ex)), csub(one, cmul(p, ex)))
    const second = csub(cscale(td, time), cscale(g, 2 / sigma2))
    exponent = cadd(
      cadd(cscale(first, v0), cscale(second, kappa * theta)),
      { re: 0, im: phi * logMoneyness },
    )
  }
  return cexp(exponent).im / phi
}

function integrate(f, cInf, points) {
  const n = points % 2 === 0 ? points : points + 1
  const a = 1e-12
  const b = 1 - 1e-12
  const h = (b - a) / n
  const g = (x) => {
    if (x * cInf <= 1e-14) return 0
    const y = f(-Math.log(x) / cInf) / (x * cInf)
    return Number.isFinite(y) ? y : 0
  }
  let sum = g(a) + g(b)
  for (let i = 1; i < n; i += 1) {
    sum += (i % 2 === 0 ? 2 : 4) * g(a + i * h)
  }
  return (sum * h) / 3
}

function cInfOf(params) {
  const { rho, sigma, v0, kappa, theta, time } = params
  const raw = Math.sqrt(Math.max(0, 1 - rho * rho)) / sigma
  return Math.min(0.2, Math.max(0.0001, raw)) * (v0 + kappa * theta * time)
}

/**
 * European Heston price. params are v0, kappa, theta, sigma, rho.
 * spot, strike, time, rate, and dividend describe the contract.
 */
export function hestonPrice(input, points = 1600) {
  const type = String(input.type ?? 'call').toLowerCase()
  const call = type === 'call' || type === 'c'
  if (!call && type !== 'put' && type !== 'p') throw new Error('type must be call or put.')
  const spot = Number(input.spot)
  const strike = Number(input.strike)
  const time = Number(input.time)
  const rate = input.rate == null ? 0 : Number(input.rate)
  const dividend = input.dividend == null ? 0 : Number(input.dividend)
  const v0 = Number(input.v0)
  const kappa = Number(input.kappa)
  const theta = Number(input.theta)
  const sigma = Number(input.sigma)
  const rho = Number(input.rho)
  if (!(spot > 0) || !(strike > 0) || !(time > 0)) throw new Error('spot, strike, and time must be positive.')
  if (!(v0 > 0) || !(kappa > 0) || !(theta > 0) || !(sigma > 0)) throw new Error('v0, kappa, theta, and sigma must be positive.')
  if (!(rho > -1 && rho < 1)) throw new Error('rho must be inside (-1, 1).')

  const forward = spot * Math.exp((rate - dividend) * time)
  const params = { kappa, theta, sigma, v0, rho, time, logMoneyness: Math.log(forward / strike) }
  const cInf = cInfOf(params)
  const p1 = integrate((phi) => fj(phi, 1, params), cInf, points) / Math.PI
  const p2 = integrate((phi) => fj(phi, 2, params), cInf, points) / Math.PI
  const dfq = Math.exp(-dividend * time)
  const dfr = Math.exp(-rate * time)
  const price = call
    ? spot * dfq * (p1 + 0.5) - strike * dfr * (p2 + 0.5)
    : spot * dfq * (p1 - 0.5) - strike * dfr * (p2 - 0.5)
  return { price, forward }
}

export function fellerHolds(params) {
  return params.sigma * params.sigma < 2 * params.kappa * params.theta
}

function uniqueStrikes(rows) {
  return new Set(rows.map((row) => row.strike)).size
}

/**
 * Fit Heston when at least one expiry has five usable strikes.
 * A quote is dropped when its mark IV is outside the bid and ask IV.
 * One expiry still fits and is marked singleExpiry.
 */
export function fitHeston(quotes, options = {}) {
  const now = options.now ?? null
  const rate = options.rate ?? 0
  const usable = []
  for (const quote of quotes ?? []) {
    const iv = Number(quote.iv)
    const strike = Number(quote.strike)
    const forward = Number(quote.forward ?? quote.index ?? quote.spot)
    const bidIv = quote.bidIv == null ? null : Number(quote.bidIv)
    const askIv = quote.askIv == null ? null : Number(quote.askIv)
    let time = quote.time == null ? null : Number(quote.time)
    if (time == null && quote.expiry != null && now != null) {
      time = (Number(quote.expiry) - Number(now)) / (365.25 * 24 * 60 * 60)
    }
    if (!Number.isFinite(iv) || iv <= 0 || !(strike > 0) || !(forward > 0) || !(time > 0)) continue
    if (Number.isFinite(bidIv) && Number.isFinite(askIv)) {
      const lo = Math.min(bidIv, askIv)
      const hi = Math.max(bidIv, askIv)
      if (iv < lo || iv > hi) continue
    }
    const typeName = String(quote.type ?? quote.optionType ?? 'call').toLowerCase()
    const type = typeName === 'p' || typeName === 'put' ? 'put' : 'call'
    usable.push({
      strike,
      forward,
      time,
      iv,
      type,
      expiryKey: time.toFixed(8),
    })
  }
  const byExpiry = new Map()
  for (const row of usable) {
    const bucket = byExpiry.get(row.expiryKey) ?? []
    bucket.push(row)
    byExpiry.set(row.expiryKey, bucket)
  }
  const kept = []
  for (const bucket of byExpiry.values()) {
    const chosen = new Map()
    for (const row of bucket) {
      const otm = (row.type === 'call' && row.strike >= row.forward) || (row.type === 'put' && row.strike < row.forward)
      const prev = chosen.get(row.strike)
      if (!prev || (otm && !prev.otm)) chosen.set(row.strike, { ...row, otm })
    }
    const rows = [...chosen.values()]
    if (uniqueStrikes(rows) >= 5) kept.push(...rows)
  }
  const expiries = new Set(kept.map((row) => row.expiryKey))
  if (expiries.size === 0) {
    return { engine: 'black76', heston: null, singleExpiry: null, reason: 'thin smile' }
  }
  const market = kept.map((row) => {
    const price = black76({
      type: row.type,
      strike: row.strike,
      forward: row.forward,
      vol: row.iv,
      time: row.time,
      rate,
    }).price
    return { ...row, market: price, spot: row.forward * Math.exp(-rate * row.time) }
  })
  const atm = market.reduce((best, row) => (Math.abs(Math.log(row.strike / row.forward)) < Math.abs(Math.log(best.strike / best.forward)) ? row : best))
  const v0 = Math.min(1.5, Math.max(0.01, atm.iv * atm.iv))
  const start = [Math.log(v0), Math.log(1.2), Math.log(v0), Math.log(0.4), Math.atanh(-0.4)]
  const points = options.points ?? 120
  const objective = (x) => {
    const params = {
      v0: Math.exp(x[0]),
      kappa: Math.exp(x[1]),
      theta: Math.exp(x[2]),
      sigma: Math.exp(x[3]),
      rho: Math.tanh(x[4]),
    }
    let error = 0
    for (const row of market) {
      const model = hestonPrice({
        type: row.type,
        spot: row.spot,
        strike: row.strike,
        time: row.time,
        rate,
        dividend: 0,
        ...params,
      }, points).price
      const scale = Math.max(row.market, 1e-6)
      const gap = (model - row.market) / scale
      error += gap * gap
    }
    if (!fellerHolds(params)) {
      const slack = params.sigma * params.sigma - 2 * params.kappa * params.theta
      error += 25 * slack * slack
    }
    return error
  }
  const fitted = nelderMead(objective, start, { maxIter: options.maxIter ?? 60 })
  const heston = {
    v0: Math.exp(fitted.x[0]),
    kappa: Math.exp(fitted.x[1]),
    theta: Math.exp(fitted.x[2]),
    sigma: Math.exp(fitted.x[3]),
    rho: Math.tanh(fitted.x[4]),
    error: fitted.fx,
    feller: false,
  }
  heston.feller = fellerHolds(heston)
  return {
    engine: 'heston',
    heston,
    singleExpiry: expiries.size === 1,
    reason: null,
    quotes: market.length,
  }
}

function nelderMead(fn, x0, { maxIter }) {
  const n = x0.length
  let simplex = [x0.slice()]
  for (let i = 0; i < n; i += 1) {
    const point = x0.slice()
    point[i] += point[i] === 0 ? 0.1 : 0.15 * Math.sign(point[i])
    simplex.push(point)
  }
  let scores = simplex.map((point) => fn(point))
  for (let iter = 0; iter < maxIter; iter += 1) {
    const order = scores.map((score, index) => [score, index]).sort((a, b) => a[0] - b[0])
    simplex = order.map(([, index]) => simplex[index])
    scores = order.map(([score]) => score)
    if (scores[n] - scores[0] < 1e-8) break
    const centroid = Array(n).fill(0)
    for (let i = 0; i < n; i += 1) {
      for (let j = 0; j < n; j += 1) centroid[j] += simplex[i][j]
    }
    for (let j = 0; j < n; j += 1) centroid[j] /= n
    const worst = simplex[n]
    const reflected = centroid.map((value, j) => value + (value - worst[j]))
    const reflectedScore = fn(reflected)
    if (reflectedScore < scores[n - 1] && reflectedScore >= scores[0]) {
      simplex[n] = reflected
      scores[n] = reflectedScore
      continue
    }
    if (reflectedScore < scores[0]) {
      const expanded = centroid.map((value, j) => value + 2 * (reflected[j] - value))
      const expandedScore = fn(expanded)
      if (expandedScore < reflectedScore) {
        simplex[n] = expanded
        scores[n] = expandedScore
      } else {
        simplex[n] = reflected
        scores[n] = reflectedScore
      }
      continue
    }
    const contracted = centroid.map((value, j) => value + 0.5 * (worst[j] - value))
    const contractedScore = fn(contracted)
    if (contractedScore < scores[n]) {
      simplex[n] = contracted
      scores[n] = contractedScore
      continue
    }
    for (let i = 1; i <= n; i += 1) {
      simplex[i] = simplex[0].map((value, j) => value + 0.5 * (simplex[i][j] - value))
      scores[i] = fn(simplex[i])
    }
  }
  const best = scores.indexOf(Math.min(...scores))
  return { x: simplex[best], fx: scores[best] }
}
