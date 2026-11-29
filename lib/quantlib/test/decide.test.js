import assert from 'node:assert/strict'
import test from 'node:test'
import { black76 } from '../black.js'
import {
  assessContract,
  assessRange,
  impliedVols,
  prepareSnapshot,
  priceOption,
  priceSnapshot,
  quoteSide,
  snapshotSmile,
} from '../decide.js'
import { sviVolatility } from '../svi.js'

const expiry = 1_800_000_000
const ts = expiry - 40 * 24 * 60 * 60

test('a snapshot prices, inverts the mark, and refuses SVI on a thin slice', () => {
  const mark = black76({ type: 'call', strike: 100, forward: 100, vol: 0.2, time: 0.1, rate: 0 }).price
  const snapshot = {
    ts,
    venue: 'derive',
    underlying: 'ETH',
    tickers: [
      {
        instrumentName: 'ETH-100-C',
        type: 'call',
        strike: 100,
        expiry,
        time: 0.1,
        index: 100,
        forward: 100,
        bid: mark - 0.2,
        ask: mark + 0.2,
        mark,
        iv: 0.2,
        delta: 0.5,
      },
      {
        type: 'put',
        strike: 80,
        expiry,
        time: 0.1,
        index: 100,
        forward: 100,
        bid: 0.1,
        ask: 0.2,
        mark: 0.15,
        iv: 0.4,
        delta: -0.25,
      },
    ],
  }
  assert.equal(quoteSide(10, 1, 2), 'cheap')
  const priced = priceSnapshot(snapshot, { model: 'black76' })
  assert.equal(priced.rows[0].side, 'inside')
  assert.ok(Math.abs(priced.rows[0].modelPrice - mark) < 1e-8)
  const vols = impliedVols(snapshot, { strike: 100 })
  assert.ok(Math.abs(vols.rows[0].ivMark - 0.2) < 1e-5)
  const one = assessContract(snapshot, { model: 'black-scholes', strike: 100, expiry, type: 'call' })
  assert.equal(one.row.side, 'inside')
  const range = assessRange(snapshot, { model: 'svi' })
  assert.equal(range.counts.skipped, 2)
  assert.equal(range.rows[0].reason, 'thin smile')
  const smile = snapshotSmile(snapshot)
  assert.equal(smile.expiries[0].sviReason, 'thin smile')
  assert.equal(smile.expiries[0].points.length, 2)
})

test('one contract can be priced from a passed SVI fit', () => {
  const strikes = [70, 80, 90, 100, 110, 125, 140, 170]
  const snapshot = {
    ts,
    venue: 'derive',
    underlying: 'ETH',
    tickers: strikes.map((strike) => ({
      type: strike >= 100 ? 'call' : 'put',
      strike,
      expiry,
      time: 0.25,
      index: 100,
      forward: 100,
      bid: 0.01,
      ask: 50,
      mark: 1,
      iv: 0.2 + 0.4 * Math.abs(Math.log(strike / 100)),
      delta: strike >= 100 ? 0.3 : -0.3,
    })),
  }
  const smile = snapshotSmile(snapshot, { quoteStrikes: [95] })
  assert.equal(smile.expiries[0].sviReason, null)
  assert.ok(smile.expiries[0].quoted[0].iv > 0)
  const priced = priceOption({
    model: 'svi',
    type: 'call',
    spot: 100,
    strike: 95,
    forward: 100,
    time: 0.25,
    svi: smile.expiries[0].svi,
  })
  assert.ok(priced.price > 0)
  assert.ok(priced.modelVol > 0)
  assert.equal(priced.reason, null)
})

test('a prepared snapshot is priced and smiled without fitting again', () => {
  const mark = black76({ type: 'call', strike: 100, forward: 100, vol: 0.2, time: 0.1, rate: 0 }).price
  const snapshot = {
    ts,
    venue: 'derive',
    underlying: 'ETH',
    tickers: [{
      type: 'call',
      strike: 100,
      expiry,
      time: 0.1,
      index: 100,
      forward: 100,
      bid: mark - 0.2,
      ask: mark + 0.2,
      mark,
      iv: 0.2,
      delta: 0.5,
      openInterest: 10,
    }],
  }
  const prepared = prepareSnapshot(snapshot)
  const kept = { engine: 'black76', heston: null, singleExpiry: null, reason: 'kept' }
  const svi = { a: 0.01, b: 0.35, sigma: 0.18, rho: -0.35, m: 0.02, forward: 100, time: 0.1 }
  prepared.fit = kept
  prepared.sviByExpiry.set(String(expiry), { expiry, svi, reason: null })
  const priced = priceSnapshot(prepared, { model: 'svi', strike: 100 })
  assert.equal(priced.hestonReason, 'kept')
  assert.ok(Math.abs(priced.rows[0].modelVol - sviVolatility({ ...svi, strike: 100 })) < 1e-12)
  const smile = snapshotSmile(prepared)
  assert.equal(smile.expiries[0].svi, svi)
  const filtered = snapshotSmile(prepared, { minOpenInterest: 50 })
  assert.equal(filtered.skipped, 1)
  assert.notEqual(filtered.expiries[0]?.svi, svi)
  assert.throws(() => priceSnapshot(prepared, { model: 'black76', rate: 0.1 }), /rate does not match/)
})
