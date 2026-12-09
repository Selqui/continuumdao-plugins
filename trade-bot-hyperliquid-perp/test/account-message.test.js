import assert from 'node:assert/strict'
import test from 'node:test'
import {
  accountPositionLine,
  accountStatusMessage,
  openPositionSnapshot,
} from '../extension/index.js'

const hl = {
  hyperliquidOpenOrderTpslKind(order) {
    return order.kind
  },
}

test('the opening note names a long, its entry, target, invalidation, and price', () => {
  const position = openPositionSnapshot('BTC', [
    { coin: 'BTC', isLong: true, entryPx: '60399' },
    { coin: 'ETH', isLong: false, entryPx: '3000' },
  ], [
    { coin: 'BTC', kind: 'tp', triggerPx: '65000' },
    { coin: 'BTC', kind: 'sl', triggerPx: '59000' },
  ], '61000', hl)
  const body = accountStatusMessage(0, 329, 1.2, position)
  assert.equal(body, [
    'trade-bot-hyperliquid-perp',
    'Spot USDC available: 0.00. Perp account: 329.00. Unrealised PnL: +1.20.',
    'BTC long. Entry 60399. Target 65000. Invalidation 59000. Price 61000.',
  ].join('\n'))
})

test('a flat market still names the mark price', () => {
  const position = openPositionSnapshot('BTC', [], [], 61000.5, hl)
  assert.equal(accountPositionLine(position), 'No currently open BTC position. Price 61000.5.')
})

test('a flat market names a resting entry, its stop, and its target', () => {
  const position = openPositionSnapshot('BTC', [], [
    {
      coin: 'BTC',
      side: 'B',
      limitPx: '45409.0',
      oid: 1,
      orderType: 'Limit',
      triggerPx: '0.0',
      reduceOnly: false,
      children: [
        { coin: 'BTC', side: 'A', oid: 2, orderType: 'Stop Limit', triggerPx: '45364.0', reduceOnly: true },
        { coin: 'BTC', side: 'A', oid: 3, orderType: 'Take Profit Limit', triggerPx: '48092.0', reduceOnly: true },
      ],
    },
  ], 45973.5, hl)
  assert.equal(
    accountPositionLine(position),
    'No currently open BTC position. BTC long order resting. Entry 45409. Invalidation 45364. Target 48092. Price 45973.5.',
  )
})

test('an open position names the resting stop without the host classifier', () => {
  const position = openPositionSnapshot('BTC', [
    { coin: 'BTC', isLong: true, entryPx: '48732' },
  ], [
    { coin: 'BTC', orderType: 'Stop Market', triggerPx: '48683.268', limitPx: '48683', reduceOnly: true },
    { coin: 'BTC', orderType: 'Take Profit Limit', triggerPx: '51522', limitPx: '51522', reduceOnly: true },
  ], '48700', {})
  assert.equal(
    accountPositionLine(position),
    'BTC long. Entry 48732. Target 51522. Invalidation 48683.268. Price 48700.',
  )
})

test('a triggered stop still names its resting limit as the invalidation', () => {
  const position = openPositionSnapshot('BTC', [
    { coin: 'BTC', isLong: true, entryPx: '48732' },
  ], [
    {
      coin: 'BTC',
      orderType: 'Stop Limit',
      triggerPx: '0.0',
      limitPx: '48683',
      triggerCondition: 'Triggered',
      reduceOnly: true,
    },
    { coin: 'BTC', orderType: 'Take Profit Limit', triggerPx: '51522', limitPx: '51522', reduceOnly: true },
  ], '48527', {})
  assert.equal(
    accountPositionLine(position),
    'BTC long. Entry 48732. Target 51522. Invalidation 48683. Price 48527.',
  )
})

test('a position without a resting target or stop leaves those words off', () => {
  assert.equal(accountPositionLine({
    market: 'BTC',
    side: 'short',
    entry: 62000,
    target: null,
    invalidation: null,
    price: 61500,
  }), 'BTC short. Entry 62000. Price 61500.')
})
