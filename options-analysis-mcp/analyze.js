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

function requireSnapshot(store, venue, underlying, asOf) {
  const name = String(underlying ?? '').trim().toUpperCase()
  const book = String(venue ?? '').trim().toLowerCase()
  if (book !== 'derive' && book !== 'rysk') throw new Error('venue must be derive or rysk.')
  if (!name) throw new Error('underlying is required.')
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
