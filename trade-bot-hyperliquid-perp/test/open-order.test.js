import assert from 'node:assert/strict'
import test from 'node:test'
import { openOrderFromIdea } from '../extension/index.js'

test('an open limit is the idea entry, with the stop and the target', () => {
  const order = openOrderFromIdea('BTC', {
    side: 'short',
    entry: { price: 44232 },
    invalidation: { price: 46000 },
    target: { price: 40000 },
  }, 0.02479, 5)
  assert.equal(order.limitPxHuman, '44232.000000')
  assert.equal(order.stopLossTriggerPxHuman, '46000.000000')
  assert.equal(order.takeProfitTriggerPxHuman, '40000.000000')
  assert.equal(order.isBuy, false)
  assert.equal(order.tif, 'gtc')
  assert.equal(order.szHuman, '0.02479')
  assert.equal(order.payload.tool, 'ctm_hyperliquid_build_limit_order_multisign')
  assert.equal(order.payload.reduceOnly, false)
  assert.equal(order.payload.stopLossTriggerPxHuman, '46000.000000')
  assert.equal(order.payload.takeProfitTriggerPxHuman, '40000.000000')
  assert.equal(order.tpslExecMode, 'market')
  assert.equal(order.payload.tpslExecMode, 'market')
})

test('a long keeps a stop below the entry and a target above it', () => {
  const order = openOrderFromIdea('ETH', {
    side: 'long',
    entry: { price: 3000 },
    invalidation: { price: 2800 },
    target: { price: 3400 },
  }, 1, 4)
  assert.equal(order.limitPxHuman, '3000.000000')
  assert.equal(order.isBuy, true)
  assert.equal(order.stopLossTriggerPxHuman, '2800.000000')
  assert.equal(order.takeProfitTriggerPxHuman, '3400.000000')
})

test('a bounce open keeps the idea target', () => {
  const order = openOrderFromIdea('BTC', {
    side: 'long',
    entry: { price: 47945 },
    invalidation: { price: 47932 },
    target: { price: 54267 },
    analysisSetup: { setup: { entryPhase: 'inside_pattern', entryOffsetMode: 'bounce' } },
  }, 0.02348, 5)
  assert.equal(order.limitPxHuman, '47945.000000')
  assert.equal(order.stopLossTriggerPxHuman, '47932.000000')
  assert.equal(order.takeProfitTriggerPxHuman, '54267.000000')
  assert.equal(order.payload.takeProfitTriggerPxHuman, '54267.000000')
})

test('a candlestick idea can carry a stop and no target', () => {
  const order = openOrderFromIdea('BTC', {
    side: 'short',
    entry: { price: 44232 },
    invalidation: { price: 44900 },
  }, 0.01, 5)
  assert.equal(order.limitPxHuman, '44232.000000')
  assert.equal(order.stopLossTriggerPxHuman, '44900.000000')
  assert.equal(order.tpslExecMode, 'market')
  assert.equal(order.takeProfitTriggerPxHuman, undefined)
  assert.equal(order.payload.takeProfitTriggerPxHuman, undefined)
})

test('a level on the wrong side of the entry is left off', () => {
  const order = openOrderFromIdea('BTC', {
    side: 'short',
    entry: { price: 44232 },
    invalidation: { price: 40000 },
    target: { price: 46000 },
  }, 0.01, 5)
  assert.equal(order.limitPxHuman, '44232.000000')
  assert.equal(order.stopLossTriggerPxHuman, undefined)
  assert.equal(order.takeProfitTriggerPxHuman, undefined)
  assert.equal(order.tpslExecMode, undefined)
})

test('an idea with no entry does not open', () => {
  assert.equal(openOrderFromIdea('BTC', {
    side: 'short',
    invalidation: { price: 46000 },
    target: { price: 40000 },
  }, 0.01, 5), null)
})
