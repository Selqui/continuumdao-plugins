import assert from 'node:assert/strict'
import test from 'node:test'
import { closeLimitPrice, packCoreWriterBatch, planThesisClose, shouldRetryUnfilledClose, pictureStopBeyondPrice, stopTightens } from '../extension/index.js'

const orders = [
  {
    coin: 'BTC',
    side: 'B',
    oid: 629826130525,
    limitPx: '47857',
    sz: '0.02459',
    reduceOnly: true,
    isTrigger: false,
    orderType: 'Stop Limit',
    triggerPx: '47857',
    triggerCondition: 'Triggered',
  },
  {
    coin: 'BTC',
    side: 'B',
    oid: 629826130524,
    limitPx: '44478',
    sz: '0.02459',
    reduceOnly: true,
    isTrigger: true,
    orderType: 'Take Profit Limit',
    triggerPx: '44478',
  },
  {
    coin: 'ETH',
    side: 'B',
    oid: 11,
    reduceOnly: true,
    orderType: 'Stop Limit',
    triggerPx: '3000',
  },
]

test('a short close is one percent above the mark and a long close is one percent below', () => {
  assert.equal(closeLimitPrice('short', 48182), 48182 * 1.01)
  assert.equal(closeLimitPrice('long', 48182), 48182 * 0.99)
  assert.equal(closeLimitPrice('short', 0), null)
})

test('an opposite idea is one batch: the resting stop and target, then the close', () => {
  const planned = planThesisClose({
    coin: 'BTC',
    positionSide: 'short',
    positionSize: 0.02459,
    mark: 48182,
    orders,
    szDecimals: 5,
  })
  assert.equal(planned.actions.length, 1)
  assert.equal(planned.actions[0].tool, 'ctm_hyperliquid_build_core_writer_batch_multisign')
  assert.deepEqual(planned.actions[0].steps.map((step) => step.action), ['cancel', 'cancel', 'close'])
  assert.deepEqual(planned.actions[0].steps.slice(0, 2).map((step) => step.oid), [629826130525, 629826130524])
  assert.equal(planned.close.tool, 'ctm_hyperliquid_build_close_multisign')
  assert.equal(planned.close.isLong, false)
  assert.equal(planned.close.tif, 'ioc')
  assert.equal(planned.close.reduceOnly, true)
  assert.equal(planned.close.szHuman, '0.02459')
  assert.equal(planned.close.limitPxHuman, '48663.820000')
  assert.ok(Number(planned.close.limitPxHuman) > 48182)
  const again = packCoreWriterBatch(planned.actions)
  assert.equal(again.length, 1)
  assert.equal(again[0].tool, 'ctm_hyperliquid_build_core_writer_batch_multisign')
})

test('a stop beyond the current price is a quarter of an ATR, and only a tighter stop replaces the resting one', () => {
  assert.equal(pictureStopBeyondPrice('short', 44589, 200), 44589 + 50)
  assert.equal(pictureStopBeyondPrice('long', 44589, 200), 44589 - 50)
  assert.equal(pictureStopBeyondPrice('short', 44589, 0), null)
  assert.equal(stopTightens('short', 44639, 45622), true)
  assert.equal(stopTightens('short', 45000, 44639), false)
  assert.equal(stopTightens('long', 44000, 43000), true)
  assert.equal(stopTightens('short', 44639, null), true)
})

test('a missed close is sent again until the idea is the same direction as the position', () => {
  const pending = { side: 'short', atMs: 1 }
  assert.equal(shouldRetryUnfilledClose(pending, 'short', null), true)
  assert.equal(shouldRetryUnfilledClose(pending, 'short', 'long'), true)
  assert.equal(shouldRetryUnfilledClose(pending, 'short', 'short'), false)
  assert.equal(shouldRetryUnfilledClose(pending, null, null), false)
  assert.equal(shouldRetryUnfilledClose(null, 'short', null), false)
})
