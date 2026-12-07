/*
 * European and American binomial trees.
 * QuantLib: ql/methods/lattices/binomialtree.hpp, binomialtree.cpp,
 * ql/pricingengines/vanilla/binomialengine.hpp,
 * ql/math/distributions/binomialdistribution.hpp (Peizer-Pratt).
 */

function typeSign(type) {
  const name = String(type ?? '').toLowerCase()
  if (name === 'call' || name === 'c') return 1
  if (name === 'put' || name === 'p') return -1
  throw new Error('type must be call or put.')
}

function payoff(sign, spot, strike) {
  return Math.max(sign * (spot - strike), 0)
}

function peizerPratt(z, n) {
  if (n % 2 !== 1) throw new Error('Leisen-Reimer steps must be odd.')
  const denom = n + 1 / 3 + 0.1 / (n + 1)
  const result = Math.exp(-(z / denom) * (z / denom) * (n + 1 / 6))
  const root = Math.sqrt(Math.max(0, 1 - result))
  if (z > 0) return 0.5 * (1 + root)
  return 0.5 * result / (1 + root)
}

function treeParams(kind, { spot, strike, vol, time, rate, dividend, steps }) {
  const n0 = Math.max(2, Math.trunc(steps))
  const n = kind === 'lr' ? (n0 % 2 === 1 ? n0 : n0 + 1) : n0
  const dt = time / n
  const drift = (rate - dividend - 0.5 * vol * vol) * dt
  const dx = vol * Math.sqrt(dt)
  if (kind === 'crr') {
    if (!(dx > 0)) throw new Error('Cox-Ross-Rubinstein needs a positive volatility.')
    const pu = 0.5 + 0.5 * drift / dx
    if (pu < 0 || pu > 1) throw new Error('Cox-Ross-Rubinstein probability left [0, 1]. Use more steps.')
    return {
      n,
      dt,
      pu,
      pd: 1 - pu,
      spotAt(i, j) {
        return spot * Math.exp((2 * j - i) * dx)
      },
    }
  }
  if (kind === 'jr') {
    return {
      n,
      dt,
      pu: 0.5,
      pd: 0.5,
      spotAt(i, j) {
        return spot * Math.exp(i * drift + (2 * j - i) * dx)
      },
    }
  }
  if (kind === 'lr') {
    const variance = vol * vol * time
    const width = Math.sqrt(variance)
    const ermqdt = Math.exp(drift + 0.5 * variance / n)
    const d2 = (Math.log(spot / strike) + drift * n) / width
    const pu = peizerPratt(d2, n)
    const pdash = peizerPratt(d2 + width, n)
    if (!(pu > 0 && pu < 1)) throw new Error('Leisen-Reimer probability left (0, 1).')
    const up = ermqdt * pdash / pu
    const down = (ermqdt - pu * up) / (1 - pu)
    if (!(up > 0) || !(down > 0)) throw new Error('Leisen-Reimer factors must be positive.')
    return {
      n,
      dt,
      pu,
      pd: 1 - pu,
      spotAt(i, j) {
        return spot * down ** (i - j) * up ** j
      },
    }
  }
  throw new Error('tree must be crr, jr, or lr.')
}

function greeksFromNodes(layers, value, deltaSpot, gammaSpot, rate, dividend, vol, time) {
  const theta = time > 0
    ? -(
      (-rate * time) * value
      + (rate - dividend) * time * deltaSpot * layers.spot
      + 0.5 * vol * vol * time * layers.spot * layers.spot * gammaSpot
    ) / time
    : 0
  return { price: value, delta: deltaSpot, gamma: gammaSpot, theta }
}

/**
 * Binomial price. exercise is european or american.
 * tree is crr, jr, or lr. steps is at least 2. Leisen-Reimer uses the next odd count.
 */
export function binomial(input) {
  const sign = typeSign(input.type)
  const strike = Number(input.strike)
  const spot = Number(input.spot)
  const vol = Number(input.vol)
  const time = Number(input.time)
  const rate = input.rate == null ? 0 : Number(input.rate)
  const dividend = input.dividend == null ? 0 : Number(input.dividend)
  const exercise = String(input.exercise ?? 'european').toLowerCase()
  const tree = String(input.tree ?? 'crr').toLowerCase()
  const steps = input.steps == null ? 128 : Number(input.steps)
  if (!(strike > 0)) throw new Error('strike must be positive.')
  if (!(spot > 0)) throw new Error('spot must be positive.')
  if (!(vol >= 0)) throw new Error('vol must be non-negative.')
  if (!(time > 0)) throw new Error('time must be positive.')
  if (!Number.isInteger(steps) || steps < 2) throw new Error('steps must be an integer of at least 2.')
  if (exercise !== 'european' && exercise !== 'american') throw new Error('exercise must be european or american.')

  const params = treeParams(tree, { spot, strike, vol, time, rate, dividend, steps })
  const df = Math.exp(-rate * params.dt)
  const american = exercise === 'american'
  let values = new Array(params.n + 1)
  for (let j = 0; j <= params.n; j += 1) {
    values[j] = payoff(sign, params.spotAt(params.n, j), strike)
  }
  let step1 = null
  let step2 = null
  for (let i = params.n - 1; i >= 0; i -= 1) {
    const next = values
    values = new Array(i + 1)
    for (let j = 0; j <= i; j += 1) {
      let held = df * (params.pd * next[j] + params.pu * next[j + 1])
      if (american) {
        const exerciseValue = payoff(sign, params.spotAt(i, j), strike)
        if (exerciseValue > held) held = exerciseValue
      }
      values[j] = held
    }
    if (i === 2) step2 = values.slice()
    if (i === 1) step1 = values.slice()
  }
  const price = values[0]
  const s1u = params.spotAt(1, 1)
  const s1d = params.spotAt(1, 0)
  const delta = s1u > s1d ? (step1[1] - step1[0]) / (s1u - s1d) : null
  let gamma = null
  if (step2) {
    const s2u = params.spotAt(2, 2)
    const s2m = params.spotAt(2, 1)
    const s2d = params.spotAt(2, 0)
    if (s2u > s2m && s2m > s2d) {
      const deltaUp = (step2[2] - step2[1]) / (s2u - s2m)
      const deltaDown = (step2[1] - step2[0]) / (s2m - s2d)
      gamma = (deltaUp - deltaDown) / ((s2u - s2d) / 2)
    }
  }
  const theta = delta == null || gamma == null
    ? null
    : greeksFromNodes({ spot }, price, delta, gamma, rate, dividend, vol, time).theta
  return { price, delta, gamma, theta, steps: params.n, tree, exercise }
}
