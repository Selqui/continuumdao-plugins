import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { assessOption, impliedVolatility, priceOptions, smileFor } from '../analyze.js'
import { databaseFile, openOptionsDatabase } from '../db.js'
import { black76 } from '../../lib/quantlib/black.js'

const expiry = 1_800_000_000
const ts = expiry - 40 * 24 * 60 * 60

function memoryStore(snapshot) {
  return {
    list() {
      return [{ venue: snapshot.venue, underlying: snapshot.underlying, snapshots: 1, latest: snapshot.ts }]
    },
    latest(venue, underlying) {
      if (venue === snapshot.venue && underlying === snapshot.underlying) return snapshot
      return null
    },
  }
}

test('Derive mark vol round-trips and a thin strike drops out of the smile', () => {
  const mark = black76({ type: 'call', strike: 100, forward: 100, vol: 0.2, time: 0.1, rate: 0 }).price
  const store = memoryStore({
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
        openInterest: 10,
        volume: 4,
      },
      {
        instrumentName: 'ETH-80-P',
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
        openInterest: 1,
        volume: 1,
      },
    ],
  })
  const priced = priceOptions(store, { venue: 'derive', underlying: 'eth', model: 'black76' })
  assert.equal(priced.rows[0].side, 'inside')
  assert.ok(Math.abs(priced.rows[0].modelPrice - mark) < 1e-8)
  const vols = impliedVolatility(store, { venue: 'derive', underlying: 'ETH', strike: 100 })
  assert.ok(Math.abs(vols.rows[0].ivMark - 0.2) < 1e-5)
  const smile = smileFor(store, { venue: 'derive', underlying: 'ETH', weight: 'openInterest', minOpenInterest: 5 })
  assert.equal(smile.skipped, 1)
  assert.equal(smile.expiries[0].points.length, 1)
  const one = assessOption(store, { venue: 'derive', underlying: 'ETH', model: 'black-scholes', strike: 100, expiry, type: 'call' })
  assert.equal(one.row.strike, 100)
  assert.equal(one.row.side, 'inside')
})

test('a Paradex snapshot prices from the stored mark vol', () => {
  const mark = black76({ type: 'call', strike: 40000, forward: 45000, vol: 0.5, time: 0.2, rate: 0 }).price
  const store = memoryStore({
    ts,
    venue: 'paradex',
    underlying: 'BTC',
    tickers: [{
      instrumentName: 'BTC-USD-15FEB27-40000-C',
      type: 'call',
      strike: 40000,
      expiry,
      time: 0.2,
      index: 45000,
      forward: 45000,
      bid: mark - 10,
      ask: mark + 10,
      mark,
      iv: 0.5,
      delta: 0.55,
      openInterest: 8,
      volume: 2,
    }],
  })
  const priced = priceOptions(store, { venue: 'paradex', underlying: 'btc', model: 'black76' })
  assert.equal(priced.rows[0].side, 'inside')
  const vols = impliedVolatility(store, { venue: 'paradex', underlying: 'BTC' })
  assert.equal(vols.rows[0].ivVenue, 0.5)
})

test('Rysk has no liquidity, so a volume weight is ignored', () => {
  const mark = black76({ type: 'put', strike: 100, forward: 100, vol: 0.3, time: 0.2, rate: 0 }).price
  const store = memoryStore({
    ts,
    venue: 'rysk',
    underlying: 'ETH',
    spot: 100,
    tickers: [{
      type: 'put',
      strike: 100,
      expiry,
      time: 0.2,
      index: 100,
      mark,
      delta: -0.4,
      bid: null,
      ask: null,
    }],
  })
  const smile = smileFor(store, { venue: 'rysk', underlying: 'ETH', weight: 'volume', minVolume: 1 })
  assert.equal(smile.reason, 'no liquidity fields')
  assert.equal(smile.skipped, 0)
  assert.equal(smile.expiries[0].svi, null)
  assert.equal(smile.expiries[0].sviReason, 'thin smile')
  const vol = impliedVolatility(store, { venue: 'rysk', underlying: 'ETH' })
  assert.equal(vol.rows[0].ivVenue, null)
  assert.ok(Math.abs(vol.rows[0].ivMark - 0.3) < 1e-5)
})

test('the sqlite reader returns the latest snapshot at or before asOf', () => {
  const dir = mkdtempSync(join(tmpdir(), 'options-analysis-'))
  const file = databaseFile(dir)
  mkdirSync(join(dir, 'data', 'databases'), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE option_snapshots (
    id INTEGER PRIMARY KEY,
    ts INTEGER NOT NULL,
    venue TEXT NOT NULL,
    underlying TEXT NOT NULL,
    document TEXT NOT NULL
  )`)
  const insert = db.prepare('INSERT INTO option_snapshots (ts, venue, underlying, document) VALUES (?, ?, ?, ?)')
  insert.run(10, 'derive', 'ETH', JSON.stringify({ ts: 10, venue: 'derive', underlying: 'ETH', tickers: [] }))
  insert.run(20, 'derive', 'ETH', JSON.stringify({ ts: 20, venue: 'derive', underlying: 'ETH', tickers: [{ strike: 1 }] }))
  db.close()
  const store = openOptionsDatabase(dir)
  assert.equal(store.list()[0].snapshots, 2)
  assert.equal(store.latest('derive', 'ETH', 10).ts, 10)
  assert.equal(store.latest('derive', 'ETH').tickers[0].strike, 1)
})

test('a thick Derive expiry is priced from SVI and can quote a strike that is not listed', () => {
  const strikes = [70, 80, 90, 100, 110, 125, 140, 170]
  const tickers = strikes.map((strike) => ({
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
  }))
  const store = memoryStore({ ts, venue: 'derive', underlying: 'ETH', tickers })
  const smile = smileFor(store, { venue: 'derive', underlying: 'ETH', quoteStrikes: [95] })
  assert.equal(smile.expiries[0].sviReason, null)
  assert.equal(smile.expiries[0].svi.quotes, 8)
  assert.ok(smile.expiries[0].quoted[0].iv > 0)
  const priced = priceOptions(store, { venue: 'derive', underlying: 'ETH', model: 'svi' })
  assert.ok(priced.rows.every((row) => row.modelPrice > 0 && row.modelVol > 0))
  assert.ok(priced.rows.every((row) => row.side === 'inside'))
})
