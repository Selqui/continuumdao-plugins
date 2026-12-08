/**
 * Fair prices for one expiry.
 * The model decides whether a buy is cheap and what the option is worth at the invalidation.
 * A backtest fill does not use this price.
 */

import { blackScholesMerton, priceSnapshot, yearFraction } from '@continuumdao/quantlib'

function num(value) {
  const n = typeof value === 'string' ? Number.parseFloat(value) : Number(value)
  return Number.isFinite(n) ? n : null
}

export function realizedVol(closes, periodsPerYear) {
  const rets = []
  for (let i = 1; i < closes.length; i += 1) {
    if (closes[i - 1] > 0 && closes[i] > 0) rets.push(Math.log(closes[i] / closes[i - 1]))
  }
  if (rets.length < 2 || !(periodsPerYear > 0)) return null
  const mean = rets.reduce((sum, value) => sum + value, 0) / rets.length
  const variance = rets.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (rets.length - 1)
  const vol = Math.sqrt(variance) * Math.sqrt(periodsPerYear)
  return vol > 0 ? vol : null
}

export function priceSnapshotChain(snapshot, model, expiry) {
  const tickers = (snapshot.tickers || []).filter((row) => num(row.expiry) === expiry)
  const amounts = new Map()
  const carried = new Map()
  for (const row of tickers) {
    const name = String(row.instrumentName || '').trim().toUpperCase()
    if (!name) continue
    if (num(row.amountStep) > 0 && num(row.minimumAmount) > 0) {
      amounts.set(name, { amountStep: num(row.amountStep), minimumAmount: num(row.minimumAmount) })
    }
    carried.set(name, {
      index: num(row.index),
      takerFeeRate: num(row.takerFeeRate),
      baseFee: num(row.baseFee),
      markPriceFeeRateCap: num(row.markPriceFeeRateCap),
    })
  }
  const priced = priceSnapshot({ ...snapshot, tickers }, { model })
  const refused = model === 'heston' && priced.rows.length > 0 && priced.rows.every((row) => row.modelPrice == null)
  if (refused) return { error: priced.hestonReason || 'heston fit refused', rows: [], source: 'snapshot' }
  return {
    source: 'snapshot',
    rows: priced.rows.map((row) => {
      const name = String(row.instrumentName || '').trim().toUpperCase()
      const amount = amounts.get(name)
      const extra = carried.get(name) || {}
      return {
        instrumentName: row.instrumentName,
        type: row.type,
        strike: row.strike,
        expiry: row.expiry,
        bid: row.venue && row.venue.bid,
        ask: row.venue && row.venue.ask,
        mark: row.venue && row.venue.mark,
        modelPrice: row.modelPrice,
        side: row.side,
        delta: (row.venue && row.venue.delta != null) ? row.venue.delta : (row.greeks && row.greeks.delta),
        iv: row.iv,
        reason: row.reason,
        ...(amount || {}),
        ...extra,
      }
    }),
  }
}

/** Model price of one option with spot replaced. The fill stays the venue bid or ask. */
export function valueAtSpot({ type, strike, expiry, nowSec, spot, iv }) {
  const vol = num(iv)
  const time = expiry != null && nowSec != null ? yearFraction(nowSec, expiry) : null
  if (!(vol > 0) || !(time > 0) || !(spot > 0) || !(strike > 0)) return null
  try {
    return blackScholesMerton({ type, spot, strike, vol, time, rate: 0, dividend: 0 }).price
  } catch {
    return null
  }
}
