import assert from 'node:assert/strict'
import test from 'node:test'
import { ideaLevelChange, positionEventMessage, positionEvents } from '../extension/index.js'

const short = {
  side: 'short',
  entry: { price: 44000 },
  invalidation: { price: 46000 },
  target: { price: 40000 },
}

test('a different short replaces the stop and the target', () => {
  const change = ideaLevelChange('short', 44512, {
    ...short,
    invalidation: { price: 47000 },
    target: { price: 39000 },
  }, { stop: 46000, target: 40000 })
  assert.deepEqual(change, { stop: 47000, target: 39000 })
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
