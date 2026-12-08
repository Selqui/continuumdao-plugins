/*
 * Fair prices for one expiry.
 * Stored snapshots use the selected model. A missing dry-run or live
 * snapshot falls back to Black-Scholes. A backtest does not.
 * The surface argument fits the tested volatility surface instead, and does not fall back.
 */

import { blackScholesMerton, fitMarket, priceSnapshot, readDeriveTicker, yearFraction } from '@continuumdao/quantlib'
import { num, takerFeePerUnit } from './select.js'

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
        iv: vol,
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
    rows: priced.rows.map((row) => {
      const ticker = tickers.find((item) => item.instrumentName === row.instrumentName
        || (item.type === row.type && num(item.strike) === num(row.strike)))
      return {
        instrumentName: row.instrumentName,
        type: row.type,
        strike: row.strike,
        expiry: row.expiry,
        bid: row.venue && row.venue.bid,
        ask: row.venue && row.venue.ask,
        modelPrice: row.modelPrice,
        side: row.side,
        delta: (row.venue && row.venue.delta != null) ? row.venue.delta : (row.greeks && row.greeks.delta),
        iv: num(ticker && ticker.iv) ?? num(row.iv),
        index: num(ticker && ticker.index),
        mark: num(ticker && ticker.mark),
        amountStep: num(ticker && (ticker.amountStep ?? ticker.amount_step)),
        minimumAmount: num(ticker && (ticker.minimumAmount ?? ticker.minimum_amount)),
        takerFeeRate: num(ticker && (ticker.takerFeeRate ?? ticker.taker_fee_rate)),
        baseFee: num(ticker && (ticker.baseFee ?? ticker.base_fee)),
        markPriceFeeRateCap: num(ticker && (ticker.markPriceFeeRateCap ?? ticker.mark_price_fee_rate_cap)),
        reason: row.reason,
      }
    }),
  }
}

export function surfaceRequested(value) {
  if (value === true || value === 'true' || value === 1 || value === '1') return true
  if (typeof value !== 'string') return false
  const word = value.trim().toLowerCase()
  return word === 'on' || word === 'surface'
}

function sideOf(fair, bid, ask) {
  if (fair == null || bid == null || ask == null) return null
  if (fair > ask) return 'cheap'
  if (fair < bid) return 'rich'
  return 'inside'
}

function surfaceReason(fitted, expiry) {
  const hit = (fitted.failures || []).find((row) => Number(row.expiry) === Number(expiry))
  if (hit && hit.reason) return `The volatility surface refused this expiry: ${hit.reason}.`
  if (!fitted.model && !(fitted.contracts || []).length) return 'The volatility surface did not fit.'
  return 'The volatility surface did not price this expiry.'
}

const surfaceCache = new WeakMap()

function fitSurface(snapshot, now, buyDeltaDays) {
  const tickers = (snapshot.tickers || [])
    .map((row) => readDeriveTicker(row, now))
    .filter((row) => row.strike != null && row.type && row.iv > 0)
  const duration = Math.max(179, Math.ceil(Number(buyDeltaDays) || 0) + 30)
  const fitted = fitMarket(tickers, {
    now,
    rate: 0,
    errorCap: 0.02,
    expiryStartDays: 1,
    expiryDurationDays: duration,
  })
  const byExpiry = new Map()
  for (const row of fitted.contracts || []) {
    const key = Number(row.expiry)
    const list = byExpiry.get(key) || []
    const bid = row.venueBid
    const ask = row.venueAsk
    list.push({
      instrumentName: row.instrumentName,
      type: row.type,
      strike: row.strike,
      expiry: row.expiry,
      bid,
      ask,
      modelPrice: row.fair,
      side: sideOf(row.fair, bid, ask),
      delta: row.delta,
      iv: row.iv,
    })
    byExpiry.set(key, list)
  }
  return { fitted, byExpiry }
}

/** Venue bid and ask for a market close. No model price. */
export function venueRows(snapshot, expiry) {
  const now = num(snapshot && snapshot.ts)
  return (snapshot && snapshot.tickers || [])
    .map((row) => readDeriveTicker(row, now))
    .filter((row) => row.type && num(row.expiry) === num(expiry))
    .map((row) => ({
      instrumentName: row.instrumentName,
      type: row.type,
      strike: row.strike,
      expiry: row.expiry,
      bid: row.bid,
      ask: row.ask,
      modelPrice: null,
      side: null,
      delta: row.delta,
    }))
}

/**
 * Fair prices from the tested volatility surface. A failed fit is an error.
 * The same snapshot is fit once.
 */
/** Black-Scholes value of one leg at a shocked index. The Heston fit is only stored for today's spot. */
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

/** Signed package loss from the current bid or ask to the invalidation. Null when a leg cannot be priced. */
export function packageMove(legs, invalidation, nowSec) {
  const stop = num(invalidation)
  if (!(stop > 0)) return null
  let loss = 0
  for (const leg of legs || []) {
    const ref = leg && leg.action === 'buy' ? num(leg.ask) : num(leg && leg.bid)
    const atStop = valueAtSpot({
      type: leg && leg.type,
      strike: leg && leg.strike,
      expiry: leg && leg.expiry,
      nowSec,
      spot: stop,
      iv: leg && leg.iv,
    })
    if (ref == null || atStop == null) return null
    loss += leg.action === 'buy' ? (ref - atStop) : (atStop - ref)
  }
  return loss
}

export function packageLoss(legs, invalidation, nowSec) {
  const loss = packageMove(legs, invalidation, nowSec)
  return loss > 0 ? loss : null
}

/**
 * Fees one hedge has to earn back across every option leg.
 * An open includes each leg's opening fee. A reopen does not, because those fees are already paid.
 * Both include each leg's close at the invalidation, and the perpetual open and close.
 */
export function packageCoverageFees({ legs, perp, spot, invalidation, nowSec, includeOpen }) {
  let optionFee = 0
  for (const leg of legs || []) {
    const index = num(leg && leg.index) ?? num(spot)
    const mark = num(leg && leg.mark) ?? (leg && leg.action === 'buy' ? num(leg.ask) : num(leg && leg.bid))
    if (includeOpen) optionFee += takerFeePerUnit(leg, index, mark)
    const atStop = valueAtSpot({
      type: leg && leg.type,
      strike: leg && leg.strike,
      expiry: leg && leg.expiry,
      nowSec,
      spot: invalidation,
      iv: leg && leg.iv,
    })
    optionFee += takerFeePerUnit(leg, invalidation, atStop)
  }
  const perpIndex = num(perp && perp.index) ?? num(spot)
  const perpMark = num(perp && perp.mark) ?? num(spot)
  return {
    optionFeePerContract: optionFee,
    perpFeePerCoin: takerFeePerUnit(perp, perpIndex, perpMark) + takerFeePerUnit(perp, invalidation, invalidation),
  }
}

export function priceSurfaceChain(snapshot, now, expiry, options = {}) {
  if (!snapshot || typeof snapshot !== 'object') return { error: 'The volatility surface needs a stored Derive snapshot.' }
  let book = surfaceCache.get(snapshot)
  if (!book) {
    book = fitSurface(snapshot, now, options.buyDeltaDays)
    surfaceCache.set(snapshot, book)
  }
  const rows = book.byExpiry.get(Number(expiry)) || []
  if (!rows.length) return { error: surfaceReason(book.fitted, expiry) }
  return { source: 'surface', model: book.fitted.model || 'surface', rows }
}
