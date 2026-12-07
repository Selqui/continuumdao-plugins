import assert from 'node:assert/strict'
import test from 'node:test'
import { walkBacktest } from '../extension/backtest.js'
import { perpInitialMargin } from '../extension/margin.js'
import {
  DAY_SECONDS,
  analysisDue,
  barDecision,
  clampBacktest,
  fitPackage,
  hedgeCoinSize,
  netPerpOrder,
  routeStructure,
} from '../extension/select.js'

const HOUR = 3600

function longOpen(extra = {}) {
  return {
    side: 'long',
    structure: 'long-call',
    entry: 100,
    strike: 110,
    invalidation: 90,
    target: 130,
    sellDeltaDays: 7,
    openedAtSec: 0,
    hedge: { side: 'short', size: 1, suspended: false, fill: 100 },
    ...extra,
  }
}

test('hedge size covers the option loss down to the invalidation', () => {
  const size = hedgeCoinSize({ lossPerContract: 4, contracts: 2, distance: 10 })
  assert.equal(size, 0.8)
  assert.equal(hedgeCoinSize({ lossPerContract: 0.0001, contracts: 1, distance: 10 }), 0)
})

test('percent budget refuses a package whose premium plus perp margin does not fit', () => {
  const margin = perpInitialMargin('ETH', 0.8, 2000)
  assert.ok(margin > 50)
  const fitted = fitPackage({
    currency: 'ETH',
    ask: 8,
    lossPerContract: 8,
    distance: 10,
    spot: 2000,
    budget: 50,
    hedgeRequired: true,
  })
  assert.equal(fitted.qty, 0)
  const small = fitPackage({
    currency: 'ETH',
    ask: 2,
    lossPerContract: 2,
    distance: 100,
    spot: 100,
    budget: 50,
    hedgeRequired: true,
  })
  assert.equal(small.qty >= 1, true)
  assert.ok(small.used <= 50)
})

test('a bullish stop closes the option and the short', () => {
  const decision = barDecision(longOpen(), { high: 101, low: 89, close: 91 }, 10, false)
  assert.deepEqual(decision, { action: 'close', reason: 'invalidation' })
})

test('a close above the call strike flattens only the short', () => {
  const decision = barDecision(longOpen(), { high: 112, low: 105, close: 111 }, 10, false)
  assert.equal(decision.action, 'suspend')
})

test('a later close below the entry reopens the short', () => {
  const held = longOpen({ hedge: { side: 'short', size: 0, suspended: true } })
  const decision = barDecision(held, { high: 102, low: 97, close: 99 }, 10, false)
  assert.equal(decision.action, 'reopen')
})

test('a bearish stop, strike, and reopen mirror the call', () => {
  const held = {
    side: 'short',
    entry: 100,
    strike: 90,
    invalidation: 110,
    sellDeltaDays: 7,
    openedAtSec: 0,
    hedge: { side: 'long', size: 1, suspended: false },
  }
  assert.equal(barDecision(held, { high: 111, low: 100, close: 108 }, 10, false).reason, 'invalidation')
  assert.equal(barDecision(held, { high: 95, low: 88, close: 89 }, 10, false).action, 'suspend')
  const flat = { ...held, hedge: { side: 'long', size: 0, suspended: true } }
  assert.equal(barDecision(flat, { high: 102, low: 99, close: 101 }, 10, false).action, 'reopen')
})

test('a target touch does not sell an in-the-money call', () => {
  const decision = barDecision(longOpen(), { high: 140, low: 120, close: 125 }, 10, true)
  assert.equal(decision.action, 'suspend')
  assert.notEqual(decision.reason, 'target')
})

test('the sell day sells an in-the-money call', () => {
  const opened = 10 * DAY_SECONDS
  const held = longOpen({ openedAtSec: opened })
  const onSellDay = opened + 7 * DAY_SECONDS + 3600
  const decision = barDecision(held, { high: 140, low: 120, close: 130 }, onSellDay, true)
  assert.deepEqual(decision, { action: 'close', reason: 'sell-delta' })
})

test('a call hedge and a put hedge net to one perpetual', () => {
  const order = netPerpOrder('ETH', {
    hedge: { side: 'short', size: 1.2 },
  }, {
    hedge: { side: 'long', size: 0.5 },
  }, 0)
  assert.equal(order.direction, 'sell')
  assert.equal(order.amount, 0.7)
  assert.equal(order.instrumentName, 'ETH-PERP')
})

test('a channel without a side is skipped', () => {
  const route = routeStructure({
    analysisType: 'chart_patterns',
    analysis: { patternName: 'Ascending Channel', chartPatternTradeSetup: { entryPhase: 'inside_pattern' } },
    idea: { status: 'none' },
    spot: 100,
  })
  assert.equal(route.skip, true)
})

test('a second step inside the same analysis candle does not analyse', () => {
  const first = 1_700_000_000
  const candles = [
    { timestampMs: first * 1000, close: 100 },
    { timestampMs: (first + 4 * HOUR) * 1000, close: 101 },
  ]
  const period = 4 * HOUR
  const opened = analysisDue(candles, period, first + 4 * HOUR, null)
  assert.equal(opened.due, true)
  const again = analysisDue(candles, period, first + 4 * HOUR + 30 * 60, opened.open)
  assert.equal(again.due, false)
  const next = analysisDue(candles, period, first + 8 * HOUR, opened.open)
  assert.equal(next.due, true)
})

function chain(ts, bid, ask) {
  return {
    ts,
    spot: 100,
    tickers: [{
      instrumentName: 'ETH-20260101-110-C',
      type: 'call',
      strike: 110,
      expiry: ts + 20 * DAY_SECONDS,
      bid,
      ask,
      mark: bid,
      modelPrice: ask + 1,
      iv: 0.5,
      delta: 0.3,
    }],
  }
}

test('backtest option fills use the stored ask and bid, not the model', async () => {
  const start = 1_700_000_000
  const bars = []
  const analysis = []
  for (let i = 0; i < 6; i += 1) {
    const ts = start + i * 1800
    bars.push({ timestampMs: ts * 1000, open: 100, high: 101, low: 99, close: 100 })
  }
  analysis.push({ timestampMs: (start - 4 * HOUR) * 1000, open: 100, high: 101, low: 99, close: 100 })
  const snapshots = [chain(start, 1, 1.2), chain(start + 5 * 1800, 3, 4)]
  let calls = 0
  const walked = await walkBacktest({
    snapshots,
    bars,
    analysisCandles: analysis,
    analysisPeriodSec: 4 * HOUR,
    candleCount: 1,
    buyDeltaDays: 14,
    sellDeltaDays: 7,
    percent: 100,
    underlying: 'ETH',
    analysisType: 'supertrend',
    startDays: null,
    nowSec: start + 10 * DAY_SECONDS,
    initialBalanceUsdc: 1000,
    analysisAt: async () => {
      calls += 1
      return {
        route: {
          structure: 'long-call',
          side: 'long',
          slot: 'call',
          entry: 100,
          invalidation: 90,
          target: 130,
          pattern: 'trend',
        },
      }
    },
  })
  assert.equal(walked.error, undefined)
  const opened = walked.ledger.find((row) => row.status === 'opened')
  assert.equal(opened.optionPrice, 1.2)
  assert.notEqual(opened.optionPrice, 1.436021)
  assert.equal(calls, 1)
  const later = await walkBacktest({
    snapshots,
    bars: bars.slice(0, 2),
    analysisCandles: analysis,
    analysisPeriodSec: 4 * HOUR,
    candleCount: 1,
    buyDeltaDays: 14,
    sellDeltaDays: 7,
    percent: 100,
    underlying: 'ETH',
    analysisType: 'supertrend',
    nowSec: start + 1800,
    initialBalanceUsdc: 1000,
    analysisAt: async () => {
      calls += 1
      return { route: { skip: true, reason: 'No clear trade idea.' } }
    },
  })
  assert.equal(later.analysisCalls, 1)
})

test('a backtest merges every expiry stored at the same time', async () => {
  const start = 1_700_000_000
  const bars = []
  for (let i = 0; i < 3; i += 1) {
    const ts = start + i * 1800
    bars.push({ timestampMs: ts * 1000, open: 100, high: 101, low: 99, close: 100 })
  }
  const far = {
    ts: start,
    spot: 100,
    tickers: [{
      instrumentName: 'ETH-FAR-110-C',
      type: 'call',
      strike: 110,
      expiry: start + 20 * DAY_SECONDS,
      index: 100,
      bid: 1,
      ask: 1.2,
      mark: 1,
      modelPrice: 3,
      iv: 0.5,
      delta: 0.3,
    }],
  }
  const near = {
    ts: start,
    spot: 100,
    tickers: [{
      instrumentName: 'ETH-NEAR-110-C',
      type: 'call',
      strike: 110,
      expiry: start + 2 * DAY_SECONDS,
      index: 100,
      bid: 1,
      ask: 9,
      mark: 1,
      modelPrice: 10,
      iv: 0.5,
      delta: 0.3,
    }],
  }
  const walked = await walkBacktest({
    snapshots: [far, near],
    bars,
    analysisCandles: [{ timestampMs: (start - 4 * HOUR) * 1000, open: 100, high: 101, low: 99, close: 100 }],
    analysisPeriodSec: 4 * HOUR,
    candleCount: 1,
    buyDeltaDays: 14,
    sellDeltaDays: 7,
    percent: 100,
    underlying: 'ETH',
    analysisType: 'chart_patterns',
    nowSec: start + 10 * DAY_SECONDS,
    initialBalanceUsdc: 1000,
    analysisAt: async () => ({
      route: {
        structure: 'long-call',
        side: 'long',
        slot: 'call',
        entry: 100,
        invalidation: 90,
        target: 130,
        pattern: 'trend',
      },
    }),
  })
  const opened = walked.ledger.find((row) => row.status === 'opened')
  assert.equal(opened.optionPrice, 1.2)
  assert.equal(walked.skipped.reasons['No listed expiry on or after the buy date.'], undefined)
})

test('start before the first snapshot is clamped and told', () => {
  const earliest = 1_700_000_000
  const latest = earliest + 10 * DAY_SECONDS
  const gate = clampBacktest([{ ts: earliest }, { ts: latest }], 30, latest, 14)
  assert.equal(gate.span.start, earliest)
  assert.match(gate.spanNote, /first stored snapshot/)
})

test('a start after the last snapshot does not walk', () => {
  const latest = 1_700_000_000
  const gate = clampBacktest([{ ts: latest - DAY_SECONDS }, { ts: latest }], 1, latest + 10 * DAY_SECONDS, 14)
  assert.match(gate.error, /after the last stored snapshot/)
})

test('an invalidation close receives the stored bid', async () => {
  const start = 1_700_000_000
  const expiry = start + 20 * DAY_SECONDS
  const ticker = (ts, bid, ask) => ({
    ts,
    spot: 100,
    tickers: [{
      instrumentName: 'ETH-20260101-110-C',
      type: 'call',
      strike: 110,
      expiry,
      bid,
      ask,
      mark: bid,
      modelPrice: 99,
      iv: 0.5,
      delta: 0.3,
    }],
  })
  const openBar = { timestampMs: start * 1000, open: 100, high: 101, low: 99, close: 100 }
  const stopBar = { timestampMs: (start + 1800) * 1000, open: 100, high: 100, low: 80, close: 85 }
  const walked = await walkBacktest({
    snapshots: [ticker(start, 1, 1.2), ticker(start + 1800, 0.4, 0.5)],
    bars: [openBar, stopBar],
    analysisCandles: [{ timestampMs: (start - 4 * HOUR) * 1000, close: 100, high: 101, low: 99, open: 100 }],
    analysisPeriodSec: 4 * HOUR,
    candleCount: 1,
    buyDeltaDays: 14,
    sellDeltaDays: 7,
    percent: 100,
    underlying: 'ETH',
    analysisType: 'supertrend',
    nowSec: start + 3600,
    initialBalanceUsdc: 1000,
    analysisAt: async () => ({
      route: {
        structure: 'long-call',
        side: 'long',
        slot: 'call',
        entry: 100,
        invalidation: 90,
        pattern: 'trend',
      },
    }),
  })
  const closed = walked.ledger.find((row) => row.status === 'closed')
  assert.ok(closed)
  assert.equal(closed.optionPrice, 0.4)
  assert.equal(closed.reason, 'invalidation')
  assert.equal(walked.analysisCalls, 1)
})
