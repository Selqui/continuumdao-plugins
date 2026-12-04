/*
 * Extended SSVI with a cubic spline for phi at each expiry's ATM total variance.
 * One rho is shared. Arhayout/volatility-surface src/volsurface/essvi.py (MIT).
 * The repository has no LICENSE file, so this file carries the MIT notice.
 *
 * MIT License
 * Copyright (c) Abdelmalek Rhayoute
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

import { ssviPhi, ssviTotalVariance } from './ssvi.js'

function finite(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/** Natural cubic spline. xs must be strictly increasing. */
export function cubicSpline(xs, ys) {
  const n = xs.length
  if (n === 0) return () => null
  if (n === 1) return () => ys[0]
  if (n === 2) {
    const slope = (ys[1] - ys[0]) / (xs[1] - xs[0])
    return (x) => ys[0] + slope * (x - xs[0])
  }
  const h = []
  for (let i = 0; i < n - 1; i += 1) h[i] = xs[i + 1] - xs[i]
  const alpha = Array(n).fill(0)
  for (let i = 1; i < n - 1; i += 1) {
    alpha[i] = (3 / h[i]) * (ys[i + 1] - ys[i]) - (3 / h[i - 1]) * (ys[i] - ys[i - 1])
  }
  const lower = Array(n).fill(1)
  const mu = Array(n).fill(0)
  const z = Array(n).fill(0)
  for (let i = 1; i < n - 1; i += 1) {
    lower[i] = 2 * (xs[i + 1] - xs[i - 1]) - h[i - 1] * mu[i - 1]
    mu[i] = h[i] / lower[i]
    z[i] = (alpha[i] - h[i - 1] * z[i - 1]) / lower[i]
  }
  const c = Array(n).fill(0)
  const b = Array(n - 1).fill(0)
  const d = Array(n - 1).fill(0)
  for (let j = n - 2; j >= 0; j -= 1) {
    c[j] = z[j] - mu[j] * c[j + 1]
    b[j] = (ys[j + 1] - ys[j]) / h[j] - h[j] * (c[j + 1] + 2 * c[j]) / 3
    d[j] = (c[j + 1] - c[j]) / (3 * h[j])
  }
  return (x) => {
    let i = 0
    while (i < n - 2 && x > xs[i + 1]) i += 1
    const dx = x - xs[i]
    return ys[i] + b[i] * dx + c[i] * dx * dx + d[i] * dx * dx * dx
  }
}

function sliceRows(slice) {
  const rows = []
  for (const row of slice.rows ?? []) {
    const strike = finite(row.strike)
    const forward = finite(row.forward)
    const iv = finite(row.iv)
    const time = finite(row.time)
    if (!(strike > 0) || !(forward > 0) || !(iv > 0) || !(time > 0)) continue
    rows.push({ k: Math.log(strike / forward), w: iv * iv * time })
  }
  return rows
}

/**
 * Fit one rho and a phi at each expiry. phi is then read from the spline.
 * warmStart is an SSVI fit { rho, eta, gamma } used as the first guess.
 */
export function fitEssvi(slices, warmStart) {
  const prepared = []
  for (const slice of slices ?? []) {
    const theta = finite(slice.theta)
    const time = finite(slice.time)
    const rows = sliceRows(slice)
    if (!(theta > 0) || !(time > 0) || rows.length < 2) continue
    prepared.push({ theta, time, rows })
  }
  prepared.sort((a, b) => a.theta - b.theta)
  if (prepared.length < 2) return { essvi: null, reason: 'thin surface' }
  const thetas = prepared.map((row) => row.theta)
  let rho = finite(warmStart?.rho) ?? -0.3
  let phis = thetas.map((theta) => ssviPhi(theta, warmStart?.eta ?? 1, warmStart?.gamma ?? 0.4) ?? 1)
  const score = () => {
    const phiAt = cubicSpline(thetas, phis)
    let sum = 0
    let n = 0
    for (let i = 0; i < prepared.length; i += 1) {
      const phi = Math.max(phiAt(prepared[i].theta), 1e-4)
      const time = prepared[i].time
      for (const row of prepared[i].rows) {
        const w = ssviTotalVariance(row.k, prepared[i].theta, rho, phi)
        if (!(w > 0) || !(time > 0)) return Infinity
        const gap = Math.sqrt(w / time) - Math.sqrt(row.w / time)
        sum += gap * gap
        n += 1
      }
    }
    return n ? Math.sqrt(sum / n) : Infinity
  }
  for (let pass = 0; pass < 8; pass += 1) {
    for (const step of [-0.05, 0.05]) {
      const trial = Math.max(-0.95, Math.min(0.95, rho + step))
      const saved = rho
      rho = trial
      if (!(score() < scoreOf(saved, thetas, phis, prepared))) rho = saved
    }
    for (let i = 0; i < phis.length; i += 1) {
      for (const factor of [0.9, 1.1]) {
        const saved = phis[i]
        phis[i] = Math.max(1e-4, Math.min(20, saved * factor))
        if (!(score() < scoreOf(rho, thetas, phis.map((value, index) => (index === i ? saved : value)), prepared))) {
          phis[i] = saved
        }
      }
    }
  }
  const error = score()
  if (!Number.isFinite(error)) return { essvi: null, reason: 'no fit' }
  return {
    essvi: { rho, theta: thetas, phi: phis.slice(), error, slices: prepared.length },
    reason: null,
  }
}

function scoreOf(rho, thetas, phis, prepared) {
  const phiAt = cubicSpline(thetas, phis)
  let sum = 0
  let n = 0
  for (const slice of prepared) {
    const phi = Math.max(phiAt(slice.theta), 1e-4)
    for (const row of slice.rows) {
      const w = ssviTotalVariance(row.k, slice.theta, rho, phi)
      if (!(w > 0) || !(slice.time > 0)) return Infinity
      const gap = Math.sqrt(w / slice.time) - Math.sqrt(row.w / slice.time)
      sum += gap * gap
      n += 1
    }
  }
  return n ? Math.sqrt(sum / n) : Infinity
}

/** Phi at an ATM total variance, from a fitted eSSVI. */
export function essviPhi(fit, theta) {
  if (!fit?.theta?.length) return null
  return Math.max(cubicSpline(fit.theta, fit.phi)(theta), 1e-4)
}
