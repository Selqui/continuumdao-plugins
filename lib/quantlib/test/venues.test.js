import assert from 'node:assert/strict'
import test from 'node:test'
import { black76 } from '../black.js'
import { deriveHedgeDecision, priceDeriveChain, readDeriveTicker } from '../derive.js'
import { ryskFairValue } from '../rysk.js'
import { sviVolatility } from '../svi.js'

const YEAR = 365.25 * 24 * 60 * 60
const now = 1_700_000_000

function ticker(strike, iv, bid, ask) {
  return {
    instrumentName: `ETH-${strike}-C`,
    optionType: 'C',
    strike: String(strike),
    expiry: now + 0.5 * YEAR,
    indexPx: '100',
    bidPx: String(bid),
    askPx: String(ask),
    markPx: String((bid + ask) / 2),
    greeks: { iv: String(iv), d: '0.4', g: '0.01', t: '-0.02', v: '0.2', r: '0.05', bi: String(iv - 0.01), ai: String(iv + 0.01) },
  }
}

test('a stored ticker keeps the implied vol and delta already on the row', () => {
  const read = readDeriveTicker({
    instrumentName: 'ETH-20261203-1550-C',
    type: 'call',
    strike: 1550,
    expiry: now + 2 * 24 * 60 * 60,
    index: 1659.1,
    forward: 1658.8,
    bid: 111.7,
    ask: 112.5,
    mark: 111.6,
    iv: 0.80017,
    bidIv: 0.79819,
    askIv: 0.85,
    delta: 0.92251,
  }, now)
  assert.equal(read.iv, 0.80017)
  assert.equal(read.delta, 0.92251)
  assert.equal(read.bidIv, 0.79819)
  assert.equal(read.type, 'call')
})

test('a thin Derive chain is priced with Black-76 and labelled against the bid and ask', () => {
  const rows = [90, 100, 110, 120].map((strike, index) => ticker(strike, 0.5, 1 + index, 3 + index))
  const chain = priceDeriveChain(rows, { now, rate: 0 })
  assert.equal(chain.engine, 'black76')
  assert.equal(chain.heston, null)
  assert.equal(chain.rows.length, 4)
  const priced = chain.rows.find((row) => row.instrumentName === 'ETH-100-C')
  assert.ok(priced.modelPrice > 0)
  assert.ok(priced.model.delta > 0)
  assert.ok(['rich', 'cheap', 'inside'].includes(priced.side))
})

test('the model side follows the bid and ask', () => {
  const rich = ticker(100, 0.2, 50, 51)
  const cheap = ticker(100, 0.8, 0.01, 0.02)
  const richChain = priceDeriveChain([rich], { now, rate: 0 })
  const cheapChain = priceDeriveChain([cheap], { now, rate: 0 })
  assert.equal(richChain.rows[0].side, 'rich')
  assert.equal(cheapChain.rows[0].side, 'cheap')
})

test('hedge sells the residual perp down to the target', () => {
  const decision = deriveHedgeDecision({
    currency: 'eth',
    positions: [
      { instrumentName: 'ETH-20260626-3000-C', amount: '2' },
      { instrumentName: 'ETH-PERP', amount: '0.1' },
    ],
    deltas: { 'ETH-20260626-3000-C': 0.4 },
    perpStep: '0.1',
    targetDelta: 0,
  })
  assert.equal(decision.direction, 'sell')
  assert.equal(decision.instrumentName, 'ETH-PERP')
  assert.equal(decision.amount, '0.9')
  assert.equal(decision.optionDelta, '0.8')
})

test('hedge does nothing inside one amount step', () => {
  const decision = deriveHedgeDecision({
    currency: 'ETH',
    positions: [{ instrumentName: 'ETH-PERP', amount: '0.04' }],
    deltas: {},
    perpStep: '0.1',
  })
  assert.equal(decision.direction, null)
  assert.equal(decision.amount, null)
})

test('Rysk sell takes a quote above the model and passes one below it', () => {
  const base = { strike: 100, spot: 100, time: 0.5, vol: 0.2, side: 'sell' }
  const high = ryskFairValue({ ...base, quotePrice: 50 })
  const low = ryskFairValue({ ...base, quotePrice: 0.01 })
  const missing = ryskFairValue({ strike: 100, spot: 100, time: 0.5, quotePrice: 1 })
  assert.equal(high.decision, 'take')
  assert.equal(low.decision, 'pass')
  assert.equal(missing.decision, 'skip')
})

test('Rysk uses a Derive Heston fit when one is passed', () => {
  const decision = ryskFairValue({
    strike: 100,
    spot: 100,
    time: 1,
    rate: 0.05,
    dividend: 0.075,
    isPut: true,
    side: 'sell',
    quotePrice: 100,
    points: 400,
    heston: { v0: 0.1, kappa: 4, theta: 0.05, sigma: 0.4, rho: -0.75 },
  })
  assert.equal(decision.decision, 'take')
  assert.ok(decision.model > 5 && decision.model < 15)
})

test('Rysk judges a quote from an SVI fit when no vol is passed', () => {
  const svi = { a: 0.01, b: 0.35, sigma: 0.18, rho: -0.35, m: 0.02, forward: 100, time: 0.25 }
  const vol = sviVolatility({ ...svi, strike: 100 })
  const model = black76({ type: 'call', strike: 100, forward: 100, vol, time: 0.25, rate: 0 }).price
  const base = { strike: 100, spot: 100, forward: 100, time: 0.25, type: 'call', side: 'sell', svi }
  assert.equal(ryskFairValue({ ...base, quotePrice: model + 1 }).decision, 'take')
  assert.equal(ryskFairValue({ ...base, quotePrice: model * 0.5 }).decision, 'pass')
})
