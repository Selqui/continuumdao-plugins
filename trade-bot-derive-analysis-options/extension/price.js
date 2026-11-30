/*
 * Fair prices for one expiry.
 * Stored snapshots use the selected model. A missing dry-run or live
 * snapshot falls back to Black-Scholes. A backtest does not.
 */

import { blackScholesMerton, priceSnapshot, yearFraction } from '@continuumdao/quantlib'
import { num } from './select.js'

function roundStrike(spot) {
  if (spot >= 1000) return 10
  if (spot >= 100) return 1
  if (spot >= 10) return 0.5
  return 0.1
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

/** Black-Scholes grid used only when a dry-run or live snapshot is missing. */
export function fallbackChain({ underlying, spot, nowSec, expiry, vol, strikes }) {
  const time = yearFraction(nowSec, expiry)
  const step = roundStrike(spot)
  const grid = strikes && strikes.length
    ? strikes
    : Array.from({ length: 13 }, (_, index) => Number((spot + (index - 6) * step).toFixed(8))).filter((strike) => strike > 0)
  const rows = []
  for (const type of ['call', 'put']) {
    for (const strike of grid) {
      const priced = blackScholesMerton({ type, spot, strike, vol, time, rate: 0, dividend: 0 })
      const ymd = new Date(expiry * 1000).toISOString().slice(0, 10).replace(/-/g, '')
      rows.push({
        instrumentName: `${underlying}-${ymd}-${strike}-${type === 'call' ? 'C' : 'P'}`,
        type,
        strike,
        expiry,
        bid: priced.price,
        ask: priced.price,
        modelPrice: priced.price,
        side: 'inside',
        delta: priced.delta,
      })
    }
  }
  return { source: 'black-scholes-fallback', rows }
}

export function priceSnapshotChain(snapshot, model, expiry) {
  const tickers = (snapshot.tickers || []).filter((row) => num(row.expiry) === expiry)
  const priced = priceSnapshot({ ...snapshot, tickers }, { model })
  const refused = model === 'heston' && priced.rows.length > 0 && priced.rows.every((row) => row.modelPrice == null)
  if (refused) return { error: priced.hestonReason || 'heston fit refused', rows: [], source: 'snapshot' }
  return {
    source: 'snapshot',
    rows: priced.rows.map((row) => ({
      instrumentName: row.instrumentName,
      type: row.type,
      strike: row.strike,
      expiry: row.expiry,
      bid: row.venue && row.venue.bid,
      ask: row.venue && row.venue.ask,
      modelPrice: row.modelPrice,
      side: row.side,
      delta: (row.venue && row.venue.delta != null) ? row.venue.delta : (row.greeks && row.greeks.delta),
      reason: row.reason,
    })),
  }
}
