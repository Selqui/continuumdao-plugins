import assert from 'node:assert/strict'
import test from 'node:test'
import { optionsFigure } from '../figures.js'

const now = 1_700_000_000
const near = now + 20 * 86400
const far = now + 50 * 86400

function ticker(expiry, type, strike, iv, oi) {
  return {
    type,
    strike,
    expiry,
    forward: 100,
    index: 100,
    iv,
    bidIv: iv - 0.01,
    askIv: iv + 0.01,
    mark: 2,
    delta: type === 'call' ? (strike < 100 ? 0.6 : strike === 100 ? 0.5 : 0.25) : (strike < 100 ? -0.25 : -0.5),
    openInterest: oi,
  }
}

function book(ts, expiry, extra = []) {
  return {
    ts,
    venue: 'derive',
    underlying: 'ETH',
    tickers: [
      ticker(expiry, 'put', 80, 0.4, 20),
      ticker(expiry, 'call', 100, 0.2, 5),
      ticker(expiry, 'call', 120, 0.3, 100),
      ...extra,
    ],
  }
}

const docs = [
  book(now, near, [ticker(far, 'call', 100, 0.25, 8)]),
  book(now + 3600, near, [ticker(far, 'call', 100, 0.22, 8)]),
]

test('a smile is a line of implied vol and can step expiry', () => {
  const first = optionsFigure(docs, { chart: 'smile' })
  assert.equal(first.renderer, 'vega-lite')
  assert.equal(first.spec.mark, 'line')
  assert.ok(first.spec.data.values.some((row) => row.series === 'mark' && row.iv === 0.2))
  assert.equal(first.spec.encoding.y.field, 'iv')
  const next = optionsFigure(docs, {
    chart: 'smile',
    action: { button: 'nextExpiry', inputs: { snapshot: String(now), expiry: String(near) } },
  })
  assert.ok(next.spec.data.values.every((row) => row.strike === 100))
})

test('previous snapshot is disabled on the oldest frame', () => {
  const oldest = optionsFigure(docs, {
    chart: 'surface',
    action: { button: 'prevSnapshot', inputs: { snapshot: String(now) } },
  })
  const prev = oldest.controls.find((control) => control.id === 'prevSnapshot')
  assert.equal(prev.disabled, true)
  assert.equal(oldest.renderer, 'plotly')
  assert.equal(oldest.spec.data[0].type === 'surface' || oldest.spec.data[0].type === 'scatter3d', true)
})

test('open interest bars keep call and put apart', () => {
  const figure = optionsFigure(docs, { chart: 'oiStrike' })
  const sides = new Set(figure.spec.data.values.map((row) => row.side))
  assert.deepEqual([...sides].sort(), ['call', 'put'])
})

test('payoff uses the stored mark', () => {
  const figure = optionsFigure(docs, { chart: 'payoff', action: { inputs: { structure: 'call', size: '1' } } })
  assert.ok(figure.spec.data.values.length > 2)
  const atm = figure.spec.data.values.find((row) => Math.abs(row.spot - 100) < 2)
  assert.ok(atm.profit < 0)
})

test('an unknown chart is rejected', () => {
  assert.throws(() => optionsFigure(docs, { chart: 'candle' }), /chart must be one of/)
})
