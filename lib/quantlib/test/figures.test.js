import assert from 'node:assert/strict'
import test from 'node:test'
import { optionsFigure, payoffFromTrades } from '../figures.js'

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

test('five strikes draw a Heston surface', () => {
  const chain = book(now, near, [
    ticker(near, 'put', 70, 0.55, 1),
    ticker(near, 'call', 90, 0.5, 1),
    ticker(near, 'call', 110, 0.48, 1),
  ])
  const figure = optionsFigure([chain], { chart: 'heston' })
  assert.match(figure.title, /^Heston vol · ETH · /)
  const trace = figure.spec.data[0]
  assert.equal(trace.type, 'scatter3d')
  assert.ok(trace.z.filter((value) => value > 0).length >= 2)
  const thin = optionsFigure([book(now, near)], { chart: 'heston' })
  assert.match(thin.caption, /thin smile/)
  assert.equal(thin.spec.data[0].z.filter((value) => value != null).length, 0)
})

test('a fitted slice names a failed expiry as a date', () => {
  const figure = optionsFigure(docs, { chart: 'surfaceFit', action: { inputs: { view: 'slice', expiry: String(near) } } })
  assert.match(figure.title, /^Fitted smile · ETH · /)
  assert.match(figure.caption, /4 Dec 2023 22:13: thin smile/)
  assert.match(figure.caption, /3 Jan 2024 22:13: butterfly/)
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

test('a surface steps through the same history range', () => {
  const tape = []
  for (let i = 0; i < 40; i += 1) tape.push(book(now + i * 86400, near))
  const figure = optionsFigure(tape, { chart: 'surface', action: { inputs: { skip: '1' } } })
  const skip = figure.controls.find((control) => control.id === 'skip')
  const from = figure.controls.find((control) => control.id === 'from')
  assert.equal(skip.value, '2')
  assert.equal(from.min, '2023-11-14')
  assert.match(figure.caption, /Every 2nd snapshot · 21 snapshots/)
  const next = optionsFigure(tape, {
    chart: 'surface',
    action: { button: 'nextSnapshot', inputs: { snapshot: String(now), skip: '2', from: '2023-11-14', to: from.max } },
  })
  assert.equal(next.controls.find((control) => control.id === 'snapshot').value, String(now + 2 * 86400))
  const payoff = optionsFigure(tape, { chart: 'payoff' })
  assert.equal(payoff.controls.find((control) => control.id === 'from'), undefined)
})

test('smile history keeps a long range inside the curve limit', () => {
  const tape = []
  for (let i = 0; i < 40; i += 1) tape.push(book(now + i * 86400, near))
  const figure = optionsFigure(tape, { chart: 'smile3d', action: { inputs: { skip: '1' } } })
  const trace = figure.spec.data[0]
  const curves = trace.y.filter((value) => value == null).length + 1
  assert.equal(curves <= 36, true)
  assert.match(figure.caption, /Every 2nd snapshot · 21 curves/)
  const skip = figure.controls.find((control) => control.id === 'skip')
  assert.equal(skip.value, '2')
  const outside = optionsFigure(tape, { chart: 'smile3d', action: { inputs: { from: '2024-06-01', to: '2024-06-02' } } })
  assert.equal(outside.caption, 'No snapshots in this range')
  assert.equal(outside.spec.data[0].y.length, 0)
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
  const today = new Date()
  const todayKey = `${today.getUTCFullYear()}-${String(today.getUTCMonth() + 1).padStart(2, '0')}-${String(today.getUTCDate()).padStart(2, '0')}`
  const from = history.controls.find((control) => control.id === 'from')
  const to = history.controls.find((control) => control.id === 'to')
  const skip = history.controls.find((control) => control.id === 'skip')
  assert.equal(from.value, '2023-11-14')
  assert.equal(from.min, '2023-11-14')
  assert.equal(from.max, todayKey)
  assert.equal(to.value, todayKey)
  assert.equal(skip.value, '1')
  assert.equal(history.caption, '2 curves')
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

test('open interest opens on the latest snapshot and steps by the chosen count', () => {
  const later = now + 2 * 86400
  const tape = [book(now, near), book(now + 3600, near), book(later, near)]
  const figure = optionsFigure(tape, { chart: 'oiExpiry' })
  assert.match(figure.title, /16 Nov 2023 22:13$/)
  const date = figure.controls.find((control) => control.id === 'asof')
  const step = figure.controls.find((control) => control.id === 'step')
  assert.equal(date.value, '2023-11-16')
  assert.equal(date.min, '2023-11-14')
  assert.equal(date.max, '2023-11-16')
  assert.equal(step.value, '1')
  assert.equal(figure.controls.some((control) => control.id === 'from'), false)
  assert.match(figure.controls.find((control) => control.id === 'prevSnapshot').label, /14 Nov 2023 23:13/)
  assert.equal(figure.controls.find((control) => control.id === 'nextSnapshot').disabled, true)
  assert.equal(figure.controls.length <= 12, true)
  const jumped = optionsFigure(tape, {
    chart: 'oiExpiry',
    action: { button: 'prevSnapshot', inputs: { snapshot: String(later), step: '2', asof: '2023-11-16' } },
  })
  assert.match(jumped.title, /14 Nov 2023 22:13$/)
  assert.equal(jumped.controls.find((control) => control.id === 'asof').value, '2023-11-14')
  assert.match(jumped.controls.find((control) => control.id === 'nextSnapshot').label, /16 Nov 2023 22:13/)
  const chosen = optionsFigure(tape, {
    chart: 'oiExpiry',
    action: { button: 'apply', inputs: { snapshot: String(later), step: '2', asof: '2023-11-14' } },
  })
  assert.match(chosen.title, /14 Nov 2023 23:13$/)
  const strike = optionsFigure(tape, { chart: 'oiStrike' })
  assert.equal(strike.controls.find((control) => control.id === 'asof').value, '2023-11-16')
  assert.ok(strike.controls.find((control) => control.id === 'prevExpiry'))
  assert.equal(strike.controls.length <= 12, true)
})

test('a dry-run payoff uses the premiums the orders would pay', () => {
  const figure = payoffFromTrades({
    underlying: 'eth',
    spot: 100,
    structure: 'bull-call',
    venue: 'derive',
    when: now,
    legs: [
      { type: 'call', strike: 100, expiry: near, action: 'buy', quantity: 2, premium: 3 },
      { type: 'call', strike: 120, expiry: near, action: 'sell', quantity: 2, premium: 1 },
    ],
  })
  assert.equal(figure.kind, 'continuum/figure/v1')
  assert.equal(figure.venue, 'derive')
  assert.equal(figure.live, undefined)
  assert.deepEqual(figure.controls, [])
  assert.equal(figure.legs[0].side, 'Buy')
  assert.equal(figure.legs[0].ratio, '2')
  assert.equal(figure.legs[0].mark, '3')
  assert.equal(figure.legs[1].side, 'Sell')
  assert.match(figure.title, /^Payoff · ETH · Call spread/)
  assert.ok(figure.spec.data.values.some((row) => row.profit !== 0))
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
