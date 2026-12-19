import assert from 'node:assert/strict'
import test from 'node:test'
import { planUnfilledEntries, positionEventMessage, positionEvents, resolveHyperliquidApiBase, selectUnreportedCloses, tradeIdeaLabel, venueClosesFromFills } from '../extension/index.js'

const idea = {
  status: 'clear',
  side: 'long',
  entry: { price: 45409 },
  invalidation: { price: 45363.591 },
  target: { price: 48092 },
}

function bracket() {
  return {
    coin: 'BTC',
    side: 'B',
    limitPx: '45409.0',
    sz: '0.02686',
    oid: 627185268532,
    reduceOnly: false,
    orderType: 'Limit',
    triggerPx: '0.0',
    children: [
      {
        coin: 'BTC',
        side: 'A',
        oid: 627185268534,
        orderType: 'Stop Limit',
        triggerPx: '45364.0',
        reduceOnly: true,
        sz: '0.02686',
      },
      {
        coin: 'BTC',
        side: 'A',
        oid: 627185268533,
        orderType: 'Take Profit Limit',
        triggerPx: '48092.0',
        reduceOnly: true,
        sz: '0.02686',
      },
    ],
  }
}

test('the same idea keeps the resting entry, including a venue-rounded stop', () => {
  const plan = planUnfilledEntries([bracket()], 'BTC', idea, 5)
  assert.equal(plan.cancel.length, 0)
  assert.equal(plan.hold.oid, 627185268532)
  assert.equal(plan.hold.side, 'long')
  assert.equal(plan.reason, 'A resting order already matches this idea.')
})

test('a different entry in the same direction replaces the resting order', () => {
  const next = { ...idea, entry: { price: 46000 }, invalidation: { price: 45000 }, target: { price: 49000 } }
  const plan = planUnfilledEntries([bracket()], 'BTC', next, 5)
  assert.equal(plan.hold, null)
  assert.equal(plan.cancel.length, 1)
  assert.equal(plan.cancel[0].oid, 627185268532)
  assert.equal(plan.cancel[0].tool, 'ctm_hyperliquid_build_cancel_multisign')
  assert.equal(plan.replace.action, 'open')
  assert.equal(plan.replace.tool, 'ctm_hyperliquid_build_limit_order_multisign')
  assert.equal(plan.replace.limitPxHuman, '46000.000000')
  assert.equal(plan.replace.stopLossTriggerPxHuman, '45000.000000')
  assert.equal(plan.replace.takeProfitTriggerPxHuman, '49000.000000')
  assert.equal(plan.replace.szHuman, '0.02686')
  assert.equal(plan.reason, 'The resting order stays in this direction. The entry, invalidation, and target move to the new idea.')
  const text = positionEventMessage(positionEvents({
    market: 'BTC',
    orderUpdate: {
      side: 'long',
      entry: plan.replace.limitPxHuman,
      stop: plan.replace.stopLossTriggerPxHuman,
      target: plan.replace.takeProfitTriggerPxHuman,
      idea: 'Double Bottom',
    },
  }))
  assert.equal(text, 'trade-bot-hyperliquid-perp\nBTC long order updated. New entry 46000. New invalidation 45000. New target 49000. Double Bottom.')
})

test('no idea leaves the resting order in place', () => {
  const plan = planUnfilledEntries([bracket()], 'BTC', { status: 'unclear', side: null }, 5)
  assert.equal(plan.cancel.length, 0)
  assert.equal(plan.hold.oid, 627185268532)
  assert.equal(plan.reason, 'No clear trade idea. The resting order stays.')
})

test('the opposite side cancels the resting order', () => {
  const next = {
    status: 'clear',
    side: 'short',
    entry: { price: 45409 },
    invalidation: { price: 47000 },
    target: { price: 43000 },
  }
  const plan = planUnfilledEntries([bracket()], 'BTC', next, 5)
  assert.equal(plan.hold, null)
  assert.equal(plan.replace, null)
  assert.equal(plan.cancel[0].side, 'long')
  assert.equal(plan.reason, 'The resting order does not match this idea, so it is cancelled.')
})

test('a different target in the same direction replaces the resting order', () => {
  const next = { ...idea, target: { price: 47000 } }
  const plan = planUnfilledEntries([bracket()], 'BTC', next, 5)
  assert.equal(plan.hold, null)
  assert.equal(plan.cancel.length, 1)
  assert.equal(plan.replace.limitPxHuman, '45409.000000')
  assert.equal(plan.replace.takeProfitTriggerPxHuman, '47000.000000')
})

test('a missing idea target still matches when the entry and the stop match', () => {
  const next = { status: 'clear', side: 'long', entry: { price: 45409 }, invalidation: { price: 45363.591 } }
  const plan = planUnfilledEntries([bracket()], 'BTC', next, 5)
  assert.equal(plan.hold.oid, 627185268532)
  assert.equal(plan.cancel.length, 0)
})

test('top-level trigger orders supply the stop and the target for one entry', () => {
  const parent = { ...bracket(), children: undefined }
  const stop = bracket().children[0]
  const target = bracket().children[1]
  const plan = planUnfilledEntries([parent, stop, target], 'BTC', idea, 5)
  assert.equal(plan.hold.oid, 627185268532)
  assert.equal(plan.cancel.length, 0)
})

test('a second copy of the same order is cancelled and one is kept', () => {
  const extra = { ...bracket(), oid: 700 }
  const plan = planUnfilledEntries([bracket(), extra], 'BTC', idea, 5)
  assert.equal(plan.hold.oid, 627185268532)
  assert.deepEqual(plan.cancel.map((item) => item.oid), [700])
  assert.match(plan.reason, /other resting order is cancelled/)
})

test('an empty book does not cancel', () => {
  const plan = planUnfilledEntries([], 'BTC', idea, 5)
  assert.equal(plan.hold, null)
  assert.equal(plan.cancel.length, 0)
})

test('an open names the chart pattern', () => {
  const label = tradeIdeaLabel({
    analysisSetup: { kind: 'chart_pattern', setup: { patternName: 'Head and Shoulders' } },
  })
  const text = positionEventMessage(positionEvents({
    market: 'BTC',
    decision: 'open',
    decisionSide: 'short',
    ideaLabel: label,
    payload: { limitPxHuman: '45409' },
  }))
  assert.equal(text, 'trade-bot-hyperliquid-perp\nOpen short BTC at 45409. Head and Shoulders.')
})

test('the fills request awaits the wrapped Hyperliquid base URL', async () => {
  const base = await resolveHyperliquidApiBase({
    async hyperliquidApiBaseUrl() {
      return 'https://api.hyperliquid.xyz/'
    },
  }, 999)
  assert.equal(base, 'https://api.hyperliquid.xyz')
  assert.equal(await resolveHyperliquidApiBase({}, 998), 'https://api.hyperliquid-testnet.xyz')
})

test('a stop that fills between runs is one close, with the entry and the pnl', () => {
  const fills = [
    { coin: 'BTC', dir: 'Open Long', px: '46467', sz: '0.02602', time: 1000, oid: 1, closedPnl: '0' },
    { coin: 'BTC', dir: 'Close Long', px: '46420', sz: '0.02602', time: 2000, oid: 2, closedPnl: '-1.22294' },
    { coin: 'BTC', dir: 'Open Long', px: '48460', sz: '0.01041', time: 3000, oid: 3, closedPnl: '0' },
    { coin: 'BTC', dir: 'Open Long', px: '48460', sz: '0.01443', time: 3001, oid: 3, closedPnl: '0' },
    { coin: 'BTC', dir: 'Close Long', px: '48412', sz: '0.01606', time: 4000, oid: 4, closedPnl: '-0.77088' },
    { coin: 'BTC', dir: 'Close Long', px: '48412', sz: '0.00878', time: 4001, oid: 4, closedPnl: '-0.42144' },
  ]
  const closes = venueClosesFromFills(fills, 'BTC', 0)
  assert.equal(closes.length, 2)
  assert.equal(closes[1].side, 'long')
  assert.equal(Math.round(closes[1].price), 48412)
  assert.equal(Math.round(closes[1].entry), 48460)
  const text = positionEventMessage(positionEvents({
    market: 'BTC',
    decision: 'nothing',
    venueCloses: [closes[1]],
  }))
  assert.match(text, /Closed long BTC at 48412\. Entry 48460\. Closed PnL -1\.19\./)
})

test('a close this run signed is not reported again from its fill', () => {
  const closes = [
    { side: 'long', price: 48412, closedPnl: -1.19, time: 5000 },
  ]
  assert.equal(selectUnreportedCloses(closes, { side: 'long', atMs: 4500 }).length, 0)
  assert.equal(selectUnreportedCloses(closes, { side: 'long', atMs: 6000 }).length, 1)
})

test('the cancel and resting notes name the prices', () => {
  const next = { ...idea, entry: { price: 46000 }, invalidation: { price: 45000 }, target: { price: 49000 } }
  const plan = planUnfilledEntries([bracket()], 'BTC', next, 5)
  const text = positionEventMessage(positionEvents({
    market: 'BTC',
    payload: { actions: plan.cancel },
    resting: {
      action: 'resting',
      side: 'long',
      limitPxHuman: '45409.000000',
      stopLossTriggerPxHuman: '45364.000000',
      takeProfitTriggerPxHuman: '48092.000000',
    },
  }))
  assert.match(text, /BTC long order cancelled\. Entry 45409\. Invalidation 45364\. Target 48092\./)
  assert.match(text, /BTC long order resting\. Entry 45409\. Invalidation 45364\. Target 48092\./)
})
