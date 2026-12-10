import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyNoSaleCandles,
  backtest,
  candlesSinceOpen,
  parseNoSaleCandles,
  positionOpenTimeMs,
} from '../extension/index.js'

const open = Date.parse('2026-12-10T13:30:00Z')
const step = 30 * 60 * 1000

function bars(count, low = 99) {
  return Array.from({ length: count }, (_, i) => ({
    timestampMs: open + i * step,
    open: 100,
    high: 101,
    low,
    close: 100,
  }))
}

function idea(side, invalidation) {
  return {
    status: 'clear',
    side,
    entry: { price: 100 },
    ...(invalidation ? { invalidation: { price: invalidation } } : {}),
  }
}

test('no-sale-candles defaults to 1 and rejects a fraction', () => {
  assert.deepEqual(parseNoSaleCandles(undefined), { candles: 1 })
  assert.deepEqual(parseNoSaleCandles(''), { candles: 1 })
  assert.deepEqual(parseNoSaleCandles('0'), { candles: 0 })
  assert.deepEqual(parseNoSaleCandles(4), { candles: 4 })
  assert.equal(parseNoSaleCandles('1.5').error, 'no-sale-candles must be a whole number of candles.')
  assert.equal(parseNoSaleCandles(-1).error, 'no-sale-candles must be a whole number of candles.')
})

test('the opening candle has passed none, and the next candle has passed one', () => {
  const candles = bars(3)
  const filledAt = open + 60 * 1000
  assert.equal(candlesSinceOpen(filledAt, [candles[0]]), 0)
  assert.equal(candlesSinceOpen(filledAt, candles.slice(0, 2)), 1)
  assert.equal(candlesSinceOpen(filledAt, candles), 2)
  assert.equal(candlesSinceOpen(open - step, candles), 3)
  assert.equal(candlesSinceOpen(0, candles), null)
})

test('an opposite idea stays while fewer candles than no-sale-candles have passed', () => {
  const close = { decision: 'close', side: 'short', reason: 'The open perpetual is in the opposite direction.', idea: idea('short') }
  const held = applyNoSaleCandles(close, 0, 1)
  assert.equal(held.held, true)
  assert.equal(held.decision.decision, 'nothing')
  assert.equal(held.decision.side, 'short')
  assert.equal(held.decision.reason, 'The open perpetual stays. 0 of 1 no-sale candles have passed.')
  assert.equal(applyNoSaleCandles(close, 1, 1).held, false)
  assert.equal(applyNoSaleCandles(close, 1, 1).decision.decision, 'close')
  assert.equal(applyNoSaleCandles(close, 0, 0).held, false)
  assert.equal(applyNoSaleCandles(close, null, 1).held, true)
  assert.equal(applyNoSaleCandles({ decision: 'nothing', side: 'long' }, 0, 1).held, false)
})

test('the current position opens at the fill that left flat', () => {
  const fills = [
    { coin: 'BTC', time: 1000, side: 'B', sz: '0.02', dir: 'Open Long', startPosition: '0' },
    { coin: 'BTC', time: 2000, side: 'A', sz: '0.02', dir: 'Close Long', startPosition: '0.02' },
    { coin: 'BTC', time: 3000, side: 'B', sz: '0.023', dir: 'Open Long', startPosition: '0' },
    { coin: 'ETH', time: 4000, side: 'A', sz: '1', dir: 'Open Short', startPosition: '0' },
  ]
  assert.equal(positionOpenTimeMs(fills, 'BTC', 'long'), 3000)
  assert.equal(positionOpenTimeMs(fills, 'BTC', 'short'), 0)
  assert.equal(positionOpenTimeMs([
    { coin: 'BTC', time: 5000, side: 'A', sz: '0.01', dir: 'Open Short', startPosition: '0' },
  ], 'BTC', 'short'), 5000)
})

test('a backtest keeps the open through no-sale-candles and still takes a stop', async () => {
  const window = bars(16)
  const run = (noSaleCandles, invalidation) => backtest({
    candles: window,
    percent: 50,
    leverage: 10,
    noSaleCandles,
    initialBalanceUsdc: '1000',
    ideaAt: async (i) => ({ idea: i < 11 ? idea('long', invalidation) : idea('short', invalidation) }),
  })
  const waited = await run(2)
  const signal = waited.ledger.find((row) => row.reason === 'signal')
  assert.equal(signal.candle, 13)
  assert.equal(signal.barsHeld, 2)
  assert.equal(signal.side, 'long')
  const nextCandle = await run(1)
  const early = nextCandle.ledger.find((row) => row.reason === 'signal')
  assert.equal(early.barsHeld, 1)
  const stopped = await run(5, 99.5)
  const hit = stopped.ledger.find((row) => row.status === 'closed')
  assert.equal(hit.reason, 'invalidation')
  assert.equal(hit.barsHeld, 1)
})
