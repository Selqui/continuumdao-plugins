import assert from 'node:assert/strict'
import test from 'node:test'
import { annotatePositionMessage, ideaLevelChange, positionEventMessage, positionEvents } from '../extension/index.js'

const short = {
  side: 'short',
  entry: { price: 44000 },
  invalidation: { price: 46000 },
  target: { price: 40000 },
}

test('a looser stop and a further target from a shorter pattern stay put', () => {
  const change = ideaLevelChange('short', 44512, {
    ...short,
    invalidation: { price: 47000 },
    target: { price: 39000 },
    analysisSetup: { kind: 'chart_pattern', setup: { barCount: 20 } },
  }, { stop: 46000, target: 40000 }, 100)
  assert.equal(change, null)
})

test('a tighter stop is kept and a further target needs a longer pattern', () => {
  const change = ideaLevelChange('short', 44512, {
    ...short,
    invalidation: { price: 45000 },
    target: { price: 39000 },
    analysisSetup: { kind: 'chart_pattern', setup: { barCount: 200 } },
  }, { stop: 46000, target: 40000 }, 100)
  assert.deepEqual(change, { stop: 45000, target: 39000 })
})

test('a closer target stays put', () => {
  const change = ideaLevelChange('short', 44512, {
    ...short,
    target: { price: 41000 },
    analysisSetup: { kind: 'chart_pattern', setup: { barCount: 200 } },
  }, { stop: 46000, target: 40000 }, 100)
  assert.equal(change, null)
})

test('the same short leaves both levels unchanged', () => {
  assert.equal(ideaLevelChange('short', 44512, short, { stop: 46000, target: 40000 }), null)
})

test('a candlestick short can replace only the invalidation', () => {
  const change = ideaLevelChange('short', 44512, {
    side: 'short',
    entry: { price: 44000 },
    invalidation: { price: 45500 },
  }, { stop: 46000, target: 40000 })
  assert.deepEqual(change, { stop: 45500, target: null })
})

test('a level on the wrong side of the idea entry is left off', () => {
  const change = ideaLevelChange('short', 44512, {
    side: 'short',
    entry: { price: 44000 },
    invalidation: { price: 43000 },
    target: { price: 47000 },
  }, { stop: 46000, target: 40000 })
  assert.equal(change, null)
})

test('the level note names the entry and the new invalidation and target', () => {
  const events = positionEvents({
    market: 'BTC',
    positionSide: 'short',
    decision: 'update-levels',
    entry: 44512,
    payload: {
      actions: [{
        action: 'update-levels',
        side: 'short',
        stopLossTriggerPxHuman: '47000',
        takeProfitTriggerPxHuman: '39000',
      }],
    },
  })
  assert.equal(
    positionEventMessage(events),
    'trade-bot-hyperliquid-perp\nBTC short levels. Entry 44512. New invalidation 47000. New target 39000.',
  )
})

test('a level note names the current pattern and the other candidates', () => {
  const events = positionEvents({
    market: 'BTC',
    positionSide: 'short',
    decision: 'update-levels',
    entry: 45708,
    payload: {
      actions: [{
        action: 'update-levels',
        side: 'short',
        takeProfitTriggerPxHuman: '38371.809013',
      }],
    },
  })
  const text = annotatePositionMessage(positionEventMessage(events), {
    chartPatternTradeSetup: {
      patternNumber: 1,
      patternName: 'Descending Triangle',
      side: 'short',
      confidence: 0.61,
      targetPrice: 38371.809013,
      pairedPatternNumber: 2,
      pairedPatternName: 'Head & Shoulders',
    },
    patternMenu: [
      { patternNumber: 1, name: 'Descending Triangle', confidence: 0.61, classification: 'bearish', measuredMove: { targetPrice: 42000 } },
      { patternNumber: 2, name: 'Head & Shoulders', confidence: 0.819, classification: 'bearish', measuredMove: { targetPrice: 38371.809013 } },
      { patternNumber: 3, name: 'Falling Wedge', confidence: 0.614, classification: 'bullish', measuredMove: { targetPrice: 53050.5825 } },
    ],
  })
  assert.equal(text, [
    'trade-bot-hyperliquid-perp',
    'BTC short levels. Entry 45708. New target 38371.809013.',
    'Current pattern: Head & Shoulders short. Target price 38371.809013. Confidence 0.819. Smaller pattern Descending Triangle.',
    'Other candidate:',
    'Falling Wedge long. Target price 53050.5825. Confidence 0.614.',
  ].join('\n'))
})
