/*
 * Surface SVI. Gatheral and Jacquier (2014).
 * The fit follows pysvi (MIT, Copyright (c) 2026 Marwin Steiner).
 *
 * MIT License
 * Copyright (c) 2026 Marwin Steiner
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

function finite(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/** Power-law phi of ATM total variance. gamma is in [0, 1]. */
export function ssviPhi(theta, eta, gamma) {
  if (!(theta > 0) || !(eta > 0)) return null
  const g = Math.min(1, Math.max(0, gamma))
  return eta / (theta ** g * (1 + theta) ** (1 - g))
}

/** Total variance at log-moneyness k. */
export function ssviTotalVariance(k, theta, rho, phi) {
  if (!(theta > 0) || !(Math.abs(rho) < 1) || !(phi > 0)) return null
  const inner = phi * k + rho
  return (theta / 2) * (1 + rho * phi * k + Math.sqrt(inner * inner + (1 - rho * rho)))
}

/** Closed-form butterfly and calendar conditions for the power-law phi. */
export function ssviHolds(theta, rho, phi, eta) {
  if (!(theta > 0) || !(Math.abs(rho) < 1) || !(phi > 0) || !(eta > 0)) return false
  if (theta * phi * (1 + Math.abs(rho)) > 4) return false
  if (eta * (1 + Math.abs(rho)) > 4 / (1 - rho * rho)) return false
  return true
}

function atmTheta(rows) {
  const points = []
  for (const row of rows ?? []) {
    const strike = finite(row.strike)
    const forward = finite(row.forward)
    const iv = finite(row.iv)
    const time = finite(row.time)
    if (!(strike > 0) || !(forward > 0) || !(iv > 0) || !(time > 0)) continue
    points.push({ k: Math.log(strike / forward), w: iv * iv * time })
  }
  if (!points.length) return null
  points.sort((a, b) => a.k - b.k)
  if (points.length === 1) return points[0].w
  for (let i = 1; i < points.length; i += 1) {
    if (points[i - 1].k <= 0 && points[i].k >= 0) {
      const span = points[i].k - points[i - 1].k
      if (!(span > 0)) return points[i].w
      const weight = (0 - points[i - 1].k) / span
      return points[i - 1].w + weight * (points[i].w - points[i - 1].w)
    }
  }
  return points.reduce((best, row) => (Math.abs(row.k) < Math.abs(best.k) ? row : best)).w
}

function sliceError(slice, rho, eta, gamma) {
  const phi = ssviPhi(slice.theta, eta, gamma)
  if (!ssviHolds(slice.theta, rho, phi, eta)) return Infinity
  let sum = 0
  let n = 0
  for (const row of slice.rows) {
    const w = ssviTotalVariance(row.k, slice.theta, rho, phi)
    if (!(w > 0) || !(slice.time > 0)) return Infinity
    const gap = Math.sqrt(w / slice.time) - Math.sqrt(row.w / slice.time)
    sum += gap * gap
    n += 1
  }
  return n ? sum / n : Infinity
}

/**
 * Fit one rho, eta, and gamma across expiries.
 * Each slice needs a positive ATM total variance. Fewer than two slices returns a reason.
 * error is the root-mean-square total-variance gap.
 */
export function fitSsvi(slices) {
  const prepared = []
  for (const slice of slices ?? []) {
    const theta = slice.theta ?? atmTheta(slice.rows)
    const rows = []
    for (const row of slice.rows ?? []) {
      const strike = finite(row.strike)
      const forward = finite(row.forward)
      const iv = finite(row.iv)
      const time = finite(row.time)
      if (!(strike > 0) || !(forward > 0) || !(iv > 0) || !(time > 0)) continue
      rows.push({ k: Math.log(strike / forward), w: iv * iv * time })
    }
    const time = finite(slice.time) ?? finite(slice.rows?.[0]?.time)
    if (!(theta > 0) || !(time > 0) || rows.length < 2) continue
    prepared.push({ time, theta, rows })
  }
  if (prepared.length < 2) return { ssvi: null, reason: 'thin surface' }
  let best = null
  for (const rho of [-0.7, -0.4, -0.2, 0, 0.2]) {
    for (const eta of [0.4, 0.8, 1.2, 1.8]) {
      for (const gamma of [0.2, 0.4, 0.6, 0.8]) {
        let sum = 0
        let ok = true
        for (const slice of prepared) {
          const err = sliceError(slice, rho, eta, gamma)
          if (!Number.isFinite(err)) {
            ok = false
            break
          }
          sum += err
        }
        if (!ok) continue
        const error = Math.sqrt(sum / prepared.length)
        if (!best || error < best.error) best = { rho, eta, gamma, error }
      }
    }
  }
  if (!best) return { ssvi: null, reason: 'no arbitrage-free fit' }
  return {
    ssvi: { ...best, slices: prepared.length },
    reason: null,
  }
}
