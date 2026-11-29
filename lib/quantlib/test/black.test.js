import assert from 'node:assert/strict'
import test from 'node:test'
import { black76, blackScholesMerton, impliedVolBlack76, impliedVolBlackScholesMerton, yearFraction } from '../black.js'

test('Haug European call and put values', () => {
  const cases = [
    { type: 'call', strike: 65, spot: 60, dividend: 0, rate: 0.08, time: 0.25, vol: 0.3, price: 2.1334 },
    { type: 'put', strike: 95, spot: 100, dividend: 0.05, rate: 0.1, time: 0.5, vol: 0.2, price: 2.4648 },
    { type: 'put', strike: 19, spot: 19, dividend: 0.1, rate: 0.1, time: 0.75, vol: 0.28, price: 1.7011 },
    { type: 'call', strike: 19, spot: 19, dividend: 0.1, rate: 0.1, time: 0.75, vol: 0.28, price: 1.7011 },
    { type: 'call', strike: 1.6, spot: 1.56, dividend: 0.08, rate: 0.06, time: 0.5, vol: 0.12, price: 0.0291 },
    { type: 'put', strike: 70, spot: 75, dividend: 0.05, rate: 0.1, time: 0.5, vol: 0.35, price: 4.087 },
  ]
  for (const row of cases) {
    const priced = blackScholesMerton(row)
    assert.ok(Math.abs(priced.price - row.price) < 1e-4, `${row.type} ${row.strike} got ${priced.price}`)
  }
})

test('Black-76 matches Black-Scholes-Merton on the forward', () => {
  const spot = 100
  const rate = 0.05
  const dividend = 0.02
  const time = 1
  const forward = spot * Math.exp((rate - dividend) * time)
  const merton = blackScholesMerton({ type: 'call', strike: 100, spot, vol: 0.2, time, rate, dividend })
  const black = black76({ type: 'call', strike: 100, forward, vol: 0.2, time, rate })
  assert.ok(Math.abs(merton.price - black.price) < 1e-12)
})

test('call delta is near 0.6 for an at-the-money one-year option', () => {
  const priced = blackScholesMerton({ type: 'call', strike: 100, spot: 100, vol: 0.2, time: 1, rate: 0.05, dividend: 0 })
  assert.ok(priced.delta > 0.5 && priced.delta < 0.7)
  assert.ok(priced.gamma > 0)
  assert.ok(priced.vega > 0)
})

test('vega matches a vol bump', () => {
  const base = { type: 'call', strike: 100, spot: 100, vol: 0.2, time: 1, rate: 0.05, dividend: 0.01 }
  const mid = blackScholesMerton(base)
  const bump = 1e-4
  const up = blackScholesMerton({ ...base, vol: base.vol + bump })
  const down = blackScholesMerton({ ...base, vol: base.vol - bump })
  const vega = (up.price - down.price) / (2 * bump)
  assert.ok(Math.abs(mid.vega - vega) < 1e-4)
})

test('implied vol round-trips a Black-76 and a Black-Scholes premium', () => {
  const black = black76({ type: 'call', strike: 100, forward: 105, vol: 0.25, time: 0.5, rate: 0.02 })
  const solved = impliedVolBlack76({ type: 'call', strike: 100, forward: 105, price: black.price, time: 0.5, rate: 0.02 })
  assert.equal(solved.reason, null)
  assert.ok(Math.abs(solved.iv - 0.25) < 1e-6)

  const merton = blackScholesMerton({ type: 'put', strike: 100, spot: 100, vol: 0.2, time: 1, rate: 0.05, dividend: 0.01 })
  const spotVol = impliedVolBlackScholesMerton({
    type: 'put',
    strike: 100,
    spot: 100,
    price: merton.price,
    time: 1,
    rate: 0.05,
    dividend: 0.01,
  })
  assert.equal(spotVol.reason, null)
  assert.ok(Math.abs(spotVol.iv - 0.2) < 1e-6)
})

test('implied vol rejects a premium below intrinsic', () => {
  const solved = impliedVolBlack76({ type: 'call', strike: 90, forward: 100, price: 1, time: 1, rate: 0 })
  assert.equal(solved.iv, null)
  assert.equal(solved.reason, 'price below intrinsic')
})

test('year fraction uses a 365.25 day year', () => {
  assert.ok(Math.abs(yearFraction(0, YEAR()) - 1) < 1e-12)
})

function YEAR() {
  return 365.25 * 24 * 60 * 60
}
