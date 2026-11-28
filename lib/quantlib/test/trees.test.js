import assert from 'node:assert/strict'
import test from 'node:test'
import { baroneAdesiWhaley } from '../baroneAdesiWhaley.js'
import { binomial } from '../binomial.js'
import { blackScholesMerton } from '../black.js'

const haug = { type: 'call', strike: 65, spot: 60, dividend: 0, rate: 0.08, time: 0.25, vol: 0.3 }

test('European Cox-Ross-Rubinstein and Leisen-Reimer approach the analytic price', () => {
  const analytic = blackScholesMerton(haug).price
  const crr = binomial({ ...haug, tree: 'crr', steps: 400, exercise: 'european' })
  const jr = binomial({ ...haug, tree: 'jr', steps: 400, exercise: 'european' })
  const lr = binomial({ ...haug, tree: 'lr', steps: 201, exercise: 'european' })
  assert.ok(Math.abs(crr.price - analytic) < 0.01, `crr ${crr.price}`)
  assert.ok(Math.abs(jr.price - analytic) < 0.01, `jr ${jr.price}`)
  assert.ok(Math.abs(lr.price - analytic) < 0.002, `lr ${lr.price}`)
  assert.equal(lr.steps, 201)
})

test('an American put is worth at least the European put', () => {
  const input = { type: 'put', strike: 100, spot: 100, dividend: 0.02, rate: 0.08, time: 0.5, vol: 0.25 }
  const european = binomial({ ...input, tree: 'crr', steps: 200, exercise: 'european' })
  const american = binomial({ ...input, tree: 'crr', steps: 200, exercise: 'american' })
  assert.ok(american.price >= european.price - 1e-8)
  assert.ok(american.price > european.price)
})

test('Haug Barone-Adesi-Whaley values', () => {
  const rows = [
    { type: 'call', strike: 100, spot: 90, dividend: 0.1, rate: 0.1, time: 0.1, vol: 0.15, price: 0.0206 },
    { type: 'call', strike: 100, spot: 100, dividend: 0.1, rate: 0.1, time: 0.1, vol: 0.15, price: 1.8771 },
    { type: 'call', strike: 100, spot: 110, dividend: 0.1, rate: 0.1, time: 0.1, vol: 0.15, price: 10.0089 },
    { type: 'put', strike: 100, spot: 90, dividend: 0.1, rate: 0.1, time: 0.1, vol: 0.15, price: 10 },
    { type: 'put', strike: 100, spot: 100, dividend: 0.1, rate: 0.1, time: 0.5, vol: 0.25, price: 6.8014 },
    { type: 'put', strike: 100, spot: 100, dividend: 0, rate: 0, time: 0.5, vol: 0.15, price: 4.2294 },
  ]
  for (const row of rows) {
    const priced = baroneAdesiWhaley(row)
    assert.ok(Math.abs(priced.price - row.price) < 3e-3, `${row.type} ${row.spot} got ${priced.price}`)
  }
})
