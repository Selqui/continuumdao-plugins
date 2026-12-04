import assert from 'node:assert/strict'
import test from 'node:test'
import { attachDryRunFigure, dryRunFigure } from '../extension/dryRunFigure.js'

test('a dry-run open becomes a payoff and the orders stay on the result', () => {
  const figure = dryRunFigure('ETH', 100, [{
    decision: 'open',
    structure: 'bull-call',
    qty: 2,
    bought: [{ type: 'call', strike: 100, expiry: 1_700_000_000, quantity: 2, price: 3 }],
    sold: [{ type: 'call', strike: 120, expiry: 1_700_000_000, quantity: 2, price: 1 }],
  }], 1_700_000_000)
  assert.equal(figure.venue, 'derive')
  assert.equal(figure.legs[0].side, 'Buy')
  assert.equal(figure.legs[1].side, 'Sell')
  const payload = attachDryRunFigure('dry-run', {
    mode: 'dry-run',
    results: [{ market: 'ETH', actions: [{ decision: 'open' }], figure }],
  })
  assert.equal(payload.figure, figure)
  assert.equal(payload.results[0].figure, undefined)
  assert.equal(payload.results[0].actions[0].decision, 'open')
  assert.equal(attachDryRunFigure('live', { results: [{ figure }] }).figure, undefined)
})
