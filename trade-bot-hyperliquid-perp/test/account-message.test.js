import assert from 'node:assert/strict'
import test from 'node:test'
import {
  accountPositionLine,
  accountStatusMessage,
  annotatePositionMessage,
  decisionNoteBody,
  noTradeNote,
  openPositionSnapshot,
  positionEventMessage,
  positionEvents,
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
        { name: 'Inverse Head & Shoulders', side: 'long', targetPrice: 51777.789862, rewardDistance: 4000, barCount: 220, fromTimeSec: 1796661000, toTimeSec: 1797706800, inApproachBand: true },
        { name: 'Double Bottom', side: 'long', targetPrice: 56136, rewardDistance: 9000, barCount: 210, fromTimeSec: 1796567400, toTimeSec: 1797706800, inApproachBand: true },
        { name: 'Head & Shoulders', side: 'short', targetPrice: 40285.533333, rewardDistance: 3000, barCount: 250, fromTimeSec: 1796720400, toTimeSec: 1797706800, inApproachBand: true },
      ],
    },
    patternMenu: [
      { name: 'Inverse Head & Shoulders', confidence: 0.72, classification: 'bullish', measuredMove: { targetPrice: 51777.789862 }, barSpan: { fromTimeSec: 1796661000, toTimeSec: 1797706800 } },
      { name: 'Double Bottom', confidence: 0.81, classification: 'bullish', measuredMove: { targetPrice: 56136 }, barSpan: { fromTimeSec: 1796567400, toTimeSec: 1797706800 } },
      { name: 'Head & Shoulders', confidence: 0.753, classification: 'bearish', measuredMove: { targetPrice: 40285.533333 }, barSpan: { fromTimeSec: 1796720400, toTimeSec: 1797706800 } },
    ],
  })
  assert.equal(body, [
    'trade-bot-hyperliquid-perp',
    'No trade',
    'Top idea: Double Bottom long.',
    'Large patterns point both ways. No smaller pattern opens.',
    'Large patterns:',
    'Double Bottom long. Target price 56136. Confidence 0.810. Started 2026-12-06 14:30 UTC.',
    'Inverse Head & Shoulders long. Target price 51777.789862. Confidence 0.720. Started 2026-12-07 16:30 UTC.',
    'Head & Shoulders short. Target price 40285.533333. Confidence 0.753. Started 2026-12-08 09:00 UTC.',
    'Current pattern: Double Bottom long. Target price 56136. Confidence 0.810. Started 2026-12-06 14:30 UTC.',
    'Other candidates:',
    'Inverse Head & Shoulders long. Target price 51777.789862. Confidence 0.720. Started 2026-12-07 16:30 UTC.',
    'Head & Shoulders short. Target price 40285.533333. Confidence 0.753. Started 2026-12-08 09:00 UTC.',
  ].join('\n'))
})

test('a no-trade note lists only a large pattern inside the approach band', () => {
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
        { name: 'Double Bottom', side: 'long', targetPrice: 56136, rewardDistance: 9000, barCount: 377, fromTimeSec: 1796567400, toTimeSec: 1797706800, approachFraction: 0.857 },
        { name: 'Head and Shoulders', side: 'short', targetPrice: 40286, rewardDistance: 6400, barCount: 360, fromTimeSec: 1796720400, toTimeSec: 1797706800, approachFraction: 0.175 },
      ],
    },
    patternMenu: [
      { name: 'Double Bottom', confidence: 0.753, classification: 'bullish', measuredMove: { targetPrice: 56136 }, barSpan: { fromTimeSec: 1796567400, toTimeSec: 1797706800 } },
      { name: 'Head and Shoulders', confidence: 0.797, classification: 'bearish', measuredMove: { targetPrice: 40286 }, barSpan: { fromTimeSec: 1796720400, toTimeSec: 1797706800 } },
    ],
  })
  assert.equal(body, [
    'trade-bot-hyperliquid-perp',
    'No trade',
    'Top idea: Head and Shoulders short.',
    'The large pattern is registered. A smaller pattern sets the entry.',
    'Large pattern:',
    'Head and Shoulders short. Target price 40286. Confidence 0.797. Started 2026-12-08 09:00 UTC.',
    'Current pattern: Head and Shoulders short. Target price 40286. Confidence 0.797. Started 2026-12-08 09:00 UTC.',
  ].join('\n'))
})

test('a no-trade note says the shorter pattern keeps its own target', () => {
  const body = noTradeNote({
    reason: 'The offer at the entry is at least the order size.',
    idea: {
      side: 'long',
      analysisSetup: {
        setup: {
          status: 'clear',
          patternName: 'Bull Flag',
          side: 'long',
          targetPrice: 50744,
          confidence: 0.856,
        },
      },
    },
  }, {
    chartPatternTradeSetup: {
      status: 'clear',
      patternName: 'Bull Flag',
      side: 'long',
      targetPrice: 50744,
      confidence: 0.856,
    },
    largePatternPicture: {
      blocked: false,
      patterns: [
        { name: 'Head and Shoulders', side: 'short', targetPrice: 35234, rewardDistance: 12000, barCount: 360, fromTimeSec: 5, toTimeSec: 6, inApproachBand: false },
        { name: 'Double Bottom', side: 'long', targetPrice: 56136, rewardDistance: 9000, barCount: 377, fromTimeSec: 3, toTimeSec: 4, inApproachBand: false },
      ],
    },
    patternMenu: [
      { name: 'Bull Flag', confidence: 0.856, classification: 'bullish', measuredMove: { targetPrice: 50744 } },
      { name: 'Head and Shoulders', confidence: 0.797, classification: 'bearish', measuredMove: { targetPrice: 35234 }, barSpan: { fromTimeSec: 5, toTimeSec: 6 } },
      { name: 'Double Bottom', confidence: 0.753, classification: 'bullish', measuredMove: { targetPrice: 56136 }, barSpan: { fromTimeSec: 3, toTimeSec: 4 } },
    ],
  })
  assert.match(body, /No trade/)
  assert.match(body, /No large pattern is inside the approach band\. The shorter pattern keeps the own target of that shorter pattern\./)
  assert.doesNotMatch(body, /Head and Shoulders short\. Target price 35234/)
  assert.doesNotMatch(body, /Double Bottom long\. Target price 56136/)
  assert.doesNotMatch(body, /Inside the approach band|Outside the approach band/)
  assert.match(body, /Current pattern: Bull Flag long\. Target price 50744\. Confidence 0\.856\./)
})

test('a no-trade note says an opposite large pattern leaves the stop and the target', () => {
  const body = noTradeNote({
    reason: 'The open perpetual is already in this direction.',
    position: 'long',
    idea: {
      side: 'long',
      analysisSetup: { setup: { status: 'clear', patternName: 'Bull Flag', side: 'long', targetPrice: 50744 } },
    },
  }, {
    largePatternPicture: {
      patterns: [
        { name: 'Head and Shoulders', side: 'short', targetPrice: 35234, rewardDistance: 12000, barCount: 360, inApproachBand: false },
      ],
    },
  })
  assert.match(body, /An opposite large pattern is still in the picture\. The stop and the target stay\./)
})

test('an open note names the large pattern, the shorter pattern, and the target source', () => {
  const events = positionEvents({
    market: 'BTC',
    decision: 'open',
    decisionSide: 'long',
    payload: { limitPxHuman: '48267' },
    ideaLabel: 'Bull Flag inside Double Bottom',
  })
  const text = annotatePositionMessage(positionEventMessage(events), {
    chartPatternTradeSetup: {
      status: 'clear',
      patternNumber: 1,
      patternName: 'Bull Flag inside Double Bottom',
      side: 'long',
      confidence: 0.856,
      targetPrice: 56136,
      ratioTargetPrice: 50744,
      pairedPatternNumber: 2,
      pairedPatternName: 'Double Bottom',
    },
    largePatternPicture: {
      patterns: [
        { name: 'Double Bottom', side: 'long', targetPrice: 56136, rewardDistance: 9000, barCount: 377, fromTimeSec: 1796567400, toTimeSec: 1797706800, inApproachBand: true },
      ],
    },
    patternMenu: [
      { patternNumber: 1, name: 'Bull Flag', confidence: 0.856, classification: 'bullish', measuredMove: { targetPrice: 50744 }, barSpan: { fromTimeSec: 1797591600, toTimeSec: 1797706800 } },
      { patternNumber: 2, name: 'Double Bottom', confidence: 0.753, classification: 'bullish', measuredMove: { targetPrice: 56136 }, barSpan: { fromTimeSec: 1796567400, toTimeSec: 1797706800 } },
    ],
  })
  assert.equal(text, [
    'trade-bot-hyperliquid-perp',
    'Open long BTC at 48267. Bull Flag inside Double Bottom.',
    'The shorter pattern sets the entry and the stop. The larger pattern sets the target.',
    'Large pattern:',
    'Double Bottom long. Target price 56136. Confidence 0.753. Started 2026-12-06 14:30 UTC.',
    'Current pattern: Double Bottom long. Target price 56136. Confidence 0.753. Started 2026-12-06 14:30 UTC. Smaller pattern Bull Flag started 2026-12-18 11:00 UTC.',
  ].join('\n'))
})

test('a run with no position event leaves the no-trade note to say what happened', () => {
  assert.equal(decisionNoteBody([], {
    patternMenu: [
      { name: 'Double Top', confidence: 0.805, classification: 'bearish', measuredMove: { targetPrice: 36898 } },
    ],
  }, {
    idea: { side: 'short', analysisSetup: { setup: { patternName: 'Double Top' } } },
  }), '')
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
  assert.match(body, /Head and Shoulders short\. Target price 40286/)
  assert.doesNotMatch(body, /Double Bottom long\. Target price 56136/)
  assert.doesNotMatch(body, /Inside the approach band|Outside the approach band/)
})

test('a no-trade note keeps the reclaim wait when the idea is unclear', () => {
  const body = noTradeNote({
    reason: 'The original invalidation was wicked. The trigger candle is candle 0. 1 of 5 bars have passed. The open waits for a candle close back through that level. Original entry 47174. Original invalidation 46975.228571. Current price 46695.',
    preferReason: true,
    idea: {
      status: 'unclear',
      side: 'long',
      unclearReason: 'The large pattern is registered. A smaller pattern sets the entry.',
      analysisSetup: { setup: { patternName: 'Inverse Head and Shoulders' } },
    },
  }, null)
  assert.match(body, /Original invalidation 46975.228571/)
  assert.doesNotMatch(body, /The large pattern is registered/)
})

test('a no-trade note keeps the mark and the stop when the open is skipped', () => {
  const body = noTradeNote({
    reason: 'The mark 47880 is not above the stop 47932, so no position was opened.',
    preferReason: true,
    idea: {
      status: 'clear',
      side: 'long',
      unclearReason: 'The large pattern is registered. A smaller pattern sets the entry.',
      analysisSetup: { setup: { patternName: 'Bullish Pennant' } },
    },
  }, null)
  assert.match(body, /No trade/)
  assert.match(body, /Top idea: Bullish Pennant long/)
  assert.match(body, /The mark 47880 is not above the stop 47932, so no position was opened/)
  assert.doesNotMatch(body, /The large pattern is registered/)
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
