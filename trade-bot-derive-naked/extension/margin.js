/**
 * Derive standard initial margin for a perpetual.
 * Rates: https://docs.derive.xyz/standard-margin-parameters
 * PERP_REQ_IM is the fraction of spot required per contract.
 */

const PERP_IM = {
  BTC: 0.066,
  ETH: 0.066,
  SOL: 0.077,
  HYPE: 0.10,
  XRP: 0.10,
  ZEC: 0.15,
  LIT: 0.15,
  PUMP: 0.15,
  XAUT: 0.10,
  GOLD: 0.10,
  US500: 0.10,
  US100: 0.10,
  ADA: 0.20,
  VVV: 0.20,
  NVDA: 0.20,
  WTI: 0.25,
  CC: 0.15,
  LINK: 0.10,
}

const DEFAULT_PERP_IM = 0.25

export function perpInitialRate(currency) {
  const name = String(currency || '').trim().toUpperCase()
  return PERP_IM[name] ?? DEFAULT_PERP_IM
}

/** Positive USDC the perpetual locks. Size is coin. Spot is the index. */
export function perpInitialMargin(currency, size, spot) {
  const coins = Number(size)
  const px = Number(spot)
  if (!(coins > 0) || !(px > 0)) return Infinity
  return coins * px * perpInitialRate(currency)
}
