import assert from 'node:assert/strict'
import test from 'node:test'
import { black76 } from '../black.js'
import { fitHeston, hestonPrice } from '../heston.js'

test('Gatheral Heston put matches the QuantLib Gauss-Laguerre case', () => {
  const priced = hestonPrice({
    type: 'put',
    spot: 100,
    strike: 100,
    time: 1,
    rate: 0.05,
    dividend: 0.075,
    v0: 0.1,
    kappa: 4,
    theta: 0.05,
    sigma: 0.4,
    rho: -0.75,
  }, 8000)
  assert.ok(Math.abs(priced.price - 10.147041515497) < 2e-3, String(priced.price))
})

test('a tiny vol of vol reproduces the Black put', () => {
  const time = 0.5
  const spot = 32
  const rate = 0.1
  const dividend = 0.04
  const strike = 30
  const forward = spot * Math.exp((rate - dividend) * time)
  const black = black76({ type: 'put', strike, forward, vol: Math.sqrt(0.05), time, rate }).price
  const priced = hestonPrice({
    type: 'put',
    spot,
    strike,
    time,
    rate,
    dividend,
    v0: 0.05,
    kappa: 5,
    theta: 0.05,
    sigma: 1e-4,
    rho: 0,
  }, 3000)
  assert.ok(Math.abs(priced.price - black) < 1e-4, `${priced.price} vs ${black}`)
})

function ladder(expiryTime, ivs, extra = {}) {
  return ivs.map((iv, index) => ({
    strike: 80 + index * 10,
    forward: 100,
    time: expiryTime,
    iv,
    type: 'call',
    ...extra,
  }))
}

test('fewer than five strikes stays on Black-76', () => {
  const fit = fitHeston(ladder(0.5, [0.5, 0.48, 0.46, 0.5]))
  assert.equal(fit.engine, 'black76')
  assert.equal(fit.heston, null)
  assert.equal(fit.reason, 'thin smile')
})

test('a mark IV outside the bid and ask IV is dropped', () => {
  const quotes = ladder(0.5, [0.5, 0.48, 0.46, 0.5, 0.52]).map((row, index) => (
    index === 0 ? { ...row, iv: 0.9, bidIv: 0.4, askIv: 0.55 } : row
  ))
  const fit = fitHeston(quotes)
  assert.equal(fit.engine, 'black76')
})

test('five strikes fit Heston and one expiry is marked', () => {
  const fit = fitHeston(ladder(0.4, [0.55, 0.5, 0.46, 0.48, 0.54]), { points: 40, maxIter: 6 })
  assert.equal(fit.engine, 'heston')
  assert.equal(fit.singleExpiry, true)
  assert.equal(fit.reason, null)
  assert.ok(fit.heston.v0 > 0)
  assert.ok(fit.heston.kappa > 0)
  assert.ok(fit.heston.sigma > 0)
  assert.ok(fit.heston.rho > -1 && fit.heston.rho < 1)
})

test('two expiries are not marked singleExpiry', () => {
  const quotes = [
    ...ladder(0.3, [0.6, 0.55, 0.5, 0.52, 0.58]),
    ...ladder(0.8, [0.5, 0.46, 0.42, 0.44, 0.48]),
  ]
  const fit = fitHeston(quotes, { points: 30, maxIter: 4 })
  assert.equal(fit.engine, 'heston')
  assert.equal(fit.singleExpiry, false)
})
