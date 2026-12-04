import assert from 'node:assert/strict'
import test from 'node:test'
import { priceText, snapLiveLimits, snapToTick } from '../extension/price.js'

test('an option bid rounds down to the tick and an ask rounds up', () => {
  assert.equal(snapToTick(0.13564839210000002, 0.1, 'buy'), 0.1)
  assert.equal(snapToTick(3.36698, 0.1, 'sell'), 3.4)
  assert.equal(priceText(0.1, 0.1), '0.1')
  assert.equal(priceText(3.4, 0.1), '3.4')
})

test('a price already on the tick stays there', () => {
  assert.equal(snapToTick(0.1, 0.1, 'buy'), 0.1)
  assert.equal(snapToTick(3.4, 0.1, 'sell'), 3.4)
  assert.equal(snapToTick(1558.8, 0.01, 'buy'), 1558.8)
})

test('a bid that rounds to zero is not an order', () => {
  assert.equal(snapToTick(0.04, 0.1, 'buy'), null)
})

test('live limits on the decision use the instrument tick', async () => {
  const decision = {
    actions: [
      { kind: 'place', side: 'buy', instrumentName: 'ETH-20261206-1675-C', amount: 0.18, limitPrice: 0.1356483921 },
      { kind: 'place', side: 'sell', instrumentName: 'ETH-20261206-1675-C', amount: 0.18, limitPrice: 3.36698 },
      { kind: 'hedge', side: 'buy', instrumentName: 'ETH-PERP', amount: 0.1 },
    ],
  }
  const ticks = { 'ETH-20261206-1675-C': 0.1, 'ETH-PERP': 0.01 }
  const perp = await snapLiveLimits(decision, 1558.837, async (name) => ticks[name])
  assert.equal(decision.actions[0].limitPrice, 0.1)
  assert.equal(decision.actions[1].limitPrice, 3.4)
  assert.equal(perp, 1558.83)
})

test('a contract whose bid rounds to zero is left unordered', async () => {
  const decision = {
    actions: [
      { kind: 'place', side: 'buy', instrumentName: 'ETH-20261206-1675-C', amount: 0.18, limitPrice: 0.04 },
      { kind: 'place', side: 'sell', instrumentName: 'ETH-20261206-1675-C', amount: 0.18, limitPrice: 2.2 },
    ],
  }
  await snapLiveLimits(decision, null, async () => 0.1)
  assert.equal(decision.actions.length, 0)
})
