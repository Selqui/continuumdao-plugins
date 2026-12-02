import assert from 'node:assert/strict'
import test from 'node:test'
import { priceSurfaceChain, surfaceRequested } from '../extension/price.js'
import { selectLegs, selectSurfaceLegs } from '../extension/select.js'

const expiry = Date.UTC(2026, 0, 20, 8) / 1000

function contract(type, strike, extra) {
  return {
    instrumentName: `ETH-20260120-${strike}-${type === 'call' ? 'C' : 'P'}`,
    type,
    strike,
    expiry,
    bid: 1,
    ask: 1,
    modelPrice: 1,
    side: 'inside',
    delta: type === 'call' ? 0.4 : -0.4,
    ...extra,
  }
}

function chain() {
  return [
    contract('call', 102, { ask: 3, modelPrice: 6, side: 'cheap', delta: 0.7 }),
    contract('call', 105, { ask: 8, modelPrice: 9, side: 'cheap', delta: 0.45 }),
    contract('call', 110, { ask: 4, modelPrice: 5, side: 'cheap', delta: 0.35 }),
    contract('call', 120, { bid: 2, ask: 2.2, modelPrice: 2, side: 'inside', delta: 0.2 }),
    contract('put', 95, { ask: 8, modelPrice: 9, side: 'cheap', delta: -0.45 }),
    contract('put', 90, { ask: 4, modelPrice: 5, side: 'cheap', delta: -0.35 }),
    contract('put', 80, { bid: 2, ask: 2.2, modelPrice: 2, side: 'inside', delta: -0.2 }),
  ]
}

test('surface is on only when the argument is present', () => {
  assert.equal(surfaceRequested(undefined), false)
  assert.equal(surfaceRequested(false), false)
  assert.equal(surfaceRequested('surface'), true)
  assert.equal(surfaceRequested(true), true)
})

test('the surface bull call keeps the target strike and takes the better long strike', () => {
  const nearest = selectLegs({ structure: 'bull-call', expiry, target: 120 }, chain(), 100)
  assert.deepEqual(nearest.legs.map((leg) => leg.strike), [102, 120])
  const picked = selectSurfaceLegs({ structure: 'bull-call', expiry, target: 120 }, chain(), 100)
  assert.deepEqual(picked.legs.map((leg) => leg.strike), [110, 120])
  assert.equal(picked.legs[0].action, 'buy')
  assert.equal(picked.legs[1].action, 'sell')
})

test('a long strike above fair is not the surface choice', () => {
  const rows = chain().map((row) => (row.strike === 110 ? { ...row, ask: 9, modelPrice: 5, side: 'rich' } : row))
  const picked = selectSurfaceLegs({ structure: 'bull-call', expiry, target: 120 }, rows, 100)
  assert.deepEqual(picked.legs.map((leg) => leg.strike), [105, 120])
})

test('the surface refuses when nothing in the delta band is fair', () => {
  const rows = chain().map((row) => (row.action ? row : { ...row, ask: 20, modelPrice: 1, side: 'rich', bid: 0.1 }))
  const picked = selectSurfaceLegs({ structure: 'bull-call', expiry, target: 120 }, rows, 100)
  assert.match(picked.error, /delta band/)
})

test('a snapshot with no implied vol refuses the surface', () => {
  const priced = priceSurfaceChain({
    tickers: [contract('call', 105), contract('call', 110)],
  }, expiry - 86400, expiry, { buyDeltaDays: 14 })
  assert.match(priced.error, /surface/)
})
