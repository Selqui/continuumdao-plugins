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

test('a surface keeps each expiry curve separate', () => {
  const chain = book(now, near, [
    ticker(far, 'put', 80, 0.5, 1),
    ticker(far, 'call', 120, 0.35, 1),
  ])
  const figure = optionsFigure([chain], { chart: 'surface' })
  const trace = figure.spec.data[0]
  assert.equal(trace.type, 'scatter3d')
  const breaks = trace.x.filter((value, index) => value == null && trace.y[index] == null && trace.z[index] == null)
  assert.equal(breaks.length, 1)
  assert.equal(trace.x.filter((value) => value == null).length, 1)
})

test('a smile uses the out of the money contract at each strike', () => {
  const chain = book(now, near, [
    ticker(near, 'call', 80, 0.9, 1),
    ticker(near, 'put', 120, 0.8, 1),
  ])
  const figure = optionsFigure([chain], { chart: 'smile' })
  const marks = figure.spec.data.values.filter((row) => row.series === 'mark')
  assert.deepEqual(marks.map((row) => [row.strike, row.iv]), [[80, 0.4], [100, 0.2], [120, 0.3]])
})

test('a smile skips a zero bid or ask vol', () => {
  const empty = book(now, near)
  empty.tickers.push({ ...ticker(near, 'call', 160, 0.35, 1), bidIv: 0, askIv: 0 })
  const figure = optionsFigure([empty], { chart: 'smile' })
  const rows = figure.spec.data.values.filter((row) => row.strike === 160)
  assert.deepEqual(rows.map((row) => row.series), ['mark'])
})

test('a smile is a line of implied vol and can step expiry', () => {
  const first = optionsFigure(docs, { chart: 'smile' })
  assert.equal(first.renderer, 'vega-lite')
  assert.equal(first.spec.mark, 'line')
  assert.ok(first.spec.data.values.some((row) => row.series === 'mark' && row.iv === 0.2))
  assert.equal(first.spec.encoding.y.field, 'iv')
  assert.match(first.title, /^Smile · ETH · 14 Nov 2023 23:13 · exp 4 Dec 2023 22:13$/)
  assert.equal(first.venue, 'derive')
  const other = optionsFigure(docs.map((row) => ({ ...row, venue: 'deribit' })), { chart: 'smile' })
  assert.equal(other.venue, 'deribit')
  assert.equal(first.title.length <= 80, true)
  const term = optionsFigure(docs, { chart: 'term', underlying: 'eth' })
  assert.match(term.title, /^ATM term · ETH · 14 Nov 2023 23:13$/)
  const history = optionsFigure(docs, { chart: 'smile3d', underlying: 'ETH' })
  assert.match(history.title, /^Smile history · ETH · exp /)
  const byExpiry = optionsFigure(docs, { chart: 'oiExpiry' })
  assert.match(byExpiry.title, /^Open interest by expiry · ETH · /)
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
  const atm = figure.spec.data.values.find((row) => Math.abs(row.spot - 100) < 2 && String(row.series).startsWith('loss'))
  assert.ok(atm.profit < 0)
  assert.match(figure.title, /^Payoff · ETH · Call · 1× 100 call · exp 4 Dec 2023 22:13/)
  assert.equal(figure.legs[0].side, 'Buy')
  assert.equal(figure.legs[0].type, 'Call')
  assert.equal(figure.legs[0].strike, '100')
  assert.equal(figure.legs[0].ratio, '1')
  assert.equal(figure.legs[0].product, 'ETH option')
  assert.equal(figure.legs[0].mark, '2')
  assert.equal(figure.legs[0].expiryYmd, '20231204')
  assert.match(figure.controls.find((control) => control.id === 'legs').value, /^call 20231204 100 1$/)
  assert.equal(figure.choices.expiries.length, 2)
  assert.deepEqual(figure.choices.strikes['20231204'], ['80', '100', '120'])
  assert.equal(figure.live.venue, 'derive')
  assert.equal(figure.live.currency, 'ETH')
  assert.equal(figure.live.expiryYmd, '20231204')
  assert.match(figure.caption, /Mark 2/)
  const straddle = optionsFigure(docs, { chart: 'payoff', action: { inputs: { structure: 'straddle', size: '2' } } })
  assert.match(straddle.title, /^Payoff · ETH · Straddle · 2× 100 call, 2× 100 put/)
  assert.deepEqual(straddle.legs.map((leg) => `${leg.side} ${leg.ratio} ${leg.strike} ${leg.type}`), ['Buy 2 100 Call', 'Buy 2 100 Put'])
  const again = optionsFigure(docs, {
    chart: 'payoff',
    action: { inputs: { structure: 'straddle', size: '2', legs: straddle.controls.find((control) => control.id === 'legs').value } },
  })
  assert.deepEqual(again.legs.map((leg) => `${leg.side} ${leg.ratio} ${leg.strike} ${leg.type}`), ['Buy 2 100 Call', 'Buy 2 100 Put'])
  const custom = optionsFigure(docs, { chart: 'payoff', action: { inputs: { structure: 'custom', legs: 'call 100 -1' } } })
  assert.match(custom.title, /Custom · -1× 100 call/)
  assert.equal(custom.legs[0].side, 'Sell')
  assert.equal(custom.legs[0].ratio, '1')
  const mixed = optionsFigure(docs, { chart: 'payoff', action: { inputs: { structure: 'custom', legs: 'call 20231204 100 -1, call 20240103 100 1' } } })
  assert.equal(mixed.legs[0].expiryYmd, '20231204')
  assert.equal(mixed.legs[1].expiryYmd, '20240103')
  assert.equal(mixed.legs[0].side, 'Sell')
  assert.equal(mixed.legs[1].side, 'Buy')
  assert.match(mixed.title, /4 Dec/)
  assert.match(mixed.title, /3 Jan/)
  assert.match(figure.caption, /Max profit unlimited/)
  assert.match(figure.caption, /Max loss 2/)
  assert.match(figure.caption, /Break even 102/)
  assert.match(figure.caption, /Spot 100/)
  assert.match(figure.caption, /Delta 0\.5/)
  assert.ok(figure.spec.data.values.some((row) => String(row.series).startsWith('profit')))
  assert.ok(figure.spec.data.values.some((row) => row.series === 'spot'))
})

test('an unknown chart is rejected', () => {
  assert.throws(() => optionsFigure(docs, { chart: 'candle' }), /chart must be one of/)
})
