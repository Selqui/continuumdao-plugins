/*
 * Raw SVI smile for one expiry.
 * QuantLib: ql/experimental/volatility/sviinterpolation.hpp
 * and ql/experimental/volatility/svismilesection.cpp.
 * Total variance is a + b * (rho * (k - m) + sqrt((k - m)^2 + sigma^2)),
 * with k = log(strike / forward). A slice with fewer than six strikes is refused.
 */

import { yearFraction } from './black.js'
import { normalPdf } from './normal.js'

const EPS1 = 1e-6
const EPS2 = 0.999999
const MIN_STRIKES = 6

function finite(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/** QuantLib detail::checkSviParameters. The time argument is unused there. */
export function sviParametersHold(params) {
  const a = finite(params?.a)
  const b = finite(params?.b)
  const sigma = finite(params?.sigma)
  const rho = finite(params?.rho)
  const m = finite(params?.m)
  if (a == null || b == null || sigma == null || rho == null || m == null) return 'svi parameters must be finite'
  if (b < 0) return 'b must be non-negative'
  if (!(Math.abs(rho) < 1)) return 'rho must be in (-1, 1)'
  if (!(sigma > 0)) return 'sigma must be positive'
  if (a + b * sigma * Math.sqrt(1 - rho * rho) < 0) return 'variance floor is negative'
  if (b * (1 + Math.abs(rho)) > 4) return 'b(1+|rho|) must be at most 4'
  return null
}

/** QuantLib detail::sviTotalVariance. */
export function sviTotalVariance(params, k) {
  const reason = sviParametersHold(params)
  if (reason) throw new Error(reason)
  const dk = finite(k)
  if (dk == null) throw new Error('log-moneyness must be finite.')
  return params.a + params.b * (params.rho * (dk - params.m) + Math.sqrt((dk - params.m) ** 2 + params.sigma ** 2))
}

/**
 * Black volatility at a strike. QuantLib SviSmileSection::volatilityImpl.
 */
export function sviVolatility(input) {
  const forward = finite(input.forward)
  const time = finite(input.time)
  const strike = finite(input.strike)
  if (!(forward > 0)) throw new Error('forward must be positive.')
  if (!(time > 0)) throw new Error('time must be positive.')
  if (!(strike > 0)) throw new Error('strike must be positive.')
  const k = Math.log(Math.max(strike, 1e-6) / forward)
  const variance = sviTotalVariance(input, k)
  return Math.sqrt(Math.max(0, variance / time))
}

function direct(x) {
  const sigma = x[2] * x[2] + EPS1
  const rho = Math.sin(x[3]) * EPS2
  const m = x[4]
  const b = ((Math.atan(x[1]) + Math.PI / 2) / Math.PI) * EPS2 * 4 / (1 + Math.abs(rho))
  const a = EPS1 + x[0] * x[0] - b * sigma * Math.sqrt(1 - rho * rho)
  return { a, b, sigma, rho, m }
}

function inverse(params) {
  if (sviParametersHold(params)) return null
  const rhoScale = params.rho / EPS2
  if (!(Math.abs(rhoScale) < 1)) return null
  const underSigma = params.sigma - EPS1
  if (!(underSigma > 0)) return null
  const wing = Math.sqrt(1 - params.rho * params.rho)
  const underA = params.a - EPS1 + params.b * params.sigma * wing
  if (!(underA >= 0)) return null
  const bTerm = params.b * (1 + Math.abs(params.rho)) / (4 * EPS2)
  if (!(bTerm > 0) || !(bTerm < 1)) return null
  return [
    Math.sqrt(underA),
    Math.tan(bTerm * Math.PI - Math.PI / 2),
    Math.sqrt(underSigma),
    Math.asin(rhoScale),
    params.m,
  ]
}

function defaultParams(time) {
  const sigma = 0.1
  const rho = -0.4
  const m = 0
  const b = 2 / (1 + Math.abs(rho))
  const a = Math.max(
    0.04 * time - b * (rho * (-m) + Math.sqrt(m * m + sigma * sigma)),
    -b * sigma * Math.sqrt(1 - rho * rho) + EPS1,
  )
  return { a, b, sigma, rho, m }
}

function solve3(matrix, rhs) {
  const a = matrix.map((row, index) => [...row, rhs[index]])
  for (let col = 0; col < 3; col += 1) {
    let pivot = col
    for (let row = col + 1; row < 3; row += 1) {
      if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row
    }
    if (!(Math.abs(a[pivot][col]) > 1e-14)) return null
    const swap = a[col]
    a[col] = a[pivot]
    a[pivot] = swap
    const scale = a[col][col]
    for (let j = col; j < 4; j += 1) a[col][j] /= scale
    for (let row = 0; row < 3; row += 1) {
      if (row === col) continue
      const factor = a[row][col]
      for (let j = col; j < 4; j += 1) a[row][j] -= factor * a[col][j]
    }
  }
  return [a[0][3], a[1][3], a[2][3]]
}

function fromLinear(a, c, d, sigma, m) {
  if (!(d > 1e-8) || Math.abs(c) >= d || d + Math.abs(c) > 4) return null
  const rho = c / d
  const floor = -d * sigma * Math.sqrt(1 - rho * rho)
  const params = { a: Math.max(a, floor), b: d, sigma, rho, m }
  return sviParametersHold(params) ? null : params
}

function linearStart(ks, variances, weights, time) {
  const kMin = Math.min(...ks)
  const kMax = Math.max(...ks)
  const span = Math.max(0.05, kMax - kMin)
  const mGrid = []
  for (let i = 0; i <= 12; i += 1) mGrid.push(kMin - 0.25 * span + (1.5 * span * i) / 12)
  const sigmaGrid = [0.02, 0.05, 0.1, 0.15, 0.25, 0.4, 0.7, span]
  let best = null
  for (const m of mGrid) {
    for (const sigma of sigmaGrid) {
      const ata = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
      const atb = [0, 0, 0]
      for (let i = 0; i < ks.length; i += 1) {
        const dk = ks[i] - m
        const cols = [1, dk, Math.sqrt(dk * dk + sigma * sigma)]
        const w = weights[i]
        for (let r = 0; r < 3; r += 1) {
          atb[r] += w * cols[r] * variances[i]
          for (let c = 0; c < 3; c += 1) ata[r][c] += w * cols[r] * cols[c]
        }
      }
      const solved = solve3(ata, atb)
      if (!solved) continue
      const params = fromLinear(solved[0], solved[1], solved[2], sigma, m)
      if (!params) continue
      const error = weightedVolError(params, ks, variances, weights, time).error
      if (!best || error < best.error) best = { ...params, error }
    }
  }
  if (best) return best
  const fallback = defaultParams(time)
  fallback.m = ks.reduce((sum, k) => sum + k, 0) / ks.length
  return sviParametersHold(fallback) ? defaultParams(time) : fallback
}

function vegaWeights(ks, vols, forward, time) {
  const raw = ks.map((k, index) => {
    const stdDev = Math.max(vols[index] * Math.sqrt(time), 1e-8)
    const d1 = -k / stdDev + 0.5 * stdDev
    return forward * normalPdf(d1)
  })
  const sum = raw.reduce((total, weight) => total + weight, 0)
  if (!(sum > 0)) return raw.map(() => 1 / raw.length)
  return raw.map((weight) => weight / sum)
}

function weightedVolError(params, ks, variances, weights, time) {
  let squared = 0
  let maxError = 0
  for (let i = 0; i < ks.length; i += 1) {
    const model = Math.sqrt(Math.max(0, sviTotalVariance(params, ks[i]) / time))
    const market = Math.sqrt(Math.max(0, variances[i] / time))
    const gap = model - market
    squared += gap * gap * weights[i]
    maxError = Math.max(maxError, Math.abs(gap))
  }
  const n = ks.length
  const error = Math.sqrt((n * squared) / (n === 1 ? 1 : n - 1))
  return { error, maxError }
}

function nelderMead(fn, x0, maxIter) {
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
    if (scores[n] - scores[0] < 1e-12) break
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
  return simplex[best]
}

function polish(start, ks, variances, weights, time) {
  const x0 = inverse(start)
  if (!x0) return start
  const fitted = nelderMead((x) => weightedVolError(direct(x), ks, variances, weights, time).error, x0, 160)
  return direct(fitted)
}

function usableQuotes(rows, now) {
  const chosen = new Map()
  for (const row of rows ?? []) {
    const iv = finite(row.iv)
    const strike = finite(row.strike)
    const forward = finite(row.forward) ?? finite(row.index) ?? finite(row.spot)
    let time = finite(row.time)
    if (!(time > 0) && finite(row.expiry) != null && now != null) time = yearFraction(now, row.expiry)
    if (!(iv > 0) || !(strike > 0) || !(forward > 0) || !(time > 0)) continue
    const typeName = String(row.type ?? row.optionType ?? '').toLowerCase()
    const type = typeName === 'p' || typeName === 'put' ? 'put' : (typeName === 'c' || typeName === 'call' ? 'call' : null)
    const otm = type == null
      || (type === 'call' && strike >= forward)
      || (type === 'put' && strike < forward)
    const prev = chosen.get(strike)
    if (!prev || (otm && !prev.otm)) chosen.set(strike, { strike, forward, time, iv, otm })
  }
  return [...chosen.values()]
}

/**
 * Fit one expiry. Fewer than six strikes returns a reason and no parameters.
 * error is the vega-weighted root-mean-square volatility gap.
 */
export function fitSvi(rows, options = {}) {
  const quotes = usableQuotes(rows, options.now ?? null)
  if (quotes.length < MIN_STRIKES) return { svi: null, reason: 'thin smile' }
  const anchor = quotes.reduce((best, row) => (
    Math.abs(Math.log(row.strike / row.forward)) < Math.abs(Math.log(best.strike / best.forward)) ? row : best
  ))
  const forward = anchor.forward
  const time = anchor.time
  const ks = quotes.map((row) => Math.log(row.strike / forward))
  const variances = quotes.map((row) => row.iv * row.iv * time)
  const vols = quotes.map((row) => row.iv)
  const weights = vegaWeights(ks, vols, forward, time)
  const starts = [linearStart(ks, variances, weights, time), defaultParams(time)]
  for (const rho of [-0.7, -0.3, 0.3]) {
    const guess = defaultParams(time)
    guess.rho = rho
    guess.b = 2 / (1 + Math.abs(rho))
    guess.m = ks.reduce((sum, k) => sum + k, 0) / ks.length
    guess.a = Math.max(
      anchor.iv * anchor.iv * time - guess.b * guess.sigma,
      -guess.b * guess.sigma * Math.sqrt(1 - rho * rho) + EPS1,
    )
    if (!sviParametersHold(guess)) starts.push(guess)
  }
  let best = null
  const seen = new Set()
  for (const start of starts) {
    const key = [start.a, start.b, start.sigma, start.rho, start.m].map((value) => value.toFixed(6)).join()
    if (seen.has(key)) continue
    seen.add(key)
    const params = polish(start, ks, variances, weights, time)
    const score = weightedVolError(params, ks, variances, weights, time)
    if (!best || score.error < best.error) best = { params, ...score }
  }
  return {
    svi: {
      a: best.params.a,
      b: best.params.b,
      sigma: best.params.sigma,
      rho: best.params.rho,
      m: best.params.m,
      forward,
      time,
      error: best.error,
      maxError: best.maxError,
      quotes: quotes.length,
    },
    reason: null,
  }
}

/** One SVI fit per expiry. A thin slice is returned with a reason and no parameters. */
export function fitSviByExpiry(rows, options = {}) {
  const groups = new Map()
  for (const row of rows ?? []) {
    const expiry = finite(row.expiry)
    const key = expiry == null ? 'none' : String(expiry)
    const list = groups.get(key) ?? []
    list.push(row)
    groups.set(key, list)
  }
  return [...groups.entries()].map(([key, slice]) => ({
    expiry: key === 'none' ? null : Number(key),
    ...fitSvi(slice, options),
  })).sort((a, b) => (a.expiry ?? 0) - (b.expiry ?? 0))
}
