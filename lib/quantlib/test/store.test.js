import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { jsonlStore } from '../jsonlStore.js'
import { replaySnapshots } from '../replay.js'
import { buildSpreads } from '../spreads.js'
import { buildSnapshot, memoryStore } from '../store.js'

const YEAR = 365.25 * 24 * 60 * 60
const now = 1_700_000_000

function row(strike, iv) {
  return {
    instrumentName: `ETH-${strike}-C`,
    optionType: 'C',
    strike,
    expiry: now + 0.4 * YEAR,
    indexPx: 100,
    forward: 100,
    bidPx: 2,
    askPx: 2.4,
    markPx: 2.2,
    greeks: { iv, delta: 0.45, gamma: 0.02, theta: -0.01, vega: 0.15, rho: 0.03, bid_iv: iv - 0.01, ask_iv: iv + 0.01 },
  }
}

test('a snapshot keeps the ticker fields and its spreads on one document', () => {
  const snapshot = buildSnapshot({
    ts: now,
    venue: 'derive',
    underlying: 'ETH',
    now,
    rows: [90, 100, 110].map((strike) => row(strike, 0.5)),
  })
  snapshot.spreads = buildSpreads(snapshot, [{
    name: 'call vertical',
    legs: [
      { strike: 100, expiry: now + 0.4 * YEAR, type: 'call', size: 1 },
      { strike: 110, expiry: now + 0.4 * YEAR, type: 'call', size: -1 },
    ],
  }])
  const ticker = snapshot.tickers[1]
  assert.equal(ticker.iv, 0.5)
  assert.equal(ticker.delta, 0.45)
  assert.ok(Math.abs(ticker.bidAskWidth - 0.4) < 1e-12)
  assert.equal(ticker.forward, 100)
  const spread = snapshot.spreads[0]
  assert.equal(spread.missing.length, 0)
  assert.equal(spread.netMark, 0)
  assert.ok(spread.netAsk > spread.netBid)
  assert.equal(spread.netDelta, 0)
})

test('a missing spread leg is named', () => {
  const snapshot = buildSnapshot({
    ts: now,
    venue: 'derive',
    underlying: 'ETH',
    now,
    rows: [row(100, 0.5)],
  })
  const [spread] = buildSpreads(snapshot, [{
    name: 'broken',
    legs: [
      { strike: 100, expiry: now + 0.4 * YEAR, type: 'call', size: 1 },
      { strike: 150, expiry: now + 0.4 * YEAR, type: 'call', size: -1 },
    ],
  }])
  assert.equal(spread.netMark, null)
  assert.equal(spread.missing.length, 1)
})

test('Rysk snapshot stores inventory and the quote', () => {
  const snapshot = buildSnapshot({
    ts: now,
    venue: 'rysk',
    underlying: 'ETH',
    spot: 100,
    inventory: { ETH: { strikes: { '100': [now] }, expiries: [now] } },
    quotes: [{ strike: 100, expiry: now + YEAR, isPut: true, price: '3.5', size: '1', validUntil: now + 60, collateral: '0xabc' }],
  })
  assert.equal(snapshot.tickers[0].type, 'put')
  assert.equal(snapshot.tickers[0].mark, 3.5)
  assert.equal(snapshot.tickers[0].iv, null)
  assert.equal(snapshot.inventory.ETH.expiries[0], now)
})

test('memory and JSONL stores return the same document in time order', async () => {
  const first = buildSnapshot({ ts: now, venue: 'derive', underlying: 'ETH', now, rows: [row(100, 0.5)] })
  const second = buildSnapshot({ ts: now + 60, venue: 'derive', underlying: 'ETH', now: now + 60, rows: [row(100, 0.55)] })
  const memory = memoryStore()
  await memory.append(second)
  await memory.append(first)
  const fromMemory = await memory.load({ venue: 'derive', underlying: 'eth', from: now, to: now + 60 })
  assert.deepEqual(fromMemory.map((doc) => doc.ts), [now, now + 60])

  const dir = await mkdtemp(join(tmpdir(), 'quantlib-'))
  try {
    const files = jsonlStore(dir)
    await files.append(second)
    await files.append(first)
    const fromFile = await files.load({ venue: 'derive', underlying: 'ETH' })
    assert.equal(fromFile.length, 2)
    assert.equal(fromFile[0].ts, now)
    assert.equal(fromFile[0].tickers[0].iv, 0.5)
    assert.deepEqual(fromFile[1].tickers[0].strike, fromMemory[1].tickers[0].strike)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('replay fills at the ask and the bid and counts a thin smile', () => {
  const spot = buildSnapshot({
    ts: now,
    venue: 'derive',
    underlying: 'ETH',
    now,
    rows: [90, 100, 110].map((strike) => row(strike, 0.5)),
  })
  const laterRows = [80, 90, 100, 110, 120].map((strike) => row(strike, 0.5))
  const later = buildSnapshot({ ts: now + 3600, venue: 'derive', underlying: 'ETH', now: now + 3600, rows: laterRows })
  const result = replaySnapshots([later, spot], ({ document }) => ({
    orders: [{ instrumentName: 'ETH-100-C', size: document.ts === now ? 1 : -2 }],
  }), { fitPoints: 30, maxIter: 3, points: 30 })
  assert.equal(result.stepCount, 2)
  assert.equal(result.skippedHeston, 1)
  assert.equal(result.steps[0].engine, 'black76')
  assert.equal(result.steps[1].engine, 'heston')
  assert.equal(result.trades[0].price, 2.4)
  assert.equal(result.trades[0].premium, -2.4)
  assert.equal(result.trades[1].price, 2)
  assert.equal(result.trades[1].premium, 4)
  assert.equal(result.trades[0].venueGreeks.delta, 0.45)
  assert.ok(result.trades[0].model.price > 0)
})
