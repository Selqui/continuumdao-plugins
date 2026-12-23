import assert from 'node:assert/strict'
import test from 'node:test'
import {
  backtest,
  ideaIsFlagBounce,
  resolveFlagBounceWait,
} from '../extension/index.js'

const hour = 3600 * 1000
const start = Date.UTC(2026, 11, 23, 0, 0, 0)

function bar(i, o, h, l, c) {
  return { timestampMs: start + i * hour, open: o, high: h, low: l, close: c }
}

const pennant = {
  status: 'clear',
  side: 'long',
  entry: { price: 100 },
  invalidation: { price: 96 },
  target: { price: 110 },
  analysisSetup: { setup: { patternId: 'pennant_bullish', entryPhase: 'inside_pattern', entryOffsetMode: 'bounce' } },
}

const triangle = {
  ...pennant,
  analysisSetup: { setup: { patternId: 'ascending_triangle', entryPhase: 'inside_pattern', entryOffsetMode: 'bounce' } },
}

test('a pennant bounce is a flag bounce and a triangle bounce is not', () => {
  assert.equal(ideaIsFlagBounce(pennant), true)
  assert.equal(ideaIsFlagBounce(triangle), false)
})

test('a pennant bounce waits when the latest candle trades through the stop', () => {
  const rows = [bar(0, 100, 101, 96, 99)]
  const wait = resolveFlagBounceWait({
    idea: pennant,
    canArm: true,
    rows,
    nowMs: start + hour,
    intervalMs: hour,
    currentPrice: 99,
    reclaimBars: 4,
  })
  assert.equal(wait.action, 'wait')
  assert.equal(wait.state.kind, 'flag-bounce')
  assert.match(wait.reason, /traded through the stop/)
  assert.match(wait.reason, /closes in the bounce direction/)
})

test('the same candle close back does not open the pennant bounce', () => {
  const rows = [bar(0, 100, 101, 96, 99)]
  const armed = resolveFlagBounceWait({
    idea: pennant,
    canArm: true,
    rows,
    nowMs: start + hour,
    intervalMs: hour,
    currentPrice: 99,
    reclaimBars: 4,
  })
  const again = resolveFlagBounceWait({
    state: armed.state,
    idea: pennant,
    canArm: true,
    rows,
    nowMs: start + hour,
    intervalMs: hour,
    currentPrice: 99,
    reclaimBars: 4,
  })
  assert.equal(again.action, 'wait')
})

test('a later close back through the stop opens the pennant bounce', () => {
  const leak = [bar(0, 100, 101, 96, 99)]
  const armed = resolveFlagBounceWait({
    idea: pennant,
    canArm: true,
    rows: leak,
    nowMs: start + hour,
    intervalMs: hour,
    currentPrice: 99,
    reclaimBars: 4,
  })
  const opened = resolveFlagBounceWait({
    state: armed.state,
    idea: pennant,
    canArm: true,
    rows: [...leak, bar(1, 98, 100, 97, 99)],
    nowMs: start + 2 * hour,
    intervalMs: hour,
    currentPrice: 99,
    reclaimBars: 4,
  })
  assert.equal(opened.action, 'open')
  assert.equal(opened.entry, 100)
  assert.match(opened.reason, /later candle closed back/)
})

test('a later down close back through the stop does not open the pennant bounce', () => {
  const leak = [bar(0, 100, 101, 96, 99)]
  const armed = resolveFlagBounceWait({
    idea: pennant,
    canArm: true,
    rows: leak,
    nowMs: start + hour,
    intervalMs: hour,
    currentPrice: 99,
    reclaimBars: 4,
  })
  const waiting = resolveFlagBounceWait({
    state: armed.state,
    idea: pennant,
    canArm: true,
    rows: [...leak, bar(1, 100, 100, 97, 99)],
    nowMs: start + 2 * hour,
    intervalMs: hour,
    currentPrice: 99,
    reclaimBars: 4,
  })
  assert.equal(waiting.action, 'wait')
  assert.match(waiting.reason, /closes in the bounce direction/)
})

test('a pennant bounce waits when the latest candle spans both sides', () => {
  const analysis = {
    pattern: {
      id: 'pennant_bullish',
      lines: [
        { label: 'Resistance', kind: 'boundary', pointA: { timeSec: start / 1000, price: 110 }, pointB: { timeSec: start / 1000 + 3600, price: 110 } },
        { label: 'Support', kind: 'boundary', pointA: { timeSec: start / 1000, price: 100 }, pointB: { timeSec: start / 1000 + 3600, price: 100 } },
      ],
    },
  }
  const wait = resolveFlagBounceWait({
    idea: pennant,
    analysis,
    canArm: true,
    rows: [bar(0, 105, 110, 100, 104)],
    nowMs: start + hour,
    intervalMs: hour,
    currentPrice: 104,
    reclaimBars: 4,
    settings: { limitProximityMode: 'price', limitProximityPct: 0.1 },
  })
  assert.equal(wait.action, 'wait')
  assert.match(wait.reason, /spanned both sides/)
})

test('a triangle bounce still opens after a stop wick', async () => {
  const candles = Array.from({ length: 40 }, (_, i) => ({
    timestampMs: start + i * hour,
    open: 100,
    high: 101,
    low: i === 10 ? 96 : 98,
    close: 99,
  }))
  const result = await backtest({
    candles,
    interval: '1h',
    percent: 50,
    leverage: 10,
    initialBalanceUsdc: '1000',
    reclaimBars: 4,
    settings: { invalidationOffsetMode: 'atr', invalidationOffsetPct: 30, entryProximityAtrPeriod: 2 },
    ideaAt: async () => ({ idea: triangle }),
  })
  const opened = result.ledger.find((row) => row.status === 'opened')
  assert.equal(opened.candle, 11)
})

test('a clean pennant bounce does not start the wait', () => {
  const clear = resolveFlagBounceWait({
    idea: pennant,
    canArm: true,
    rows: [bar(0, 100, 101, 98, 99)],
    nowMs: start + hour,
    intervalMs: hour,
    currentPrice: 99,
    reclaimBars: 4,
  })
  assert.equal(clear.action, 'none')
})

test('a pennant bounce backtest waits after a stop wick and opens on a later close', async () => {
  const candles = Array.from({ length: 40 }, (_, i) => ({
    timestampMs: start + i * hour,
    open: i === 11 ? 98 : 100,
    high: 101,
    low: i === 10 ? 96 : 98,
    close: 99,
  }))
  const result = await backtest({
    candles,
    interval: '1h',
    percent: 50,
    leverage: 10,
    initialBalanceUsdc: '1000',
    reclaimBars: 4,
    settings: { invalidationOffsetMode: 'atr', invalidationOffsetPct: 30, entryProximityAtrPeriod: 2 },
    ideaAt: async () => ({ idea: pennant }),
  })
  const opened = result.ledger.find((row) => row.status === 'opened')
  assert.equal(opened.candle, 12)
  assert.equal(opened.entryPrice, 100)
})
