import assert from 'node:assert/strict'
import test from 'node:test'
import { decideUnderlying, payloadsFor, chooseContracts } from '../extension/decide.js'
import { shortOptionInitialMargin } from '../extension/margin.js'
import { replayBook } from '../extension/backtest.js'
import { registrationStep } from '../extension/register.js'

const NOW = 1_700_000_000

function chain() {
  const strikes = [
    { strike: 80, delta: -0.25, type: 'put' },
    { strike: 90, delta: -0.4, type: 'put' },
    { strike: 100, delta: 0.5, type: 'call' },
    { strike: 110, delta: 0.25, type: 'call' },
    { strike: 120, delta: 0.15, type: 'call' },
    { strike: 130, delta: 0.08, type: 'call' },
  ]
  const rows = []
  for (const days of [40, 80]) {
    const expiry = NOW + days * 24 * 60 * 60
    const time = days / 365.25
    for (const row of strikes) {
      const side = row.type === 'call' ? 'C' : 'P'
      rows.push({
        instrumentName: `ETH-${days}-${row.strike}-${side}`,
        optionType: side,
        strike: row.strike,
        expiry,
        time,
        indexPx: 100,
        forward: 100,
        bidPx: 0.01,
        askPx: 40,
        greeks: { iv: 0.3, delta: row.delta },
      })
    }
  }
  return rows
}

test('registration is login, then register, then done', () => {
  assert.equal(registrationStep(null).decision, 'login')
  assert.equal(registrationStep({ ownerLoginFresh: true }).decision, 'register')
  assert.equal(registrationStep({ registered: true }), null)
})

test('one pass quotes both sides and signs the hedge before new quotes', () => {
  const rows = chain()
  const name = rows.find((row) => row.optionType === 'C').instrumentName
  const decision = decideUnderlying(rows, {
    now: NOW,
    currency: 'ETH',
    halfSpread: 0.5,
    errorCap: 0.05,
    amountStep: 0.01,
    collateral: 1000,
    positions: [{ instrumentName: name, amount: 2 }],
    perpStep: '0.001',
  })
  assert.ok(decision.contracts.length > 0, JSON.stringify(decision.failures))
  assert.equal(decision.actions[0].kind, 'hedge')
  assert.ok(decision.actions.length <= 10)
  const payloads = payloadsFor(decision, '1')
  assert.equal(payloads.length, 1)
  assert.equal(payloads[0].kind, 'batch')
  assert.equal(payloads[0].tool, 'create_compose_eip712_multi_sign_request')
  assert.equal(payloads[0].toolArguments.signatures, undefined)
  const orders = payloads[0].toolArguments.orders
  assert.equal(orders[0].limitPrice, undefined)
  assert.equal(orders[0].instrumentName, 'ETH-PERP')
  const quotes = orders.filter((row) => row.limitPrice != null)
  assert.equal(quotes.length, 2)
  assert.equal(quotes[0].instrumentName, quotes[1].instrumentName)
  assert.equal(quotes[0].timeInForce, 'post_only')
  assert.ok(Number(quotes[0].limitPrice) > 0)
  const priced = payloadsFor(decision, '1', 2500)
  assert.equal(priced[0].toolArguments.orders[0].limitPrice, '2500')
  const fair = decision.actions.find((row) => row.kind === 'place').fair
  assert.ok(Number(quotes[0].amount) * fair > 40)
})

test('a resting quote inside the half-spread is not signed again', () => {
  const rows = chain()
  const first = decideUnderlying(rows, {
    now: NOW,
    currency: 'ETH',
    halfSpread: 0.5,
    errorCap: 0.05,
    amountStep: 0.01,
    collateral: 1000,
    perpStep: '0.001',
  })
  const openOrders = first.actions.filter((row) => row.kind === 'place').map((row) => ({
    instrumentName: row.instrumentName,
    side: row.side,
    limitPrice: row.limitPrice,
    orderId: 'resting',
  }))
  assert.equal(openOrders.length, 2)
  const second = decideUnderlying(rows, {
    now: NOW,
    currency: 'ETH',
    halfSpread: 0.5,
    errorCap: 0.05,
    amountStep: 0.01,
    collateral: 1000,
    openOrders,
    perpStep: '0.001',
  })
  assert.equal(second.actions.some((row) => row.kind === 'place' || row.kind === 'replace'), false)
})

test('fullBook quotes every passing contract up to the signature cap', () => {
  const rows = chain()
  const decision = decideUnderlying(rows, {
    now: NOW,
    currency: 'ETH',
    halfSpread: 0.5,
    errorCap: 0.05,
    amountStep: 0.01,
    collateral: 1000,
    expiryStartDays: 1,
    fullBook: true,
  })
  const names = new Set(decision.actions.filter((row) => row.kind === 'place').map((row) => row.instrumentName))
  assert.ok(names.size > 1)
  assert.ok(decision.actions.length <= 10)
  assert.ok(decision.deferred >= 0)
})

test('short option margin matches Derive standard margin', () => {
  const calls = shortOptionInitialMargin({
    type: 'call',
    strike: 1800,
    spot: 1900,
    mark: 120,
    amount: 3,
    currency: 'ETH',
  })
  assert.equal(calls, 1215)
  const otmPut = shortOptionInitialMargin({
    type: 'put',
    strike: 1000,
    spot: 1900,
    mark: 1,
    amount: 1,
    currency: 'ETH',
  })
  assert.equal(otmPut, 131)
})

test('insufficient free collateral places no option orders and keeps the hedge', () => {
  const rows = chain()
  const name = rows.find((row) => row.optionType === 'C').instrumentName
  const decision = decideUnderlying(rows, {
    now: NOW,
    currency: 'ETH',
    halfSpread: 0.5,
    errorCap: 0.05,
    amountStep: 0.01,
    percent: 100,
    collateral: 100,
    positions: [{ instrumentName: name, amount: 2 }],
    openOrders: [{ instrumentName: 'ETH-80-130-C', side: 'buy', limitPrice: 1, orderId: 'old' }],
    perpStep: '0.001',
  })
  assert.match(decision.quoteSkipped, /no option orders/)
  assert.equal(decision.actions.some((row) => row.kind === 'place' || row.kind === 'replace'), false)
  assert.equal(decision.actions[0].kind, 'hedge')
  assert.equal(decision.actions.some((row) => row.kind === 'cancel'), true)
})

test('the quoted contract is the nearest expiry name closest to a 0.25 delta', () => {
  const rows = chain()
  const decision = decideUnderlying(rows, {
    now: NOW,
    currency: 'ETH',
    halfSpread: 0.5,
    errorCap: 0.05,
    collateral: 1000,
  })
  const chosen = chooseContracts(decision.contracts, 1, { halfSpread: 0.5 })
  const quoted = decision.actions.find((row) => row.kind === 'place')
  const nearest = Math.min(...decision.contracts.map((row) => row.expiry))
  const band = decision.contracts.filter((row) => row.expiry === nearest && row.fair > 0.5)
  const best = Math.min(...band.map((row) => Math.abs(Math.abs(row.delta) - 0.25)))
  assert.equal(quoted.instrumentName, chosen[0].instrumentName)
  assert.equal(chosen[0].expiry, nearest)
  assert.equal(Math.abs(Math.abs(chosen[0].delta) - 0.25), best)
  assert.match(decision.notes.join('\n'), /Trade score/)
  assert.match(quoted.tradeScore, /Trade score/)
})

test('a strike that cannot bid and offer is skipped for the next name', () => {
  const rows = chain().map((row) => ({ ...row, bidPx: 1, askPx: 10 }))
  const decision = decideUnderlying(rows, {
    now: NOW,
    currency: 'ETH',
    halfSpread: 0.5,
    errorCap: 0.05,
    collateral: 1000,
  })
  const placed = decision.actions.filter((row) => row.kind === 'place')
  assert.deepEqual(placed.map((row) => row.instrumentName), ['ETH-40-100-C', 'ETH-40-100-C'])
  assert.deepEqual(placed.map((row) => row.side), ['buy', 'sell'])
  assert.ok(placed[0].limitPrice < placed[1].limitPrice)
  assert.match(decision.notes.join('\n'), /Skipped ETH-40-110-C/)
  assert.match(decision.notes.join('\n'), /Quoted ETH-40-100-C\. Absolute delta/)
})

test('the next expiry is quoted when the nearest cannot bid and offer', () => {
  const rows = chain().map((row) => {
    const near = String(row.instrumentName).startsWith('ETH-40-')
    return { ...row, bidPx: near ? 5 : 0.01, askPx: near ? 6 : 80 }
  })
  const decision = decideUnderlying(rows, {
    now: NOW,
    currency: 'ETH',
    halfSpread: 0.5,
    errorCap: 0.05,
    collateral: 1000,
  })
  const placed = decision.actions.filter((row) => row.kind === 'place')
  assert.equal(placed.length, 2)
  assert.ok(placed.every((row) => row.instrumentName.startsWith('ETH-80-')))
  assert.equal(placed[0].instrumentName, placed[1].instrumentName)
  const text = decision.notes.join('\n')
  assert.match(text, /Skipped ETH-40-/)
  assert.match(text, /The nearer expiry had no strike that could bid and offer/)
})

test('a chain with no volume posts no option orders', () => {
  const rows = chain().map((row) => ({ ...row, volume: 0 }))
  const decision = decideUnderlying(rows, {
    now: NOW,
    currency: 'ETH',
    halfSpread: 0.5,
    errorCap: 0.05,
    collateral: 1000,
  })
  assert.equal(decision.actions.some((row) => row.kind === 'place'), false)
  assert.match(decision.notes.join('\n'), /No volume/)
})

test('targetDelta 0.5 quotes the name closest to that delta', () => {
  const decision = decideUnderlying(chain(), {
    now: NOW,
    currency: 'ETH',
    halfSpread: 0.5,
    errorCap: 0.05,
    collateral: 1000,
    targetDelta: 0.5,
  })
  const placed = decision.actions.filter((row) => row.kind === 'place')
  assert.deepEqual(placed.map((row) => row.instrumentName), ['ETH-40-100-C', 'ETH-40-100-C'])
  assert.deepEqual(placed.map((row) => row.side), ['buy', 'sell'])
})

test('chooseContracts prefers a delta near 0.25 over the cheapest wing', () => {
  const expiry = 100
  const rows = [
    { instrumentName: 'ETH-1600-C', expiry, fair: 3.4, delta: 0.06 },
    { instrumentName: 'ETH-1450-C', expiry, fair: 12.5, delta: 0.21 },
    { instrumentName: 'ETH-1350-C', expiry, fair: 31, delta: 0.52 },
  ]
  const chosen = chooseContracts(rows, 1, { halfSpread: 1.2, minDelta: 0.05, maxDelta: 0.6 })
  assert.equal(chosen[0].instrumentName, 'ETH-1450-C')
})

test('a replay ledger splits spread, greeks, and the hedge', () => {
  const first = chain()
  const second = chain().map((row) => ({ ...row, indexPx: 101, bidPx: 1, askPx: 40 }))
  const ledger = replayBook([
    { ts: NOW, index: 100, rows: first },
    { ts: NOW + 1800, index: 101, rows: second },
  ], {
    currency: 'ETH',
    halfSpread: 0.5,
    errorCap: 0.05,
    amountStep: 0.01,
    collateral: 1000,
    minResidual: 1_000,
  })
  assert.equal(typeof ledger.spreadPnl, 'number')
  assert.equal(typeof ledger.greekPnl, 'number')
  assert.equal(typeof ledger.hedgePnl, 'number')
})
