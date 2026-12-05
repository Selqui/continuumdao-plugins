import assert from 'node:assert/strict'
import test from 'node:test'
import { black76 } from '../black.js'
import { sabrVolatility, fitSabr } from '../sabr.js'
import { butterflyStrikes } from '../butterfly.js'
import { checkButterfly, checkCalendar } from '../arbitrage.js'
import { fitSsvi, ssviTotalVariance, ssviPhi } from '../ssvi.js'
import { inferEvents, continuousVol, volWithEvents } from '../events.js'
import { fitMarket, makerQuote, shadeQuote, quoteOrders, profitScore, perpHedge, selectActions } from '../marketMaker.js'

test('Black-76 vanna and volga match a bump', () => {
  const base = { type: 'call', strike: 100, forward: 100, vol: 0.2, time: 1, rate: 0.01 }
  const mid = black76(base)
  const bump = 1e-4
  const volUp = black76({ ...base, vol: base.vol + bump })
  const volDown = black76({ ...base, vol: base.vol - bump })
  const volga = (volUp.vega - volDown.vega) / (2 * bump)
  const vanna = (volUp.delta - volDown.delta) / (2 * bump)
  assert.ok(Math.abs(mid.volga - volga) < 1e-3)
  assert.ok(Math.abs(mid.vanna - vanna) < 1e-3)
})

test('SABR at the money is alpha times the time correction', () => {
  const vol = sabrVolatility(100, 100, 1, 0.2, 1, -0.3, 0.4)
  const corr = 0.25 * -0.3 * 1 * 0.4 * 0.2 + (2 - 3 * 0.09) / 24 * 0.16
  assert.ok(Math.abs(vol - 0.2 * (1 + corr)) < 1e-10)
})

test('SABR fit recovers a beta-one smile', () => {
  const forward = 100
  const time = 0.5
  const rows = [80, 90, 100, 110, 120].map((strike) => ({
    strike,
    forward,
    time,
    iv: sabrVolatility(forward, strike, time, 0.25, 1, -0.4, 0.5),
  }))
  const fit = fitSabr(rows)
  assert.equal(fit.reason, null)
  assert.ok(fit.sabr.error < 0.02, fit.sabr.error)
})

test('butterfly keeps a smooth call wing and drops a crossed quote', () => {
  const forward = 100
  const time = 0.4
  const smooth = [80, 90, 100, 110, 120, 130].map((strike) => ({
    strike,
    forward,
    time,
    iv: 0.2 + 0.02 * Math.abs(Math.log(strike / forward)),
  }))
  assert.ok(butterflyStrikes(smooth).length >= 2)
  const broken = smooth.map((row) => (row.strike === 100 ? { ...row, iv: 3 } : row))
  const kept = butterflyStrikes(broken)
  assert.ok(kept.length < smooth.length)
})

test('g(k) accepts flat variance and the calendar rejects a falling variance', () => {
  const flat = checkButterfly(() => 0.04)
  assert.equal(flat.butterflyFree, true)
  const calendar = checkCalendar(() => 0.05, () => 0.04)
  assert.equal(calendar.calendarFree, false)
})

test('SSVI fit stays inside the error cap on its own surface', () => {
  const rho = -0.3
  const eta = 0.8
  const gamma = 0.4
  const slices = [0.1, 0.4].map((time) => {
    const theta = 0.04 * time
    const phi = ssviPhi(theta, eta, gamma)
    const forward = 100
    const rows = [80, 90, 100, 110, 120].map((strike) => {
      const k = Math.log(strike / forward)
      const w = ssviTotalVariance(k, theta, rho, phi)
      return { strike, forward, time, iv: Math.sqrt(w / time) }
    })
    return { time, theta, rows }
  })
  const fit = fitSsvi(slices)
  assert.equal(fit.reason, null)
  assert.ok(fit.ssvi.error < 0.02, fit.ssvi.error)
})

test('an event is the ATM variance gap and is added back onto the quote', () => {
  const events = inferEvents([
    { time: 0.1, theta: 0.01 },
    { time: 0.2, theta: 0.05 },
    { time: 0.3, theta: 0.02 },
  ])
  assert.equal(events.length, 1)
  assert.ok(events[0].variance > 0)
  const continuous = continuousVol(0.5, 0.2, events)
  assert.ok(continuous > 0)
  const restored = volWithEvents(continuous, 0.2, events)
  assert.ok(Math.abs(restored - 0.5) < 1e-12)
})

test('fitMarket quotes both sides and the perp hedge waits inside the dead-band', () => {
  const now = 1_700_000_000
  const expiry = now + 40 * 24 * 60 * 60
  const forward = 100
  const time = (expiry - now) / (365.25 * 24 * 60 * 60)
  const strikes = [
    { strike: 80, delta: -0.25, type: 'put' },
    { strike: 90, delta: -0.4, type: 'put' },
    { strike: 100, delta: 0.5, type: 'call' },
    { strike: 110, delta: 0.25, type: 'call' },
    { strike: 120, delta: 0.15, type: 'call' },
    { strike: 130, delta: 0.08, type: 'call' },
  ]
  const rows = strikes.map((row) => ({
    instrumentName: `ETH-${row.strike}-${row.type === 'call' ? 'C' : 'P'}`,
    type: row.type,
    strike: row.strike,
    expiry,
    time,
    forward,
    index: forward,
    iv: 0.3,
    delta: row.delta,
    bid: 1,
    ask: 5,
    bidIv: null,
    askIv: null,
  }))
  const second = now + 80 * 24 * 60 * 60
  const time2 = (second - now) / (365.25 * 24 * 60 * 60)
  const more = strikes.map((row) => ({
    ...rows[0],
    instrumentName: `ETH2-${row.strike}-${row.type === 'call' ? 'C' : 'P'}`,
    type: row.type,
    strike: row.strike,
    expiry: second,
    time: time2,
    delta: row.delta,
    iv: 0.3,
  }))
  const fitted = fitMarket([...rows, ...more], { now, errorCap: 0.05 })
  assert.ok(fitted.contracts.length > 0, JSON.stringify(fitted.failures))
  const orders = quoteOrders(fitted.contracts, { halfSpread: 0.5, budget: 500, amountStep: 0.1 })
  assert.ok(orders.some((order) => order.side === 'buy'))
  assert.ok(orders.some((order) => order.side === 'sell'))
  const hedge = perpHedge(
    [{ instrumentName: 'ETH-PERP', amount: '0' }],
    {},
    { currency: 'ETH', minResidual: 1, perpStep: '0.1' },
  )
  assert.equal(hedge.direction, null)
})

test('a long inventory lowers both quotes and a quiet replace is kept', () => {
  const quote = makerQuote(120, 5, 100, 140)
  assert.equal(quote.bid, 115)
  assert.equal(quote.ask, 125)
  const shaded = shadeQuote(quote.bid, quote.ask, 1, 2)
  assert.equal(shaded.bid, 113)
  assert.equal(shaded.ask, 123)
  const actions = quoteOrders([{
    instrumentName: 'ETH-C',
    fair: 120,
    volga: 0,
    vega: 1,
    venueBid: 100,
    venueAsk: 140,
  }], {
    halfSpread: 5,
    budget: 120,
    amountStep: 1,
    openOrders: [{ instrumentName: 'ETH-C', side: 'buy', limitPrice: 115, orderId: '1' }],
  })
  assert.ok(!actions.some((order) => order.kind === 'replace' && order.side === 'buy'))
})

test('a fair inside a tighter book improves one tick and a price behind the touch is replaced', () => {
  const quote = makerQuote(3.41, 1.4, 2.7, 4.6, 0.1)
  assert.equal(quote.bid, 2.8)
  assert.equal(quote.ask, 4.5)
  const inferred = makerQuote(3.41, 1.4, 2.7, 4.6)
  assert.equal(inferred.bid, 2.8)
  assert.equal(inferred.ask, 4.5)
  const actions = quoteOrders([{
    instrumentName: 'ETH-1600-C',
    fair: 3.41,
    volga: 0,
    vega: 1,
    venueBid: 2.7,
    venueAsk: 4.6,
    tick: 0.1,
  }], {
    halfSpread: 1.4,
    budget: 3.41,
    amountStep: 0.01,
    openOrders: [
      { instrumentName: 'ETH-1600-C', side: 'buy', limitPrice: 2, orderId: 'bid' },
      { instrumentName: 'ETH-1600-C', side: 'sell', limitPrice: 4.9, orderId: 'ask' },
    ],
  })
  const buy = actions.find((order) => order.side === 'buy')
  const sell = actions.find((order) => order.side === 'sell')
  assert.equal(buy.kind, 'replace')
  assert.equal(buy.limitPrice, 2.8)
  assert.match(buy.reason, /resting bid at 2 is behind the venue bid 2\.7/)
  assert.equal(sell.kind, 'replace')
  assert.equal(sell.limitPrice, 4.5)
  assert.match(sell.reason, /resting offer at 4\.9 is behind the venue offer 4\.6/)
})

test('a quote that cannot bid and offer is skipped for the next name', () => {
  assert.equal(makerQuote(1, 0.5, 2.7, 4.6, 0.1), null)
  assert.equal(makerQuote(6, 1, 2.7, 4.6, 0.1), null)
  const actions = quoteOrders([
    {
      instrumentName: 'ETH-1600-C',
      fair: 1,
      volga: 0,
      vega: 1,
      venueBid: 2.7,
      venueAsk: 4.6,
      tick: 0.1,
    },
    {
      instrumentName: 'ETH-1450-C',
      fair: 12.5,
      volga: 0,
      vega: 1,
      venueBid: 11,
      venueAsk: 14,
      tick: 0.1,
    },
  ], {
    halfSpread: 1.2,
    budget: 12.5,
    amountStep: 0.01,
    maxNames: 1,
  })
  const placed = actions.filter((order) => order.kind === 'place')
  assert.deepEqual(placed.map((order) => order.instrumentName), ['ETH-1450-C', 'ETH-1450-C'])
  assert.deepEqual(placed.map((order) => order.side), ['buy', 'sell'])
  assert.match(actions.skipped[0], /Skipped ETH-1600-C\. The bid would be at or below zero|Skipped ETH-1600-C\. A bid at fair/)
})

test('no volume is not posted and the resting order stays', () => {
  const actions = quoteOrders([{
    instrumentName: 'ETH-1600-C',
    fair: 3.41,
    volga: 0,
    vega: 1,
    gamma: 0.001,
    iv: 1.5,
    forward: 1350,
    volume: 0,
    venueBid: 2.7,
    venueAsk: 4.6,
    tick: 0.1,
  }], {
    halfSpread: 1.4,
    budget: 3.41,
    amountStep: 0.01,
    maxNames: 1,
    openOrders: [{ instrumentName: 'ETH-1600-C', side: 'buy', limitPrice: 2, orderId: 'bid' }],
  })
  assert.equal(actions.some((order) => order.kind === 'place' || order.kind === 'replace' || order.kind === 'cancel'), false)
  assert.match(actions.skipped[0], /No volume/)
  assert.match(actions.kept[0], /left in place/)
})

test('the skip note names the highest trade score and counts the rest', () => {
  const wide = { volga: 0, vega: 0, gamma: 0, venueBid: 0.01, venueAsk: 100, tick: 0.1, volume: 100 }
  const actions = quoteOrders([
    { ...wide, instrumentName: 'ETH-LOW', fair: 1, expiry: 1 },
    { ...wide, instrumentName: 'ETH-BEST', fair: 4, expiry: 1 },
    { ...wide, instrumentName: 'ETH-MID', fair: 10, expiry: 1 },
    { ...wide, instrumentName: 'ETH-FAR', fair: 20, expiry: 1 },
  ], {
    halfSpread: 1,
    budget: 0.5,
    amountStep: 0.01,
    maxNames: 1,
  })
  assert.equal(actions.some((order) => order.kind === 'place'), false)
  assert.equal(actions.skipped.length, 2)
  assert.match(actions.skipped[0], /^Skipped ETH-BEST\. Trade score/)
  assert.equal(actions.skipped[1], '3 other strikes were skipped.')
})

test('a 0.18 lot on the 1600 call does not cover the signature cost', () => {
  const score = profitScore({
    fair: 3.41,
    bid: 2.8,
    ask: 4.5,
    amount: 0.18,
    volume: 100,
    gamma: 0,
    vega: 0,
    forward: 1350,
    iv: 1.5,
  })
  assert.ok(score.value < 0)
  assert.match(score.reason, /Trade score/)
  assert.ok(score.edge * 0.18 < 0.2)
})

test('one pass signs the hedge first and defers the rest past ten', () => {
  const actions = [{ kind: 'place' }, { kind: 'hedge' }, { kind: 'cancel' }]
  for (let i = 0; i < 12; i += 1) actions.push({ kind: 'place', n: i })
  const picked = selectActions(actions, 10)
  assert.equal(picked.actions[0].kind, 'hedge')
  assert.equal(picked.actions.length, 10)
  assert.equal(picked.deferred, actions.length - 10)
})
