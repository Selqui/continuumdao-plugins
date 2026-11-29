import assert from 'node:assert/strict'
import test from 'node:test'
import { optionSmile } from '../smile.js'

const expiry = 1_800_000_000

test('a smile weights the slope by open interest and skips a thin strike', () => {
  const smile = optionSmile([
    { expiry, type: 'put', strike: 80, forward: 100, iv: 0.4, delta: -0.25, openInterest: 20, volume: 1 },
    { expiry, type: 'call', strike: 100, forward: 100, iv: 0.2, delta: 0.5, openInterest: 1, volume: 10 },
    { expiry, type: 'call', strike: 120, forward: 100, iv: 0.3, delta: 0.25, openInterest: 100, volume: 1 },
  ], { weight: 'openInterest', minOpenInterest: 5 })
  assert.equal(smile.reason, null)
  assert.equal(smile.skipped, 1)
  assert.equal(smile.expiries[0].points.length, 2)
  assert.equal(smile.expiries[0].svi, null)
  assert.equal(smile.expiries[0].sviReason, 'thin smile')
  assert.equal(smile.expiries[0].riskReversal25, 0.3 - 0.4)
  assert.ok(smile.expiries[0].totalWeight > 100)
})

test('a row without liquidity ignores the weight and the floor', () => {
  const smile = optionSmile([
    { expiry, type: 'call', strike: 100, index: 100, iv: 0.2, delta: 0.5 },
    { expiry, type: 'call', strike: 110, index: 100, iv: 0.25, delta: 0.3 },
  ], { weight: 'volume', minVolume: 10 })
  assert.equal(smile.reason, 'no liquidity fields')
  assert.equal(smile.weight, 'none')
  assert.equal(smile.skipped, 0)
  assert.equal(smile.expiries[0].points.length, 2)
})
