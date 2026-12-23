import assert from 'node:assert/strict'
import test from 'node:test'
import { bounceOffsetStop, bounceWickStop } from '../extension/index.js'

function analysis() {
  return {
    pattern: {
      id: 'descending_triangle',
      name: 'Descending Triangle',
      lines: [
        {
          label: 'Resistance',
          kind: 'resistance',
          pointA: { timeSec: 1000, price: 110 },
          pointB: { timeSec: 2000, price: 110 },
        },
        {
          label: 'Support',
          kind: 'support',
          pointA: { timeSec: 1000, price: 100 },
          pointB: { timeSec: 2000, price: 100 },
        },
      ],
    },
  }
}

function idea(side) {
  return {
    side,
    entry: { price: side === 'short' ? 109 : 101 },
    invalidation: { price: side === 'short' ? 112 : 98 },
    analysisSetup: { setup: { patternId: 'descending_triangle', entryPhase: 'inside_pattern' } },
  }
}

function bars(extra) {
  const out = []
  for (let i = 0; i < 4; i += 1) {
    out.push({ timeSec: 1000 + i * 100, high: 108, low: 102, close: 105 })
  }
  out.push({ timeSec: 1500, high: 108, low: 102, close: 105, ...extra })
  return out
}

test('a short bounce with an earlier wick through resistance stops on that line', () => {
  const rows = bars()
  rows[1].high = 110.4
  assert.equal(bounceWickStop(analysis(), idea('short'), rows), 110)
})

test('a long bounce with an earlier wick through support stops on that line', () => {
  const rows = bars()
  rows[2].low = 99.2
  assert.equal(bounceWickStop(analysis(), idea('long'), rows), 100)
})

test('a wick that only touches the line leaves the stop unchanged', () => {
  const rows = bars()
  rows[1].high = 110
  assert.equal(bounceWickStop(analysis(), idea('short'), rows), null)
})

test('a wick on the latest bar is not a previous bar', () => {
  const rows = bars({ high: 111 })
  assert.equal(bounceWickStop(analysis(), idea('short'), rows), null)
})

test('a wick before the trendline starts does not count', () => {
  const rows = bars()
  rows.unshift({ timeSec: 500, high: 120, low: 90, close: 105 })
  assert.equal(bounceWickStop(analysis(), idea('short'), rows), null)
})

test('a long bounce stop sits the ATR offset below the support line', () => {
  const stop = bounceOffsetStop(
    analysis(),
    idea('long'),
    bars(),
    10,
    { invalidationOffsetMode: 'atr', invalidationOffsetPct: 30 },
  )
  assert.equal(stop, 97)
})

test('a short bounce stop sits the ATR offset above the resistance line', () => {
  const stop = bounceOffsetStop(
    analysis(),
    idea('short'),
    bars(),
    10,
    { invalidationOffsetMode: 'atr', invalidationOffsetPct: 30 },
  )
  assert.equal(stop, 113)
})
