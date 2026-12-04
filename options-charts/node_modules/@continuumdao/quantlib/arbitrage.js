/*
 * Surface arbitrage checks.
 * Durrleman's g(k) and the calendar gap follow ArbitrageChecker in
 * Arhayout/volatility-surface (MIT). The repository has no LICENSE file.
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

const DK = 1e-4

function gAt(totalVariance, k) {
  const w = totalVariance(k)
  const wp = totalVariance(k + DK)
  const wm = totalVariance(k - DK)
  const w1 = (wp - wm) / (2 * DK)
  const w2 = (wp - 2 * w + wm) / (DK * DK)
  const denom = w > 1e-12 ? w : 1e-12
  return (1 - k * w1 / (2 * denom)) ** 2 - (w1 * w1 / 4) * (1 / denom + 0.25) + w2 / 2
}

/**
 * g(k) on a log-moneyness grid. butterflyFree is true when every g is at least tol.
 * totalVariance(k) returns total variance w at that log-moneyness.
 */
export function checkButterfly(totalVariance, options = {}) {
  const grid = options.grid ?? defaultGrid()
  const tol = options.tol ?? -1e-6
  let minG = Infinity
  const violations = []
  for (const k of grid) {
    const g = gAt(totalVariance, k)
    if (g < minG) minG = g
    if (g < tol) violations.push(k)
  }
  return { butterflyFree: violations.length === 0, minG, violations }
}

/** True when far total variance is at least the near total variance on the grid. */
export function checkCalendar(near, far, options = {}) {
  const grid = options.grid ?? defaultGrid()
  const tol = options.tol ?? -1e-6
  const violations = []
  for (const k of grid) {
    if (far(k) - near(k) < tol) violations.push(k)
  }
  return { calendarFree: violations.length === 0, violations }
}

function defaultGrid() {
  const grid = []
  for (let i = 0; i <= 40; i += 1) grid.push(-2 + (4 * i) / 40)
  return grid
}

/**
 * Butterfly on each expiry and calendar between neighbours.
 * slices are { time, totalVariance(k) } in any order.
 */
export function checkSurface(slices, options = {}) {
  const ordered = [...(slices ?? [])].filter((row) => row && typeof row.totalVariance === 'function' && row.time > 0)
  ordered.sort((a, b) => a.time - b.time)
  let butterflyFree = true
  let minG = Infinity
  const butterfly = []
  for (const slice of ordered) {
    const check = checkButterfly(slice.totalVariance, options)
    butterfly.push({ time: slice.time, ...check })
    if (!check.butterflyFree) butterflyFree = false
    if (check.minG < minG) minG = check.minG
  }
  let calendarFree = true
  const calendar = []
  for (let i = 0; i < ordered.length - 1; i += 1) {
    const check = checkCalendar(ordered[i].totalVariance, ordered[i + 1].totalVariance, options)
    calendar.push({ near: ordered[i].time, far: ordered[i + 1].time, ...check })
    if (!check.calendarFree) calendarFree = false
  }
  return { butterflyFree, calendarFree, minG: Number.isFinite(minG) ? minG : null, butterfly, calendar }
}
