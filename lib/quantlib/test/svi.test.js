import assert from 'node:assert/strict'
import test from 'node:test'
import { fitSvi, sviParametersHold, sviTotalVariance, sviVolatility } from '../svi.js'

const known = { a: -0.0666, b: 0.229, sigma: 0.337, rho: 0.439, m: 0.193 }

test('SVI variance at the smile center matches the QuantLib case', () => {
  const forward = 123.45
  const time = 11 / 365
  const strike = forward * Math.exp(known.m)
  const variance = sviTotalVariance(known, known.m)
  assert.ok(Math.abs(variance - (known.a + known.b * known.sigma)) < 1e-12)
  const vol = sviVolatility({ ...known, strike, forward, time })
  assert.ok(Math.abs(vol * vol * time - variance) < 1e-12)
})

test('a parameter set outside the QuantLib bounds is rejected', () => {
  assert.equal(sviParametersHold({ ...known, b: 3, rho: 0.9 }), 'b(1+|rho|) must be at most 4')
  assert.equal(sviParametersHold(known), null)
})

test('a thick smile is recovered, including a strike that was not used', () => {
  const forward = 100
  const time = 0.25
  const params = { a: 0.01, b: 0.35, sigma: 0.18, rho: -0.35, m: 0.02 }
  const strikes = [70, 80, 90, 100, 110, 125, 140, 160, 190]
  const rows = strikes.map((strike) => ({
    type: strike >= forward ? 'call' : 'put',
    strike,
    forward,
    time,
    iv: sviVolatility({ ...params, strike, forward, time }),
  }))
  const fit = fitSvi(rows)
  assert.equal(fit.reason, null)
  assert.equal(sviParametersHold(fit.svi), null)
  for (const strike of [75, 100, 150, 170]) {
    const fitted = sviVolatility({ ...fit.svi, strike })
    const truth = sviVolatility({ ...params, strike, forward, time })
    assert.ok(Math.abs(fitted - truth) < 1e-3, `${strike} ${fitted} vs ${truth}`)
  }
})

test('five strikes are a thin smile', () => {
  const rows = [80, 90, 100, 110, 120].map((strike) => ({
    type: strike >= 100 ? 'call' : 'put',
    strike,
    forward: 100,
    time: 0.2,
    iv: 0.3,
  }))
  const fit = fitSvi(rows)
  assert.equal(fit.svi, null)
  assert.equal(fit.reason, 'thin smile')
})
