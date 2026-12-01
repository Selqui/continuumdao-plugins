/*
 * Discrete event variance.
 * Total variance is the continuous surface plus events at or before the expiry.
 * The decomposition follows VarianceEvent in pysvi (MIT, Copyright (c) 2026 Marwin Steiner).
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

/** Sum of event variances whose time is at or before T. */
export function cumulativeEventVariance(events, time) {
  let sum = 0
  for (const event of events ?? []) {
    if (event && event.time <= time + 1e-12 && event.variance > 0) sum += event.variance
  }
  return sum
}

/**
 * Events from the ATM total-variance gap against the neighbouring expiries.
 * slices are { time, theta } with theta the ATM total variance.
 * A gap below minGap is left in the continuous surface.
 */
export function inferEvents(slices, options = {}) {
  const minGap = options.minGap ?? 1e-4
  const ordered = [...(slices ?? [])].filter((row) => row && row.time > 0 && row.theta > 0)
  ordered.sort((a, b) => a.time - b.time)
  const events = []
  for (let i = 1; i < ordered.length - 1; i += 1) {
    const left = ordered[i - 1]
    const mid = ordered[i]
    const right = ordered[i + 1]
    const span = right.time - left.time
    if (!(span > 0)) continue
    const weight = (mid.time - left.time) / span
    const chord = left.theta + weight * (right.theta - left.theta)
    const gap = mid.theta - chord
    if (gap >= Math.max(minGap, 0.15 * Math.max(chord, 0))) {
      events.push({ time: mid.time, variance: gap, label: mid.label ?? '' })
    }
  }
  return events
}

/**
 * Continuous implied vol after removing events.
 * Null when the events consume the quoted total variance.
 */
export function continuousVol(iv, time, events) {
  if (!(iv > 0) || !(time > 0)) return null
  const left = iv * iv * time - cumulativeEventVariance(events, time)
  if (!(left > 0)) return null
  return Math.sqrt(left / time)
}

/** Quoted vol with the events added back onto a continuous vol. */
export function volWithEvents(continuous, time, events) {
  if (!(continuous > 0) || !(time > 0)) return null
  const w = continuous * continuous * time + cumulativeEventVariance(events, time)
  if (!(w > 0)) return null
  return Math.sqrt(w / time)
}
