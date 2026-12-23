import assert from 'node:assert/strict'
import test from 'node:test'
import {
  advanceSweep,
  armSweep,
  atrOffsetStop,
  reclaimStop,
  resolveSweepOpen,
  sweepEntryPrice,
} from '../extension/sweep-entry.js'
import { backtest, ideaIsBounce, parseReclaimBars } from '../extension/index.js'

const hour = 3600 * 1000
const start = Date.UTC(2026, 11, 19, 15, 0, 0)

function bar(i, o, h, l, c) {
  return { timestampMs: start + i * hour, open: o, high: h, low: l, close: c }
}

const idea = {
  side: 'long',
  entry: { price: 100 },
  invalidation: { price: 96 },
  target: { price: 110 },
}

test('a long entry is the close, or the current price when that is lower', () => {
  assert.equal(sweepEntryPrice('long', 99, 99.5), 99)
  assert.equal(sweepEntryPrice('long', 99, 98), 98)
  assert.equal(sweepEntryPrice('short', 99, 98.5), 99)
  assert.equal(sweepEntryPrice('short', 99, 99.4), 99.4)
})

test('the new stop is the ATR offset from the new entry', () => {
  assert.equal(atrOffsetStop('long', 98, 10, 30), 95)
  assert.equal(atrOffsetStop('short', 98, 10, 30), 101)
})

test('the reclaim stop is the sweep wick itself', () => {
  assert.deepEqual(reclaimStop('long', 97.2, 95), { stop: 95, from: 'wick' })
  assert.deepEqual(reclaimStop('short', 97.2, 105), { stop: 105, from: 'wick' })
})

test('a reclaim stop on the wrong side of the entry is left off', () => {
  assert.equal(reclaimStop('long', 94.5, 95), null)
  assert.equal(reclaimStop('short', 105.5, 105), null)
})

test('no wick within the reclaim count drops the idea', () => {
  const rows = [bar(0, 99, 101, 98, 99)]
  for (let i = 1; i <= 4; i += 1) rows.push(bar(i, 99, 101, 98, 99))
  const waiting = advanceSweep(armSweep(idea, start), rows.slice(0, 4), start + 4 * hour, hour, 99, 4)
  assert.equal(waiting.action, 'wait')
  const dropped = advanceSweep(armSweep(idea, start), rows, start + 5 * hour, hour, 99, 4)
  assert.equal(dropped.action, 'drop')
  assert.match(dropped.reason, /No wick within 4 bars of the trigger candle/)
  const noted = resolveSweepOpen({
    state: armSweep(idea, start),
    idea: { status: 'clear', ...idea },
    canArm: false,
    rows: rows.slice(0, 3),
    nowMs: start + 3 * hour,
    intervalMs: hour,
    currentPrice: 99,
    atr: 10,
    reclaimBars: 4,
    settings: { invalidationOffsetMode: 'atr', invalidationOffsetPct: 30 },
  })
  assert.equal(noted.action, 'wait')
  assert.match(noted.reason, /trigger candle is candle 0/)
  assert.match(noted.reason, /2 of 4 bars have passed/)
  assert.match(noted.reason, /If those bars pass with no wick, the idea is dropped/)
  const expired = resolveSweepOpen({
    state: armSweep(idea, start),
    idea: { status: 'clear', ...idea },
    canArm: false,
    rows,
    nowMs: start + 5 * hour,
    intervalMs: hour,
    currentPrice: 99,
    atr: 10,
    reclaimBars: 4,
    settings: { invalidationOffsetMode: 'atr', invalidationOffsetPct: 30 },
  })
  assert.equal(expired.action, 'drop')
  assert.match(expired.reason, /No wick within 4 bars of the trigger candle/)
  assert.match(expired.reason, /Original invalidation 96/)
})

test('a wick on the last reclaim bar still counts, and a close back on that bar opens', () => {
  const rows = [bar(0, 99, 101, 98, 99)]
  for (let i = 1; i <= 3; i += 1) rows.push(bar(i, 99, 101, 98, 99))
  rows.push(bar(4, 99, 99, 95, 97))
  const opened = advanceSweep(armSweep(idea, start), rows, start + 5 * hour, hour, 97, 4)
  assert.equal(opened.action, 'open')
})

test('a wick on the last reclaim bar with no close back drops the idea', () => {
  const rows = [bar(0, 99, 101, 98, 99)]
  for (let i = 1; i <= 3; i += 1) rows.push(bar(i, 99, 101, 98, 99))
  rows.push(bar(4, 99, 99, 95, 95.5))
  const dropped = advanceSweep(armSweep(idea, start), rows, start + 5 * hour, hour, 95.5, 4)
  assert.equal(dropped.action, 'drop')
  assert.match(dropped.reason, /No candle close back through the original invalidation within 4 bars of the trigger candle/)
})

test('the signal bar does not open, and a wick starts the watch', () => {
  const armed = armSweep(idea, start)
  const waiting = advanceSweep(armed, [bar(0, 99, 101, 98, 99)], start + hour, hour, 99)
  assert.equal(waiting.action, 'wait')
  assert.match(waiting.reason, /wick/)
  const wicked = advanceSweep(waiting.state, [
    bar(0, 99, 101, 98, 99),
    bar(1, 99, 99, 95, 95.5),
  ], start + 2 * hour, hour, 95.5)
  assert.equal(wicked.action, 'wait')
  assert.match(wicked.reason, /close back/)
})

test('a close back through the invalidation opens', () => {
  const armed = armSweep(idea, start)
  const wicked = advanceSweep(armed, [
    bar(0, 99, 101, 98, 99),
    bar(1, 99, 99, 95, 95.5),
  ], start + 2 * hour, hour, 95.5)
  const opened = advanceSweep(wicked.state, [
    bar(0, 99, 101, 98, 99),
    bar(1, 99, 99, 95, 95.5),
    bar(2, 95.5, 98, 95.4, 97.5),
  ], start + 3 * hour, hour, 97.2)
  assert.equal(opened.action, 'open')
  assert.equal(opened.entry, 97.2)
})

test('no reclaim close within the reclaim count drops the open', () => {
  let state = armSweep(idea, start)
  const rows = [bar(0, 99, 101, 98, 99), bar(1, 99, 99, 95, 95)]
  for (let i = 2; i <= 5; i += 1) rows.push(bar(i, 95, 95.5, 94, 95))
  const waiting = advanceSweep(state, rows.slice(0, 5), start + 5 * hour, hour, 95)
  assert.equal(waiting.action, 'wait')
  const dropped = advanceSweep(state, rows, start + 6 * hour, hour, 95)
  assert.equal(dropped.action, 'drop')
  assert.match(dropped.reason, /within 5 bars of the trigger candle/)
})

test('reclaim sets how many bars the open may wait', () => {
  assert.deepEqual(parseReclaimBars(undefined), { bars: 0 })
  assert.deepEqual(parseReclaimBars(''), { bars: 0 })
  assert.deepEqual(parseReclaimBars(2), { bars: 2 })
  assert.equal(parseReclaimBars('0').error, 'reclaim must be a whole number of bars, at least 1.')
  assert.equal(parseReclaimBars('1.5').error, 'reclaim must be a whole number of bars, at least 1.')
  const rows = [bar(0, 99, 101, 98, 99), bar(1, 99, 99, 95, 95)]
  for (let i = 2; i <= 3; i += 1) rows.push(bar(i, 95, 95.5, 94, 95))
  const dropped = advanceSweep(armSweep(idea, start), rows, start + 4 * hour, hour, 95, 2)
  assert.equal(dropped.action, 'drop')
  assert.match(dropped.reason, /within 2 bars of the trigger candle/)
  const waiting = resolveSweepOpen({
    state: armSweep(idea, start),
    idea: { status: 'clear', ...idea },
    canArm: false,
    rows: [bar(0, 99, 101, 98, 99), bar(1, 99, 99, 95, 95.5)],
    nowMs: start + 2 * hour,
    intervalMs: hour,
    currentPrice: 95.5,
    atr: 10,
    reclaimBars: 2,
    settings: { invalidationOffsetMode: 'atr', invalidationOffsetPct: 30 },
  })
  assert.equal(waiting.action, 'wait')
  assert.match(waiting.reason, /trigger candle is candle 0/)
  assert.match(waiting.reason, /1 of 2 bars have passed/)
})

test('the signal run records the open and does not place it', () => {
  const recorded = resolveSweepOpen({
    state: null,
    idea: { status: 'clear', ...idea },
    canArm: true,
    rows: [bar(0, 99, 101, 98, 99)],
    nowMs: start + hour,
    intervalMs: hour,
    currentPrice: 99,
    atr: 10,
    reclaimBars: 5,
    settings: { invalidationOffsetMode: 'atr', invalidationOffsetPct: 30 },
  })
  assert.equal(recorded.action, 'wait')
  assert.match(recorded.reason, /recorded and not placed/)
  assert.match(recorded.reason, /trigger candle is candle 0/)
  assert.match(recorded.reason, /waits up to 5 bars for a wick/)
  assert.match(recorded.reason, /If those bars pass with no wick, the idea is dropped/)
  assert.match(recorded.reason, /Original entry 100/)
  assert.match(recorded.reason, /Original invalidation 96/)
  assert.match(recorded.reason, /Current price 99/)
  const opened = resolveSweepOpen({
    state: recorded.state,
    idea: { status: 'clear', ...idea },
    canArm: false,
    rows: [
      bar(0, 99, 101, 98, 99),
      bar(1, 99, 99, 95, 95.5),
      bar(2, 95.5, 98, 95.4, 97.5),
    ],
    nowMs: start + 3 * hour,
    intervalMs: hour,
    currentPrice: 97.2,
    atr: 10,
    reclaimBars: 5,
    settings: { invalidationOffsetMode: 'atr', invalidationOffsetPct: 30 },
  })
  assert.equal(opened.action, 'open')
  assert.equal(opened.entry, 97.2)
  assert.equal(opened.stop, 95)
  assert.equal(opened.idea.invalidation.label, 'sweep wick')
  assert.match(opened.reason, /limit is 97.2/)
  assert.match(opened.reason, /sweep wick 95/)
})

test('a wait note names the original levels and the bars passed since the trigger', () => {
  const recorded = resolveSweepOpen({
    state: null,
    idea: { status: 'clear', ...idea },
    canArm: true,
    rows: [bar(0, 99, 101, 98, 99)],
    nowMs: start + hour,
    intervalMs: hour,
    currentPrice: 99,
    atr: 10,
    reclaimBars: 5,
    settings: { invalidationOffsetMode: 'atr', invalidationOffsetPct: 30 },
  })
  const wicked = resolveSweepOpen({
    state: recorded.state,
    idea: { status: 'clear', ...idea },
    canArm: false,
    rows: [
      bar(0, 99, 101, 98, 99),
      bar(1, 99, 99, 95, 95.5),
    ],
    nowMs: start + 2 * hour,
    intervalMs: hour,
    currentPrice: 95.5,
    atr: 10,
    reclaimBars: 5,
    settings: { invalidationOffsetMode: 'atr', invalidationOffsetPct: 30 },
  })
  assert.equal(wicked.action, 'wait')
  assert.match(wicked.reason, /wicked/)
  assert.match(wicked.reason, /trigger candle is candle 0/)
  assert.match(wicked.reason, /1 of 5 bars have passed/)
  assert.match(wicked.reason, /Original invalidation 96/)
  assert.match(wicked.reason, /Current price 95.5/)
})

test('the wait note counts from the trigger candle after a wick', () => {
  const noted = resolveSweepOpen({
    state: armSweep(idea, start),
    idea: { status: 'clear', ...idea },
    canArm: false,
    rows: [
      bar(0, 99, 101, 98, 99),
      bar(1, 99, 101, 98, 99),
      bar(2, 99, 99, 95, 95.5),
      bar(3, 95.5, 96.5, 94.8, 95.2),
    ],
    nowMs: start + 4 * hour,
    intervalMs: hour,
    currentPrice: 95.2,
    atr: 10,
    reclaimBars: 4,
    settings: { invalidationOffsetMode: 'atr', invalidationOffsetPct: 30 },
  })
  assert.equal(noted.action, 'wait')
  assert.match(noted.reason, /The original invalidation was wicked/)
  assert.match(noted.reason, /trigger candle is candle 0/)
  assert.match(noted.reason, /3 of 4 bars have passed/)
  assert.doesNotMatch(noted.reason, /closed beyond/)
})

test('a backtest waits for the wick and the reclaim before it opens', async () => {
  const candles = Array.from({ length: 40 }, (_, i) => ({
    timestampMs: start + i * hour,
    open: 100,
    high: 101,
    low: i === 11 ? 95 : 98,
    close: i === 11 ? 95.5 : 99,
  }))
  const result = await backtest({
    candles,
    interval: '1h',
    percent: 50,
    leverage: 10,
    initialBalanceUsdc: '1000',
    reclaimBars: 5,
    settings: { invalidationOffsetMode: 'atr', invalidationOffsetPct: 30, entryProximityAtrPeriod: 2 },
    ideaAt: async () => ({
      idea: {
        status: 'clear',
        side: 'long',
        entry: { price: 100 },
        invalidation: { price: 96 },
        target: { price: 110 },
      },
    }),
  })
  const opened = result.ledger.find((row) => row.status === 'opened')
  assert.equal(opened.candle, 13)
  assert.equal(opened.entryPrice, 99)
})

test('a bounce is an inside-pattern entry', () => {
  assert.equal(ideaIsBounce({
    analysisSetup: { setup: { entryPhase: 'inside_pattern', entryOffsetMode: 'bounce' } },
  }), true)
  assert.equal(ideaIsBounce({
    analysisSetup: { setup: { entryPhase: 'post_breakout_retest', entryOffsetMode: 'retest' } },
  }), false)
  assert.equal(ideaIsBounce({
    analysisSetup: { setup: { entryPhase: 'post_breakout_immediate', entryOffsetMode: 'bounce' } },
  }), false)
})

test('a backtest opens a bounce on the signal bar even when reclaim is passed', async () => {
  const candles = Array.from({ length: 40 }, (_, i) => ({
    timestampMs: start + i * hour,
    open: 100,
    high: 101,
    low: 98,
    close: 99,
  }))
  const result = await backtest({
    candles,
    interval: '1h',
    percent: 50,
    leverage: 10,
    initialBalanceUsdc: '1000',
    reclaimBars: 5,
    settings: { invalidationOffsetMode: 'atr', invalidationOffsetPct: 30, entryProximityAtrPeriod: 2 },
    ideaAt: async () => ({
      idea: {
        status: 'clear',
        side: 'long',
        entry: { price: 100 },
        invalidation: { price: 96 },
        target: { price: 110 },
        analysisSetup: { setup: { entryPhase: 'inside_pattern', entryOffsetMode: 'bounce' } },
      },
    }),
  })
  const opened = result.ledger.find((row) => row.status === 'opened')
  assert.equal(opened.candle, 11)
  assert.equal(opened.entryPrice, 100)
})

test('a bounce backtest keeps the idea target and can close there', async () => {
  const candles = Array.from({ length: 40 }, (_, i) => ({
    timestampMs: start + i * hour,
    open: 100,
    high: i === 20 ? 111 : 101,
    low: 98,
    close: i === 20 ? 110 : 99,
  }))
  const result = await backtest({
    candles,
    interval: '1h',
    percent: 50,
    leverage: 10,
    initialBalanceUsdc: '1000',
    reclaimBars: 5,
    settings: { invalidationOffsetMode: 'atr', invalidationOffsetPct: 30, entryProximityAtrPeriod: 2 },
    ideaAt: async () => ({
      idea: {
        status: 'clear',
        side: 'long',
        entry: { price: 100 },
        invalidation: { price: 96 },
        target: { price: 110 },
        analysisSetup: { setup: { entryPhase: 'inside_pattern', entryOffsetMode: 'bounce' } },
      },
    }),
  })
  const opened = result.ledger.find((row) => row.status === 'opened')
  const closed = result.ledger.find((row) => row.reason === 'target')
  assert.equal(opened.candle, 11)
  assert.equal(closed.exitPrice, 110)
  assert.equal(closed.candle, 21)
})

test('a bounce that breaks into a retest then waits for the reclaim', async () => {
  const candles = Array.from({ length: 40 }, (_, i) => ({
    timestampMs: start + i * hour,
    open: 100,
    high: 101,
    low: i === 13 ? 95 : 98,
    close: i === 13 ? 95.5 : 99,
  }))
  const result = await backtest({
    candles,
    interval: '1h',
    percent: 50,
    leverage: 10,
    initialBalanceUsdc: '1000',
    reclaimBars: 5,
    settings: {
      invalidationOffsetMode: 'atr',
      invalidationOffsetPct: 30,
      entryProximityAtrPeriod: 2,
      entryMode: 'retest',
      insideEntry: 'bounce',
    },
    ideaAt: async (i) => ({
      idea: i < 12
        ? {
          status: 'clear',
          side: 'long',
          entry: { price: 97 },
          invalidation: { price: 96 },
          analysisSetup: { setup: { entryPhase: 'inside_pattern', entryOffsetMode: 'bounce' } },
        }
        : {
          status: 'clear',
          side: 'long',
          entry: { price: 100 },
          invalidation: { price: 96 },
          target: { price: 110 },
          analysisSetup: { setup: { entryPhase: 'post_breakout_retest', entryOffsetMode: 'retest' } },
        },
    }),
  })
  const opened = result.ledger.find((row) => row.status === 'opened')
  assert.equal(opened.candle, 15)
  assert.equal(opened.entryPrice, 99)
})

test('a break with entryMode immediate still waits for the reclaim', async () => {
  const candles = Array.from({ length: 40 }, (_, i) => ({
    timestampMs: start + i * hour,
    open: 100,
    high: 101,
    low: i === 11 ? 95 : 98,
    close: i === 11 ? 95.5 : 99,
  }))
  const result = await backtest({
    candles,
    interval: '1h',
    percent: 50,
    leverage: 10,
    initialBalanceUsdc: '1000',
    reclaimBars: 5,
    settings: {
      invalidationOffsetMode: 'atr',
      invalidationOffsetPct: 30,
      entryProximityAtrPeriod: 2,
      entryMode: 'immediate',
    },
    ideaAt: async () => ({
      idea: {
        status: 'clear',
        side: 'long',
        entry: { price: 99 },
        invalidation: { price: 96 },
        target: { price: 110 },
        analysisSetup: { setup: { entryPhase: 'post_breakout_immediate', entryOffsetMode: 'bounce' } },
      },
    }),
  })
  const opened = result.ledger.find((row) => row.status === 'opened')
  assert.equal(opened.candle, 13)
  assert.equal(opened.entryPrice, 99)
})

test('a stored wait keeps its levels when the idea is no longer clear', () => {
  const recorded = resolveSweepOpen({
    state: null,
    idea: { status: 'clear', ...idea },
    canArm: true,
    rows: [bar(0, 99, 101, 98, 99)],
    nowMs: start + hour,
    intervalMs: hour,
    currentPrice: 99,
    atr: 10,
    reclaimBars: 5,
    settings: { invalidationOffsetMode: 'atr', invalidationOffsetPct: 30 },
  })
  const wicked = resolveSweepOpen({
    state: recorded.state,
    idea: { status: 'unclear', side: 'long', unclearReason: 'The pattern broke.' },
    canArm: false,
    rows: [
      bar(0, 99, 101, 98, 99),
      bar(1, 99, 99, 95, 95.5),
    ],
    nowMs: start + 2 * hour,
    intervalMs: hour,
    currentPrice: 95.5,
    atr: 10,
    reclaimBars: 5,
    settings: { invalidationOffsetMode: 'atr', invalidationOffsetPct: 30 },
  })
  assert.equal(wicked.action, 'wait')
  assert.equal(wicked.state.side, 'long')
  assert.equal(wicked.state.originalEntry, 100)
  assert.equal(wicked.state.originalInvalidation, 96)
  assert.equal(wicked.state.target, 110)
  assert.match(wicked.reason, /Original invalidation 96/)
  const opened = resolveSweepOpen({
    state: wicked.state,
    idea: {
      status: 'clear',
      side: 'short',
      entry: { price: 90 },
      invalidation: { price: 94 },
      target: { price: 80 },
    },
    canArm: true,
    rows: [
      bar(0, 99, 101, 98, 99),
      bar(1, 99, 99, 95, 95.5),
      bar(2, 95.5, 98, 95.4, 97.5),
    ],
    nowMs: start + 3 * hour,
    intervalMs: hour,
    currentPrice: 97.2,
    atr: 10,
    reclaimBars: 5,
    settings: { invalidationOffsetMode: 'atr', invalidationOffsetPct: 30 },
  })
  assert.equal(opened.action, 'open')
  assert.equal(opened.idea.side, 'long')
  assert.equal(opened.entry, 97.2)
  assert.equal(opened.stop, 95)
  assert.equal(opened.idea.target.price, 110)
})

test('a backtest still opens the reclaim after the idea is no longer clear', async () => {
  const candles = Array.from({ length: 40 }, (_, i) => ({
    timestampMs: start + i * hour,
    open: 100,
    high: 101,
    low: i === 11 ? 95 : 98,
    close: i === 11 ? 95.5 : 99,
  }))
  const result = await backtest({
    candles,
    interval: '1h',
    percent: 50,
    leverage: 10,
    initialBalanceUsdc: '1000',
    reclaimBars: 5,
    settings: { invalidationOffsetMode: 'atr', invalidationOffsetPct: 30, entryProximityAtrPeriod: 2 },
    ideaAt: async (i) => ({
      idea: i < 11
        ? {
          status: 'clear',
          side: 'long',
          entry: { price: 100 },
          invalidation: { price: 96 },
          target: { price: 110 },
        }
        : {
          status: 'unclear',
          side: 'short',
          unclearReason: 'The pattern broke.',
          entry: { price: 90 },
          invalidation: { price: 94 },
        },
    }),
  })
  const opened = result.ledger.find((row) => row.status === 'opened')
  assert.equal(opened.candle, 13)
  assert.equal(opened.entryPrice, 99)
  assert.equal(opened.side, 'long')
})

test('a bounce during a stored wait opens and clears that wait', async () => {
  const candles = Array.from({ length: 40 }, (_, i) => ({
    timestampMs: start + i * hour,
    open: 100,
    high: 101,
    low: 98,
    close: 99,
  }))
  const result = await backtest({
    candles,
    interval: '1h',
    percent: 50,
    leverage: 10,
    initialBalanceUsdc: '1000',
    reclaimBars: 5,
    settings: { invalidationOffsetMode: 'atr', invalidationOffsetPct: 30, entryProximityAtrPeriod: 2 },
    ideaAt: async (i) => ({
      idea: i < 12
        ? {
          status: 'clear',
          side: 'long',
          entry: { price: 100 },
          invalidation: { price: 96 },
          target: { price: 110 },
        }
        : {
          status: 'clear',
          side: 'long',
          entry: { price: 99 },
          invalidation: { price: 96 },
          analysisSetup: { setup: { entryPhase: 'inside_pattern', entryOffsetMode: 'bounce' } },
        },
    }),
  })
  const opened = result.ledger.find((row) => row.status === 'opened')
  assert.equal(opened.candle, 13)
  assert.equal(opened.entryPrice, 99)
})

test('an entry above the original entry still opens', () => {
  const armed = armSweep(idea, start)
  const wicked = advanceSweep(armed, [
    bar(0, 99, 101, 98, 99),
    bar(1, 99, 99, 95, 95.5),
  ], start + 2 * hour, hour, 95.5)
  const opened = advanceSweep(wicked.state, [
    bar(0, 99, 101, 98, 99),
    bar(1, 99, 99, 95, 95.5),
    bar(2, 95.5, 102, 96.5, 101),
  ], start + 3 * hour, hour, 101)
  assert.equal(opened.action, 'open')
  assert.equal(opened.entry, 101)
  const placed = resolveSweepOpen({
    state: wicked.state,
    idea: { status: 'clear', ...idea },
    canArm: false,
    rows: [
      bar(0, 99, 101, 98, 99),
      bar(1, 99, 99, 95, 95.5),
      bar(2, 95.5, 102, 96.5, 101),
    ],
    nowMs: start + 3 * hour,
    intervalMs: hour,
    currentPrice: 101,
    atr: 10,
    reclaimBars: 5,
    settings: { invalidationOffsetMode: 'atr', invalidationOffsetPct: 30 },
  })
  assert.equal(placed.action, 'open')
  assert.equal(placed.entry, 101)
  assert.equal(placed.stop, 95)
  assert.ok(placed.stop < placed.entry)
  assert.match(placed.reason, /limit is 101/)
  assert.match(placed.reason, /sweep wick 95/)
})

test('a later deeper sweep wick moves the reclaim stop', () => {
  const opened = resolveSweepOpen({
    state: armSweep(idea, start),
    idea: { status: 'clear', ...idea },
    canArm: false,
    rows: [
      bar(0, 99, 101, 98, 99),
      bar(1, 99, 99, 95, 95.5),
      bar(2, 95.5, 96, 93, 95.2),
      bar(3, 95.2, 98, 95.1, 97.5),
    ],
    nowMs: start + 4 * hour,
    intervalMs: hour,
    currentPrice: 97.2,
    atr: 10,
    reclaimBars: 5,
    settings: { invalidationOffsetMode: 'atr', invalidationOffsetPct: 30 },
  })
  assert.equal(opened.action, 'open')
  assert.equal(opened.state.wickExtreme, 93)
  assert.equal(opened.stop, 93)
})
