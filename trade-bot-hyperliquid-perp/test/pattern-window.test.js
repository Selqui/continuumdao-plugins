import assert from 'node:assert/strict'
import test from 'node:test'
import {
  analysisCandleSlice,
  governingContextFromIdea,
  ideaIsLargeContext,
  largePatternPositionExit,
  largePatternTouchesWindowEdge,
  nextPatternWindowCount,
  patternTouchesWindowEdge,
} from '../extension/index.js'

test('the window grows by ten percent of the original and stops at double', () => {
  assert.equal(nextPatternWindowCount(400, 400), 440)
  assert.equal(nextPatternWindowCount(400, 440), 480)
  assert.equal(nextPatternWindowCount(400, 760), 800)
  assert.equal(nextPatternWindowCount(400, 800), 800)
  const span = 400
  assert.equal(span > 440 / 2, true)
  assert.equal(span > 800 / 2, false)
})

test('a pattern in the first fifteen bars touches the left edge', () => {
  assert.equal(patternTouchesWindowEdge({
    patterns: [{ barSpan: { fromIndex: 12, toIndex: 390 } }],
  }), true)
  assert.equal(patternTouchesWindowEdge({
    patterns: [{ barSpan: { fromIndex: 40, toIndex: 390 } }],
  }), false)
  assert.equal(patternTouchesWindowEdge({ patterns: [] }), false)
})

test('only a large pattern on the left edge extends the window', () => {
  const large = { barSpan: { fromIndex: 12, toIndex: 390 } }
  const small = { barSpan: { fromIndex: 2, toIndex: 40 } }
  assert.equal(largePatternTouchesWindowEdge({ patterns: [large] }, 400), true)
  assert.equal(largePatternTouchesWindowEdge({ patterns: [small] }, 400), false)
  assert.equal(largePatternTouchesWindowEdge({ patterns: [{ barSpan: { fromIndex: 40, toIndex: 399 } }] }, 400), false)
})

test('a large pattern alone does not open, and the position exits on the picture', () => {
  const idea = {
    analysisSetup: {
      setup: {
        contextOnly: true,
        patternName: 'Head and Shoulders',
        side: 'short',
        targetPrice: 70,
      },
    },
  }
  assert.equal(ideaIsLargeContext(idea), true)
  const order = {
    analysisSetup: {
      setup: {
        contextOnly: false,
        pairedPatternNumber: 2,
        pairedPatternName: 'Head and Shoulders',
        side: 'short',
        targetPrice: 60,
        rewardDistance: 40,
        pairedFromTimeSec: 10,
        pairedToTimeSec: 80,
      },
    },
  }
  assert.equal(ideaIsLargeContext(order), false)
  const stored = governingContextFromIdea(order, {
    patterns: [{ name: 'Head and Shoulders', side: 'short' }],
  })
  assert.equal(governingContextFromIdea(order, { patterns: [] }), null)
  const picture = {
    patterns: [{
      name: 'Head and Shoulders',
      side: 'short',
      rewardDistance: 40,
      fromTimeSec: 10,
      toTimeSec: 80,
    }],
  }
  assert.equal(largePatternPositionExit('short', 90, stored, picture), null)
  const tightened = largePatternPositionExit('short', 90, stored, { patterns: [] })
  assert.equal(tightened.action, 'tighten-stop')
  assert.equal(tightened.reason, 'The large pattern is no longer there. The stop moves just beyond the price.')
  assert.equal(
    largePatternPositionExit('short', 90, stored, {
      patterns: [
        picture.patterns[0],
        { name: 'Double Bottom', side: 'long', rewardDistance: 80, targetPrice: 140, fromTimeSec: 20, toTimeSec: 90 },
      ],
    }).action,
    'tighten-stop',
  )
  assert.equal(
    largePatternPositionExit('short', 90, stored, {
      patterns: [
        picture.patterns[0],
        { name: 'Double Bottom', side: 'long', rewardDistance: 80, targetPrice: 140, fromTimeSec: 20, toTimeSec: 90 },
      ],
    }).reason,
    'A larger target distance replaced the large pattern.',
  )
  const moved = largePatternPositionExit('short', 90, stored, {
    patterns: [
      picture.patterns[0],
      { name: 'Double Top', side: 'short', rewardDistance: 80, targetPrice: 20, fromTimeSec: 20, toTimeSec: 90 },
    ],
  })
  assert.equal(moved.action, 'update-target')
  assert.equal(moved.context.patternName, 'Double Top')
  assert.equal(moved.context.target, 20)
  assert.equal(moved.reason, 'The open perpetual stays in this direction. The target moves out with a larger pattern.')
  assert.equal(largePatternPositionExit('short', 90, stored, {
    patterns: [
      picture.patterns[0],
      { name: 'Double Top', side: 'short', rewardDistance: 80, targetPrice: 70, fromTimeSec: 20, toTimeSec: 90 },
    ],
  }), null)
  const followed = largePatternPositionExit('short', 90, stored, {
    patterns: [
      { name: 'Double Top', side: 'short', rewardDistance: 10, targetPrice: 70, fromTimeSec: 20, toTimeSec: 40 },
    ],
  })
  assert.equal(followed.action, 'update-target')
  assert.equal(followed.context.target, 70)
  assert.equal(followed.context.patternName, 'Double Top')
  assert.equal(followed.reason, 'The open perpetual stays in this direction. The target follows the large pattern that remains.')
  const extended = largePatternPositionExit('short', 90, stored, {
    patterns: [{
      name: 'Head and Shoulders',
      side: 'short',
      rewardDistance: 50,
      targetPrice: 40,
      fromTimeSec: 10,
      toTimeSec: 80,
    }],
  })
  assert.equal(extended.action, 'update-target')
  assert.equal(extended.context.target, 40)
  assert.equal(largePatternPositionExit('short', 60, stored, picture).reason, 'The target is reached.')
})

test('a widened slice prepends older candles one step at a time and stops at twice the window', () => {
  const candles = Array.from({ length: 10 }, (_, i) => i + 10)
  const earlier = Array.from({ length: 10 }, (_, i) => i)
  assert.deepEqual(analysisCandleSlice(candles, earlier, 9, 10, 0), candles)
  const longEarlier = Array.from({ length: 30 }, (_, i) => i)
  const stepped = analysisCandleSlice(candles, longEarlier, 9, 10, 12)
  assert.equal(stepped.length, 12)
  assert.equal(stepped.at(-1), 19)
  assert.equal(stepped[0], 28)
  const capped = analysisCandleSlice(candles, longEarlier, 9, 10, 100)
  assert.equal(capped.length, 20)
  assert.equal(capped[0], 20)
})
