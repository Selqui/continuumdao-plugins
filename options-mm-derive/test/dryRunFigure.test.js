import assert from 'node:assert/strict'
import test from 'node:test'
import { dryRunFigure } from '../extension/dryRunFigure.js'

test('a dry-run quotes the bid and the ask and leaves the hedge off the chart', () => {
  const figure = dryRunFigure('ETH', [{ index: 100 }], {
    contracts: [{ instrumentName: 'ETH-20261225-100-C', type: 'call', strike: 100, expiry: 1_800_000_000, delta: 0.5 }],
    actions: [
      { kind: 'hedge', instrumentName: 'ETH-PERP', side: 'sell', amount: 0.4 },
      { kind: 'place', instrumentName: 'ETH-20261225-100-C', side: 'buy', amount: 0.2, limitPrice: 4 },
      { kind: 'place', instrumentName: 'ETH-20261225-100-C', side: 'sell', amount: 0.2, limitPrice: 6 },
    ],
  })
  assert.equal(figure.legs.length, 2)
  assert.equal(figure.legs[0].side, 'Buy')
  assert.equal(figure.legs[0].mark, '4')
  assert.equal(figure.legs[1].side, 'Sell')
  assert.match(figure.title, /Quotes/)
  assert.equal(dryRunFigure('ETH', [{ index: 100 }], { contracts: [], actions: [] }), null)
})
