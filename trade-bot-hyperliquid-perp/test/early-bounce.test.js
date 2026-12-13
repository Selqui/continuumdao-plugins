import assert from 'node:assert/strict'
import test from 'node:test'
import { buildBounceWatch, earlyBounceStop, earlyBounceStopHit } from '../extension/index.js'

function earlyWatch() {
  return buildBounceWatch(
    {
      pattern: {
        id: 'ascending_triangle',
        variant: 'early',
        name: 'Ascending Triangle',
        lines: [
          {
            label: 'Support',
            kind: 'boundary',
            pointA: { timeSec: 1000, price: 100 },
            pointB: { timeSec: 3000, price: 100 },
          },
          {
            label: 'Resistance',
            kind: 'boundary',
            pointA: { timeSec: 1000, price: 110 },
            pointB: { timeSec: 3000, price: 110 },
          },
        ],
      },
    },
    {
      side: 'long',
      invalidation: { price: 99.5 },
      analysisSetup: { setup: { patternId: 'ascending_triangle', entryPhase: 'inside_pattern' } },
    },
    { breakStopPct: 0.5, limitProximityPct: 0.1, swingLookback: 3 },
    { timeSec: 2200 },
  )
}

function rows(secondLow) {
  const out = []
  for (let i = 0; i < 20; i += 1) {
    const low = secondLow == null ? 120 - i : (i === 10 ? secondLow : 108 + Math.abs(i - 10))
    out.push({
      timeSec: 1000 + i * 60,
      high: 130,
      low,
      close: 105,
    })
  }
  return out
}

test('an early bounce remembers the single turn and a fixed stop', () => {
  const watch = earlyWatch()
  assert.equal(watch.early, true)
  assert.equal(watch.nearSwing.price, 100)
  assert.equal(watch.fixedStop, 99.5)
  assert.equal(watch.stopPct, 0.5)
})

test('the stop stays put until a second near turn is confirmed', () => {
  assert.equal(earlyBounceStop(earlyWatch(), rows(null), { timeSec: 2140 }, 60, null), null)
})

test('a second near turn moves the stop onto the next candle of that slope', () => {
  const next = earlyBounceStop(earlyWatch(), rows(102), { timeSec: 2140 }, 60, null)
  assert.ok(Math.abs(next.stop - 103.48) < 1e-6)
  assert.equal(next.entryLine.pointA.price, 100)
  assert.equal(next.entryLine.pointB.price, 102)
})

test('a print through the fixed stop finishes the early bounce', () => {
  const watch = earlyWatch()
  const quiet = rows(null)
  assert.equal(earlyBounceStopHit(watch, quiet), false)
  quiet.push({ timeSec: 2260, high: 105, low: 99, close: 100 })
  assert.equal(earlyBounceStopHit(watch, quiet), true)
})
