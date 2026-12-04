/**
 * Standard-margin initial requirement for a new short option, in USDC.
 * Derive's account figure is negative; this returns the positive cash the short needs.
 * Rates: https://docs.derive.xyz/standard-margin-parameters
 */

const ETH = { callMax: 0.15, callMin: 0.13, putSpot: 0.15, putStrike: 0.13 }
const RATES = {
  BTC: ETH,
  ETH,
  XAUT: ETH,
  SOL: { callMax: 0.24, callMin: 0.18, putSpot: 0.24, putStrike: 0.18 },
  HYPE: { callMax: 0.30, callMin: 0.25, putSpot: 0.30, putStrike: 0.25 },
  XRP: { callMax: 0.30, callMin: 0.25, putSpot: 0.30, putStrike: 0.25 },
  ZEC: { callMax: 0.35, callMin: 0.30, putSpot: 0.35, putStrike: 0.30 },
  ADA: { callMax: 0.35, callMin: 0.30, putSpot: 0.35, putStrike: 0.30 },
  CC: { callMax: 0.35, callMin: 0.30, putSpot: 0.35, putStrike: 0.30 },
  LIT: { callMax: 0.35, callMin: 0.30, putSpot: 0.35, putStrike: 0.30 },
  PUMP: { callMax: 0.35, callMin: 0.30, putSpot: 0.35, putStrike: 0.30 },
  VVV: { callMax: 0.35, callMin: 0.30, putSpot: 0.35, putStrike: 0.30 },
  NVDA: { callMax: 0.325, callMin: 0.275, putSpot: 0.325, putStrike: 0.275 },
  US500: { callMax: 0.20, callMin: 0.15, putSpot: 0.20, putStrike: 0.15 },
  US100: { callMax: 0.20, callMin: 0.15, putSpot: 0.20, putStrike: 0.15 },
  WTI: { callMax: 0.375, callMin: 0.325, putSpot: 0.375, putStrike: 0.325 },
}

function ratesFor(currency) {
  return RATES[String(currency || '').toUpperCase()] ?? RATES.WTI
}

/** Positive USDC a new short needs. Infinity when the contract cannot be margined. */
export function shortOptionInitialMargin({ type, strike, spot, mark, amount, currency }) {
  const n = Number(amount)
  const s = Number(spot)
  const k = Number(strike)
  const px = Number(mark)
  if (!(n > 0) || !(s > 0) || !(k > 0) || !Number.isFinite(px) || px < 0) return Infinity
  const rates = ratesFor(currency)
  const name = String(type || '').toLowerCase()
  if (name === 'call') {
    const otm = Math.max(0, k - s) / s
    const rate = Math.max(rates.callMax - otm, rates.callMin)
    return n * (rate * s + px)
  }
  if (name === 'put') {
    const otm = Math.max(0, s - k) / s
    const leg = Math.max((rates.putSpot - otm) * s, rates.putStrike * k)
    return n * (leg + px)
  }
  return Infinity
}
