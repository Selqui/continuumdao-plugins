import assert from 'node:assert/strict'
import test from 'node:test'
import { bounceFarTurn, buildBounceWatch } from '../extension/index.js'

function flatLines() {
  return [
    {
      label: 'Resistance',
      kind: 'boundary',
      pointA: { timeSec: 1000, price: 110 },
      pointB: { timeSec: 2000, price: 110 },
    },
    {
      label: 'Support',
      kind: 'boundary',
      pointA: { timeSec: 1000, price: 100 },
      pointB: { timeSec: 2000, price: 100 },
    },
  ]
}

function watch() {
  return buildBounceWatch(
    { pattern: { id: 'ascending_triangle', name: 'Ascending Triangle', lines: flatLines() } },
    {
      side: 'long',
      analysisSetup: { setup: { patternId: 'ascending_triangle', entryPhase: 'inside_pattern' } },
    },
    { limitProximityPct: 0.1, swingLookback: 3 },
    { timeSec: 1300 },
  )
}

function bars(swing) {
  const out = []
  for (let i = 0; i < 7; i += 1) {
    const atSwing = i === 3
    out.push({
      timeSec: 1000 + i * 10,
      high: atSwing ? swing.high : 108,
      low: atSwing ? swing.low : 104,
      close: 106,
    })
  }
  return out
}

test('a confirmed swing at the far line closes the bounce', () => {
  const turn = bounceFarTurn(watch(), bars({ high: 110.05, low: 105 }), null, 1000)
  assert.equal(turn.timeSec, 1030)
  assert.equal(turn.price, 110.05)
})

function longBreak(lastClose, lastLow) {
  const out = []
  for (let i = 0; i < 7; i += 1) {
    out.push({
      timeSec: 1000 + i * 10,
      high: i === 3 ? 120 : 114,
      low: i === 3 ? 112 : (i === 6 ? lastLow : 111),
      close: i === 6 ? lastClose : 114,
    })
  }
  return out
}

test('a break that stays outside the far line keeps the bounce open', () => {
  assert.equal(bounceFarTurn(watch(), longBreak(114, 111), null, 1000), null)
  assert.equal(bounceFarTurn(watch(), longBreak(110.05, 110.02), null, 1000), null)
})

test('a close back inside the pattern closes the bounce after a break', () => {
  const turn = bounceFarTurn(watch(), longBreak(109, 108), null, 1000)
  assert.equal(turn.timeSec, 1060)
  assert.equal(turn.price, 109)
})

test('a swing that stops short of the far line does not close', () => {
  assert.equal(bounceFarTurn(watch(), bars({ high: 109, low: 105 }), null, 1000), null)
})

test('a candle that spans both lines is not a turn on the far side', () => {
  const turn = bounceFarTurn(watch(), bars({ high: 110.05, low: 100.05 }), null, 1000)
  assert.equal(turn, null)
})

test('a swing that is not yet confirmed does not close', () => {
  const partial = bars({ high: 110.05, low: 105 }).slice(0, 6)
  assert.equal(bounceFarTurn(watch(), partial, null, 1000), null)
})

test('a swing in the middle of the pattern does not close', () => {
  assert.equal(bounceFarTurn(watch(), bars({ high: 106, low: 104 }), null, 1000), null)
})

test('a swing from before the position opened does not close', () => {
  assert.equal(bounceFarTurn(watch(), bars({ high: 110.05, low: 105 }), null, 1030), null)
})

test('a short bounce closes on a confirmed swing at support', () => {
  const shortWatch = buildBounceWatch(
    { pattern: { id: 'descending_triangle', name: 'Descending Triangle', lines: flatLines() } },
    {
      side: 'short',
      analysisSetup: { setup: { patternId: 'descending_triangle', entryPhase: 'inside_pattern' } },
    },
    { limitProximityPct: 0.1, swingLookback: 3 },
    { timeSec: 1300 },
  )
  const out = []
  for (let i = 0; i < 7; i += 1) {
    out.push({
      timeSec: 1000 + i * 10,
      high: i === 3 ? 106 : 108,
      low: i === 3 ? 100.05 : 102,
      close: 104,
    })
  }
  const turn = bounceFarTurn(shortWatch, out, null, 1000)
  assert.equal(turn.timeSec, 1030)
  assert.equal(turn.price, 100.05)
})

test('a short that stays outside support remains open until a close re-enters', () => {
  const shortWatch = buildBounceWatch(
    { pattern: { id: 'descending_triangle', name: 'Descending Triangle', lines: flatLines() } },
    {
      side: 'short',
      analysisSetup: { setup: { patternId: 'descending_triangle', entryPhase: 'inside_pattern' } },
    },
    { limitProximityPct: 0.1, swingLookback: 3 },
    { timeSec: 1300 },
  )
  const held = []
  for (let i = 0; i < 7; i += 1) {
    held.push({
      timeSec: 1000 + i * 10,
      high: i === 6 ? 99.95 : 98,
      low: i === 3 ? 90 : 96,
      close: i === 6 ? 99.5 : 95,
    })
  }
  assert.equal(bounceFarTurn(shortWatch, held, null, 1000), null)
  const reentered = held.map((bar, i) => i === 6 ? { ...bar, close: 101 } : bar)
  const turn = bounceFarTurn(shortWatch, reentered, null, 1000)
  assert.equal(turn.timeSec, 1060)
  assert.equal(turn.price, 101)
})
