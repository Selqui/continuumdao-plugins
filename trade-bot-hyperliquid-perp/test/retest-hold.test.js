import assert from 'node:assert/strict'
import test from 'node:test'
import {
  apexTimeSec,
  buildRetestHold,
  projectRetestHold,
} from '../extension/index.js'

function lines() {
  return [
    {
      label: 'Resistance',
      kind: 'boundary',
      pointA: { timeSec: 1000, price: 120 },
      pointB: { timeSec: 1100, price: 110 },
    },
    {
      label: 'Support',
      kind: 'boundary',
      pointA: { timeSec: 1000, price: 100 },
      pointB: { timeSec: 1100, price: 110 },
    },
  ]
}

function idea() {
  return {
    status: 'clear',
    side: 'long',
    entry: { price: 116 },
    invalidation: { price: 114 },
    target: { price: 140 },
    analysisSetup: {
      kind: 'chart_pattern',
      setup: { patternId: 'symmetrical_triangle', entryPhase: 'post_breakout_retest' },
    },
  }
}

test('two converging lines meet at the apex', () => {
  const pair = {
    broken: { pointA: { timeSec: 0, price: 120 }, pointB: { timeSec: 100, price: 110 } },
    other: { pointA: { timeSec: 0, price: 100 }, pointB: { timeSec: 100, price: 110 } },
  }
  assert.equal(apexTimeSec(pair.broken, pair.other), 100)
})

test('a triangle stop is the broken line on the next candle', () => {
  const built = buildRetestHold(
    { pattern: { id: 'symmetrical_triangle', name: 'Symmetrical Triangle', lines: lines() } },
    idea(),
    { breakStopMode: 'price', breakStopPct: 1 },
    { timeSec: 1040, high: 118, low: 115, close: 117 },
    10,
    null,
  )
  assert.equal(built.blocked, undefined)
  assert.equal(built.entry, 115)
  assert.ok(Math.abs(built.stop - 113.85) < 1e-9)
  assert.equal(built.hold.apexTimeSec, 1100)
  assert.equal(built.hold.target, 140)
})

test('the next candle past the apex does not set a new stop', () => {
  const built = buildRetestHold(
    { pattern: { id: 'symmetrical_triangle', name: 'Symmetrical Triangle', lines: lines() } },
    idea(),
    { breakStopPct: 1 },
    { timeSec: 1095, high: 112, low: 110, close: 111 },
    10,
    null,
  )
  assert.equal(built.blocked, true)
  assert.match(built.reason, /past the apex/)
})

test('a restart keeps a retest that stayed valid and drops one that broke while it was down', () => {
  const built = buildRetestHold(
    { pattern: { id: 'symmetrical_triangle', name: 'Symmetrical Triangle', lines: lines() } },
    idea(),
    { breakStopPct: 1 },
    { timeSec: 1040, high: 118, low: 115, close: 117 },
    10,
    null,
  )
  const kept = projectRetestHold(
    built.hold,
    { timeSec: 1060, high: 116, low: 114, close: 115 },
    10,
    null,
    [
      { timeSec: 1040, high: 118, low: 115, close: 117 },
      { timeSec: 1050, high: 117, low: 114.5, close: 116 },
      { timeSec: 1060, high: 116, low: 114, close: 115 },
    ],
  )
  assert.equal(kept.action, 'update')
  assert.equal(kept.entry, 113)
  const broken = projectRetestHold(
    built.hold,
    { timeSec: 1060, high: 116, low: 114, close: 115 },
    10,
    null,
    [
      { timeSec: 1040, high: 118, low: 115, close: 117 },
      { timeSec: 1050, high: 117, low: 100, close: 116 },
      { timeSec: 1060, high: 116, low: 114, close: 115 },
    ],
  )
  assert.equal(broken.action, 'end')
  assert.match(broken.reason, /retest stop/)
})

test('a later run ends the hold when the next candle passes the apex', () => {
  const built = buildRetestHold(
    { pattern: { id: 'falling_wedge', name: 'Falling Wedge', lines: lines() } },
    {
      ...idea(),
      analysisSetup: {
        kind: 'chart_pattern',
        setup: { patternId: 'falling_wedge', entryPhase: 'post_breakout_retest' },
      },
    },
    { breakStopPct: 1 },
    { timeSec: 1040, high: 118, low: 115, close: 117 },
    10,
    null,
  )
  const later = projectRetestHold(
    built.hold,
    { timeSec: 1095, high: 112, low: 111, close: 111.5 },
    10,
    null,
  )
  assert.equal(later.action, 'end')
})

test('a flag ends when price trades through the far side', () => {
  const flagLines = [
    {
      label: 'Upper channel',
      kind: 'boundary',
      pointA: { timeSec: 1000, price: 110 },
      pointB: { timeSec: 1030, price: 112 },
    },
    {
      label: 'Lower channel',
      kind: 'boundary',
      pointA: { timeSec: 1000, price: 100 },
      pointB: { timeSec: 1030, price: 102 },
    },
  ]
  const flagIdea = {
    ...idea(),
    analysisSetup: {
      kind: 'chart_pattern',
      setup: { patternId: 'flag_bullish', entryPhase: 'post_breakout_retest' },
    },
  }
  const built = buildRetestHold(
    { pattern: { id: 'flag_bullish', name: 'Bull Flag', lines: flagLines } },
    flagIdea,
    { breakStopPct: 20 },
    { timeSec: 1040, high: 116, low: 114, close: 115 },
    10,
    null,
  )
  assert.equal(built.hold.kind, 'flag')
  assert.equal(built.hold.flagBars, 4)
  const failed = projectRetestHold(
    built.hold,
    { timeSec: 1040, high: 116, low: 100, close: 114 },
    10,
    null,
  )
  assert.equal(failed.action, 'end')
  assert.match(failed.reason, /far side/)
})

test('a pennant uses the apex rather than the flag clock', () => {
  const built = buildRetestHold(
    { pattern: { id: 'pennant_bullish', name: 'Bullish Pennant', lines: lines() } },
    {
      ...idea(),
      analysisSetup: {
        kind: 'chart_pattern',
        setup: { patternId: 'pennant_bullish', entryPhase: 'post_breakout_retest' },
      },
    },
    { breakStopPct: 1 },
    { timeSec: 1040, high: 118, low: 115, close: 117 },
    10,
    null,
  )
  assert.equal(built.hold.kind, 'apex')
  assert.equal(built.hold.apexTimeSec, 1100)
})
