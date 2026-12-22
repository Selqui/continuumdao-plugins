/*
 * Read stored snapshots and hand them to quantlib.
 * This module does not price. Plugins call the same functions directly.
 */

import {
  assessContract,
  assessRange,
  impliedVols,
  priceSnapshot,
  snapshotSmile,
} from '@continuumdao/quantlib'

function mergeSnapshots(docs) {
  const first = docs[0]
  if (docs.length === 1) return first
  return {
    ...first,
    tickers: docs.flatMap((doc) => doc.tickers ?? []),
    spreads: docs.flatMap((doc) => doc.spreads ?? []),
  }
}

function requireSnapshot(store, venue, underlying, asOf) {
  const name = String(underlying ?? '').trim().toUpperCase()
  const book = String(venue ?? '').trim().toLowerCase()
  if (book !== 'derive' && book !== 'rysk' && book !== 'paradex') {
    throw new Error('venue must be derive, rysk, or paradex.')
  }
  if (!name) throw new Error('underlying is required.')
  if (typeof store.history === 'function') {
    const cutoff = asOf == null ? Number.POSITIVE_INFINITY : Number(asOf)
    const eligible = store.history(book, name).filter((row) => Number(row.ts) <= cutoff)
    if (!eligible.length) throw new Error(`no ${book} ${name} snapshot`)
    const latestTs = Number(eligible[eligible.length - 1].ts)
    return mergeSnapshots(eligible.filter((row) => Number(row.ts) === latestTs).map((row) => row.document))
  }
  const snapshot = store.latest(book, name, asOf ?? null)
  if (!snapshot) throw new Error(`no ${book} ${name} snapshot`)
  return snapshot
}

export function listStoredOptions(store) {
  return { rows: store.list() }
}

export function priceOptions(store, input) {
  return priceSnapshot(requireSnapshot(store, input.venue, input.underlying, input.asOf), input)
}

export function impliedVolatility(store, input) {
  return impliedVols(requireSnapshot(store, input.venue, input.underlying, input.asOf), input)
}

export function smileFor(store, input) {
  return snapshotSmile(requireSnapshot(store, input.venue, input.underlying, input.asOf), input)
}

export function assessOption(store, input) {
  try {
    return assessContract(requireSnapshot(store, input.venue, input.underlying, input.asOf), input)
  } catch (error) {
    if (error instanceof Error && error.message === 'no contract') {
      throw new Error(`no ${input.venue} ${String(input.underlying).toUpperCase()} contract`)
    }
    throw error
  }
}

export function assessOptionRange(store, input) {
  return assessRange(requireSnapshot(store, input.venue, input.underlying, input.asOf), input)
}
