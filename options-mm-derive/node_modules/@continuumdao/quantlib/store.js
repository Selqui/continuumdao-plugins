/*
 * Snapshot documents and the append/load store contract.
 * A later Mongo store implements the same two methods.
 */

import { readDeriveTicker } from './derive.js'

export function selectDocuments(documents, query = {}) {
  const venue = query.venue == null ? null : String(query.venue)
  const underlying = query.underlying == null ? null : String(query.underlying).toUpperCase()
  return (documents ?? [])
    .filter((doc) => {
      if (venue && doc.venue !== venue) return false
      if (underlying && String(doc.underlying ?? '').toUpperCase() !== underlying) return false
      if (query.from != null && Number(doc.ts) < Number(query.from)) return false
      if (query.to != null && Number(doc.ts) > Number(query.to)) return false
      return true
    })
    .sort((a, b) => Number(a.ts) - Number(b.ts))
}

/** In-memory store. Tests use it as the stand-in for a later Mongo collection. */
export function memoryStore(seed = []) {
  const docs = seed.map((doc) => structuredClone(doc))
  return {
    async append(document) {
      docs.push(structuredClone(document))
    },
    async load(query) {
      return selectDocuments(docs, query)
    },
  }
}

function ryskTicker(quote, spot, ts, underlying) {
  const isPut = quote.isPut === true || quote.type === 'put' || quote.type === 'P'
  return {
    ts,
    venue: 'rysk',
    underlying,
    instrumentName: quote.instrumentName ?? null,
    type: isPut ? 'put' : 'call',
    strike: quote.strike == null ? null : Number(quote.strike),
    expiry: quote.expiry == null ? null : Number(quote.expiry),
    time: quote.time == null ? null : Number(quote.time),
    index: spot,
    forward: quote.forward == null ? null : Number(quote.forward),
    bid: null,
    ask: null,
    mark: quote.price == null ? null : Number(quote.price),
    iv: null,
    bidIv: null,
    askIv: null,
    delta: quote.delta == null || quote.delta === '' || !Number.isFinite(Number(quote.delta)) ? null : Number(quote.delta),
    gamma: null,
    theta: null,
    vega: null,
    rho: null,
    bidAskWidth: null,
    size: quote.size == null ? null : String(quote.size),
    validUntil: quote.validUntil ?? null,
    collateral: quote.collateral ?? null,
  }
}

/**
 * One document for a cron run.
 * Derive rows are ticker objects. Rysk uses spot, inventory, and quotes.
 */
export function buildSnapshot(input) {
  const ts = input.ts
  const venue = input.venue
  const underlying = input.underlying
  if (venue === 'rysk') {
    const spot = input.spot == null ? null : Number(input.spot)
    const tickers = (input.quotes ?? []).map((quote) => ryskTicker(quote, spot, ts, underlying))
    return {
      ts,
      venue,
      underlying,
      spot,
      inventory: input.inventory ?? null,
      tickers,
      spreads: [],
    }
  }
  const tickers = (input.rows ?? []).map((row) => ({
    ts,
    venue,
    underlying,
    ...readDeriveTicker(row, input.now ?? ts),
  }))
  return { ts, venue, underlying, tickers, spreads: [] }
}
