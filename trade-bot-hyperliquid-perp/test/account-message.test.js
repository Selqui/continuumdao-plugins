import assert from 'node:assert/strict'
import test from 'node:test'
import {
  accountPositionLine,
  accountStatusMessage,
  noTradeNote,
  openPositionSnapshot,
} from '../extension/index.js'

const hl = {
  hyperliquidOpenOrderTpslKind(order) {
    return order.kind
  },
}

test('a no-trade note ranks each large pattern on its own line with target and confidence', () => {
  const body = noTradeNote({
    reason: 'Large patterns point both ways. No smaller pattern opens.',
    idea: {
      side: 'long',
      unclearReason: 'Large patterns point both ways. No smaller pattern opens.',
      analysisSetup: { setup: { patternName: 'Double Bottom' } },
    },
  }, {
    largePatternPicture: {
      patterns: [
        { name: 'Inverse Head & Shoulders', side: 'long', targetPrice: 51777.789862, rewardDistance: 4000, barCount: 220, fromTimeSec: 1, toTimeSec: 2 },
        { name: 'Double Bottom', side: 'long', targetPrice: 56136, rewardDistance: 9000, barCount: 210, fromTimeSec: 3, toTimeSec: 4 },
        { name: 'Head & Shoulders', side: 'short', targetPrice: 40285.533333, rewardDistance: 3000, barCount: 250, fromTimeSec: 5, toTimeSec: 6 },
      ],
    },
    patternMenu: [
      { name: 'Inverse Head & Shoulders', confidence: 0.72, classification: 'bullish', measuredMove: { targetPrice: 51777.789862 }, barSpan: { fromTimeSec: 1, toTimeSec: 2 } },
      { name: 'Double Bottom', confidence: 0.81, classification: 'bullish', measuredMove: { targetPrice: 56136 }, barSpan: { fromTimeSec: 3, toTimeSec: 4 } },
      { name: 'Head & Shoulders', confidence: 0.753, classification: 'bearish', measuredMove: { targetPrice: 40285.533333 }, barSpan: { fromTimeSec: 5, toTimeSec: 6 } },
    ],
  })
  assert.equal(body, [
    'trade-bot-hyperliquid-perp',
    'No trade',
    'Top idea: Double Bottom long.',
    'Large patterns point both ways. No smaller pattern opens.',
    'Large patterns:',
    'Double Bottom long. Target price 56136. Confidence 0.810.',
    'Inverse Head & Shoulders long. Target price 51777.789862. Confidence 0.720.',
    'Head & Shoulders short. Target price 40285.533333. Confidence 0.753.',
    'Current pattern: Double Bottom long. Target price 56136. Confidence 0.810.',
    'Other candidates:',
    'Inverse Head & Shoulders long. Target price 51777.789862. Confidence 0.720.',
    'Head & Shoulders short. Target price 40285.533333. Confidence 0.753.',
  ].join('\n'))
})

test('a no-trade note lists a pattern inside the approach band first', () => {
  const body = noTradeNote({
    reason: 'The large pattern is registered. A smaller pattern sets the entry.',
    idea: {
      side: 'short',
      unclearReason: 'The large pattern is registered. A smaller pattern sets the entry.',
      analysisSetup: { setup: { patternName: 'Head and Shoulders' } },
    },
  }, {
    largePatternPicture: {
      patterns: [
        { name: 'Double Bottom', side: 'long', targetPrice: 56136, rewardDistance: 9000, barCount: 377, fromTimeSec: 3, toTimeSec: 4, approachFraction: 0.857 },
        { name: 'Head and Shoulders', side: 'short', targetPrice: 40286, rewardDistance: 6400, barCount: 360, fromTimeSec: 5, toTimeSec: 6, approachFraction: 0.175 },
      ],
    },
    patternMenu: [
      { name: 'Double Bottom', confidence: 0.753, classification: 'bullish', measuredMove: { targetPrice: 56136 }, barSpan: { fromTimeSec: 3, toTimeSec: 4 } },
      { name: 'Head and Shoulders', confidence: 0.797, classification: 'bearish', measuredMove: { targetPrice: 40286 }, barSpan: { fromTimeSec: 5, toTimeSec: 6 } },
    ],
  })
  assert.equal(body, [
    'trade-bot-hyperliquid-perp',
    'No trade',
    'Top idea: Head and Shoulders short.',
    'The large pattern is registered. A smaller pattern sets the entry.',
    'Large patterns:',
    'Head and Shoulders short. Target price 40286. Confidence 0.797.',
    'Double Bottom long. Target price 56136. Confidence 0.753.',
    'Current pattern: Head and Shoulders short. Target price 40286. Confidence 0.797.',
    'Other candidate:',
    'Double Bottom long. Target price 56136. Confidence 0.753.',
  ].join('\n'))
})

test('a no-trade note follows the desk approach band', () => {
  const body = noTradeNote({
    reason: 'The large pattern is registered. A smaller pattern sets the entry.',
    idea: {
      side: 'short',
      unclearReason: 'The large pattern is registered. A smaller pattern sets the entry.',
      analysisSetup: { setup: { patternName: 'Head and Shoulders' } },
    },
  }, {
    largePatternPicture: {
      patterns: [
        { name: 'Double Bottom', side: 'long', targetPrice: 56136, rewardDistance: 9000, barCount: 377, fromTimeSec: 3, toTimeSec: 4, approachFraction: 0.15, inApproachBand: false },
        { name: 'Head and Shoulders', side: 'short', targetPrice: 40286, rewardDistance: 3000, barCount: 360, fromTimeSec: 5, toTimeSec: 6, approachFraction: 0.25, inApproachBand: true },
      ],
    },
    patternMenu: [
      { name: 'Double Bottom', confidence: 0.753, barSpan: { fromTimeSec: 3, toTimeSec: 4 } },
      { name: 'Head and Shoulders', confidence: 0.797, barSpan: { fromTimeSec: 5, toTimeSec: 6 } },
    ],
  })
  assert.match(body, /Head and Shoulders short\. Target price 40286[\s\S]*Double Bottom long\. Target price 56136/)
})

test('a no-trade note with no pattern still gives the reason', () => {
  assert.equal(noTradeNote({
    reason: 'No clear trade idea.',
    idea: { status: 'unclear' },
  }, null), [
    'trade-bot-hyperliquid-perp',
    'No trade',
    'No clear trade idea.',
  ].join('\n'))
})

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
