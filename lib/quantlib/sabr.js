/*
 * Hagan lognormal SABR. QuantLib: ql/termstructures/volatility/sabr.hpp.
 * Beta is fixed at 1. Alpha, rho, and nu are fit. No-arbitrage SABR stays out.
 */

const BETA = 1

function finite(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/** Lognormal SABR volatility. Beta defaults to 1. */
export function sabrVolatility(forward, strike, time, alpha, beta = BETA, rho = 0, nu = 0) {
  if (!(forward > 0) || !(strike > 0) || !(time > 0) || !(alpha > 0)) return null
  if (!(Math.abs(rho) < 1) || nu < 0 || beta < 0 || beta > 1) return null
  const oneMinusBeta = 1 - beta
  const logM = Math.log(forward / strike)
  const fk = Math.pow(forward * strike, oneMinusBeta / 2)
  if (!(fk > 0)) return null
  const corr = (
    (oneMinusBeta ** 2 / 24) * alpha * alpha / Math.pow(forward * strike, oneMinusBeta)
    + 0.25 * rho * beta * nu * alpha / fk
    + (2 - 3 * rho * rho) / 24 * nu * nu
  )
  const factor = 1 + corr * time
  if (Math.abs(logM) < 1e-12) return (alpha / fk) * factor
  const z = (nu / alpha) * fk * logM
  const inner = Math.sqrt(Math.max(0, 1 - 2 * rho * z + z * z)) + z - rho
  if (!(inner > 0) || !(1 - rho > 0)) return null
  const xz = Math.log(inner / (1 - rho))
  if (!(Math.abs(xz) > 1e-14)) return (alpha / fk) * factor
  const series = 1
    + (oneMinusBeta ** 2 / 24) * logM * logM
    + (oneMinusBeta ** 4 / 1920) * logM ** 4
  return (alpha / (fk * series)) * (z / xz) * factor
}

function quotesOf(rows) {
  const chosen = new Map()
  for (const row of rows ?? []) {
    const iv = finite(row.iv)
    const strike = finite(row.strike)
    const forward = finite(row.forward) ?? finite(row.index) ?? finite(row.spot)
    const time = finite(row.time)
    if (!(iv > 0) || !(strike > 0) || !(forward > 0) || !(time > 0)) continue
    chosen.set(strike, { strike, forward, time, iv })
  }
  return [...chosen.values()]
}

function errorOf(alpha, rho, nu, quotes) {
  let sum = 0
  let n = 0
  for (const row of quotes) {
    const vol = sabrVolatility(row.forward, row.strike, row.time, alpha, BETA, rho, nu)
    if (vol == null) return Infinity
    const gap = vol - row.iv
    sum += gap * gap
    n += 1
  }
  return n ? Math.sqrt(sum / n) : Infinity
}

function nelder(fn, start, maxIter = 80) {
  const n = start.length
  let simplex = [start]
  for (let i = 0; i < n; i += 1) {
    const point = start.slice()
    point[i] += Math.abs(point[i]) > 1e-3 ? point[i] * 0.2 : 0.05
    simplex.push(point)
  }
  let scores = simplex.map(fn)
  for (let iter = 0; iter < maxIter; iter += 1) {
    const order = scores.map((score, index) => [score, index]).sort((a, b) => a[0] - b[0])
    simplex = order.map(([, index]) => simplex[index])
    scores = order.map(([score]) => score)
    if (scores[n] - scores[0] < 1e-10) break
    const centroid = Array(n).fill(0)
    for (let i = 0; i < n; i += 1) {
      for (let j = 0; j < n; j += 1) centroid[j] += simplex[i][j]
    }
    for (let j = 0; j < n; j += 1) centroid[j] /= n
    const worst = simplex[n]
    const reflected = centroid.map((value, j) => value + (value - worst[j]))
    const reflectedScore = fn(reflected)
    if (reflectedScore < scores[0]) {
      const expanded = centroid.map((value, j) => value + 2 * (reflected[j] - value))
      const expandedScore = fn(expanded)
      simplex[n] = expandedScore < reflectedScore ? expanded : reflected
      scores[n] = Math.min(expandedScore, reflectedScore)
      continue
    }
    if (reflectedScore < scores[n - 1]) {
      simplex[n] = reflected
      scores[n] = reflectedScore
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
  return { point: simplex[best], error: scores[best] }
}

/**
 * Fit alpha, rho, and nu with beta fixed at 1.
 * Fewer than three strikes returns a reason and no parameters.
 */
export function fitSabr(rows) {
  const quotes = quotesOf(rows)
  if (quotes.length < 3) return { sabr: null, reason: 'thin smile' }
  const atm = quotes.reduce((best, row) => (
    Math.abs(Math.log(row.strike / row.forward)) < Math.abs(Math.log(best.strike / best.forward)) ? row : best
  ))
  const alpha0 = Math.max(atm.iv, 0.05)
  const fn = (x) => {
    const alpha = x[0] * x[0] + 1e-4
    const rho = Math.tanh(x[1]) * 0.999
    const nu = x[2] * x[2]
    return errorOf(alpha, rho, nu, quotes)
  }
  const fitted = nelder(fn, [Math.sqrt(alpha0), 0, Math.sqrt(0.4)])
  const alpha = fitted.point[0] * fitted.point[0] + 1e-4
  const rho = Math.tanh(fitted.point[1]) * 0.999
  const nu = fitted.point[2] * fitted.point[2]
  return {
    sabr: {
      alpha,
      beta: BETA,
      rho,
      nu,
      forward: atm.forward,
      time: atm.time,
      error: fitted.error,
      quotes: quotes.length,
    },
    reason: null,
  }
}
