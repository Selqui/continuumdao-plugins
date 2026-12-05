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
      calls.push(['place', order.instrumentName, order.nonce])
      return built(order)
    },
    async buildDeriveReplaceOrderMultisign(order) {
      calls.push(['replace', order.instrumentName, order.nonce])
      return built(order)
    },
  }
  const signatures = await composeSignatures(derive, '0x' + '11'.repeat(20), [
    { instrumentName: 'ETH-PERP', direction: 'buy', amount: '0.1', limitPrice: '2500', subaccountId: 9, timeInForce: 'post_only' },
    { instrumentName: 'ETH-20261203-1600-C', direction: 'buy', amount: '0.1', limitPrice: '64', subaccountId: 9, timeInForce: 'post_only', orderIdToCancel: 'abc' },
  ])
  const nowMs = BigInt(Date.now())
  assert.equal(calls.length, 2)
  assert.equal(calls[0][0], 'place')
  assert.equal(calls[0][1], 'ETH-PERP')
  assert.equal(calls[1][0], 'replace')
  assert.equal(calls[1][1], 'ETH-20261203-1600-C')
  for (const call of calls) {
    const stamped = BigInt(call[2]) / 1_000_000n
    const lead = Number(stamped - nowMs)
    assert.ok(lead > 3.5 * 60 * 1000 && lead < 4.5 * 60 * 1000, `nonce lead ${lead}`)
  }
  assert.equal(signatures.length, 2)
  assert.equal(signatures[0].delivery.kind, 'derive_exchange')
  assert.equal(signatures[0].delivery.method, 'private/order')
  assert.equal(signatures[1].delivery.method, 'private/replace')
  assert.equal(signatures[0].typedData.message.price, '2500')
})
