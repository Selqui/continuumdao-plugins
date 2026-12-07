/*
 * Standard normal helpers used by the Black formula.
 * QuantLib: ql/math/distributions/normaldistribution.hpp
 */

export function normalPdf(x) {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI)
}

/** Abramowitz and Stegun 26.2.17, absolute error below 7.5e-8. */
export function normalCdf(x) {
  if (x < -8) return 0
  if (x > 8) return 1
  const z = Math.abs(x)
  const t = 1 / (1 + 0.2316419 * z)
  const d = normalPdf(z)
  const p = d * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))))
  return x >= 0 ? 1 - p : p
}
