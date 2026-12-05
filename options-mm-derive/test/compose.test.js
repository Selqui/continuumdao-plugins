import assert from 'node:assert/strict'
import test from 'node:test'
import { composeSignatures } from '../extension/compose.js'

function built(order) {
  return {
    bodyForSign: {
      extraJSON: JSON.stringify({
        signRequestKind: 'eip712',
        eip712: [{
          domain: { name: 'Derive' },
          types: { Action: [] },
          primaryType: 'Action',
          message: { instrument: order.instrumentName, price: order.limitPrice },
          delivery: {
            kind: 'derive_exchange',
            method: order.orderIdToCancel ? 'private/replace' : 'private/order',
          },
        }],
      }),
    },
  }
}

test('compose keeps each order as its own leg for one request', async () => {
  const calls = []
  const derive = {
    async buildDerivePlaceOrderMultisign(order) {
      calls.push(['place', order.instrumentName])
      return built(order)
    },
    async buildDeriveReplaceOrderMultisign(order) {
      calls.push(['replace', order.instrumentName])
      return built(order)
    },
  }
  const signatures = await composeSignatures(derive, '0x' + '11'.repeat(20), [
    { instrumentName: 'ETH-PERP', direction: 'buy', amount: '0.1', limitPrice: '2500', subaccountId: 9, timeInForce: 'post_only' },
    { instrumentName: 'ETH-20261203-1600-C', direction: 'buy', amount: '0.1', limitPrice: '64', subaccountId: 9, timeInForce: 'post_only', orderIdToCancel: 'abc' },
  ])
  assert.deepEqual(calls, [['place', 'ETH-PERP'], ['replace', 'ETH-20261203-1600-C']])
  assert.equal(signatures.length, 2)
  assert.equal(signatures[0].delivery.kind, 'derive_exchange')
  assert.equal(signatures[0].delivery.method, 'private/order')
  assert.equal(signatures[1].delivery.method, 'private/replace')
  assert.equal(signatures[0].typedData.message.price, '2500')
})
