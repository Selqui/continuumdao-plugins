/*
 * Replay stored snapshot documents.
 * Buys fill at the stored ask. Sells fill at the stored bid.
 * A step whose smile is too thin is priced with Black-76 and counted.
 */

import { blackScholesMerton, dividendForForward } from './black.js'
import { fitHeston, hestonPrice } from './heston.js'

function findTicker(document, order) {
  const tickers = document.tickers ?? []
  if (order.instrumentName) {
    const named = tickers.find((row) => row.instrumentName === order.instrumentName)
    if (named) return named
  }
  return tickers.find((row) => (
    Number(row.strike) === Number(order.strike)
    && String(row.type) === String(order.type)
    && Number(row.expiry) === Number(order.expiry)
  )) ?? null
}

function modelFor(ticker, fit, rate, points) {
  if (!(ticker.time > 0) || !(ticker.strike > 0) || !ticker.type) return null
  const spot = Number(ticker.index)
  if (!(spot > 0)) return null
  const forward = ticker.forward ?? spot
  const dividend = dividendForForward(spot, forward, ticker.time, rate)
  const base = { type: ticker.type, spot, strike: ticker.strike, time: ticker.time, rate, dividend }
  if (fit.heston) {
    return hestonPrice({ ...base, ...fit.heston }, points)
  }
  if (!(ticker.iv > 0)) return null
  return blackScholesMerton({ ...base, vol: ticker.iv })
}

/**
 * strategy receives { document, fit } and returns { orders }.
 * Each order is a signed size. Positive buys, negative sells.
 */
export function replaySnapshots(documents, strategy, options = {}) {
  const rate = options.rate ?? 0
  const points = options.points ?? 80
  const ordered = [...(documents ?? [])].sort((a, b) => Number(a.ts) - Number(b.ts))
  const trades = []
  const steps = []
  let skippedHeston = 0
  for (const document of ordered) {
    const fit = fitHeston(document.tickers ?? [], {
      now: document.ts,
      rate,
      points: options.fitPoints ?? points,
      maxIter: options.maxIter ?? 12,
    })
    if (!fit.heston) skippedHeston += 1
    const orders = strategy({ document, fit })?.orders ?? []
    const fills = []
    for (const order of orders) {
      const ticker = findTicker(document, order)
      const size = Number(order.size)
      if (!ticker || !Number.isFinite(size) || size === 0) continue
      const price = size > 0 ? Number(ticker.ask) : Number(ticker.bid)
      if (!Number.isFinite(price)) continue
      const model = modelFor(ticker, fit, rate, points)
      fills.push({
        ts: document.ts,
        instrumentName: ticker.instrumentName ?? null,
        size,
        price,
        premium: -size * price,
        model,
        venueGreeks: {
          delta: ticker.delta ?? null,
          gamma: ticker.gamma ?? null,
          theta: ticker.theta ?? null,
          vega: ticker.vega ?? null,
          rho: ticker.rho ?? null,
        },
      })
    }
    trades.push(...fills)
    steps.push({
      ts: document.ts,
      engine: fit.engine,
      singleExpiry: fit.singleExpiry,
      reason: fit.reason,
      fills,
    })
  }
  return { trades, steps, skippedHeston, stepCount: steps.length }
}
