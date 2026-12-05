/*
 * Unsigned Derive helpers. Inputs match mapDeriveTickerRow in
 * ctm-mpc-defi src/protocols/evm/derive/reads.ts.
 * The hedge residual follows deriveBookHedgeOrder in hedgeBook.ts.
 */

import { blackScholesMerton, dividendForForward, yearFraction } from './black.js'
import { fitHeston, hestonPrice } from './heston.js'

export function num(value) {
  if (value == null || value === '') return null
  const n = typeof value === 'string' ? Number.parseFloat(value) : Number(value)
  return Number.isFinite(n) ? n : null
}

function greek(greeks, keys) {
  if (!greeks || typeof greeks !== 'object') return null
  for (const key of keys) {
    const n = num(greeks[key])
    if (n != null) return n
  }
  return null
}

function optionType(value) {
  const name = String(value ?? '').trim().toLowerCase()
  if (name === 'c' || name === 'call') return 'call'
  if (name === 'p' || name === 'put') return 'put'
  return null
}

/** One Derive ticker in the shape a later model and the store both keep. */
export function readDeriveTicker(row, now) {
  const greeks = row?.greeks ?? row?.option_pricing ?? null
  const bid = num(row?.bidPx ?? row?.bid)
  const ask = num(row?.askPx ?? row?.ask)
  const expiry = num(row?.expiry)
  const time = row?.time != null ? num(row.time) : (expiry != null && now != null ? yearFraction(now, expiry) : null)
  return {
    instrumentName: row?.instrumentName ?? null,
    type: optionType(row?.optionType ?? row?.type),
    strike: num(row?.strike),
    expiry,
    time,
    index: num(row?.indexPx ?? row?.index),
    forward: num(row?.forward),
    bid,
    ask,
    mark: num(row?.markPx ?? row?.mark),
    iv: greek(greeks, ['iv', 'i', 'mark_iv']) ?? greek(row, ['iv', 'mark_iv']),
    bidIv: greek(greeks, ['bid_iv', 'bi', 'bidIv']) ?? greek(row, ['bidIv', 'bid_iv']),
    askIv: greek(greeks, ['ask_iv', 'ai', 'askIv']) ?? greek(row, ['askIv', 'ask_iv']),
    delta: greek(greeks, ['delta', 'd', 'option_delta']) ?? greek(row, ['delta']),
    gamma: greek(greeks, ['gamma', 'g']) ?? greek(row, ['gamma']),
    theta: greek(greeks, ['theta', 't']) ?? greek(row, ['theta']),
    vega: greek(greeks, ['vega', 'v']) ?? greek(row, ['vega']),
    rho: greek(greeks, ['rho', 'r']) ?? greek(row, ['rho']),
    bidAskWidth: bid != null && num(row?.askPx ?? row?.ask) != null ? num(row?.askPx ?? row?.ask) - bid : null,
    forward: num(row?.forward ?? row?.f ?? row?.greeks?.f ?? row?.option_pricing?.f),
    volume: num(row?.volume ?? row?.stats?.v ?? row?.stats?.volume),
    openInterest: num(row?.openInterest ?? row?.stats?.oi ?? row?.stats?.open_interest),
    contractCount: num(row?.contractCount ?? row?.stats?.c ?? row?.stats?.contracts),
    bidSize: num(row?.bidSize ?? row?.B ?? row?.best_bid_amount),
    askSize: num(row?.askSize ?? row?.A ?? row?.best_ask_amount),
    tick: num(row?.tick ?? row?.tickSize ?? row?.tick_size),
  }
}

export function deriveSurface(rows, now) {
  return (rows ?? []).map((row) => readDeriveTicker(row, now)).filter((row) => row.strike != null && row.type)
}

function contract(row, rate) {
  const spot = row.index
  const forward = row.forward ?? row.index
  if (!(spot > 0) || !(row.strike > 0) || !(row.time > 0) || !row.type) return null
  return {
    type: row.type,
    spot,
    strike: row.strike,
    time: row.time,
    rate,
    dividend: dividendForForward(spot, forward, row.time, rate),
  }
}

function hestonGreeks(base, params, points) {
  const mid = hestonPrice({ ...base, ...params }, points).price
  const bump = base.spot * 1e-4
  const up = hestonPrice({ ...base, ...params, spot: base.spot + bump }, points).price
  const down = hestonPrice({ ...base, ...params, spot: base.spot - bump }, points).price
  const delta = (up - down) / (2 * bump)
  const gamma = (up - 2 * mid + down) / (bump * bump)
  const volBump = 1e-3
  const sigma = Math.sqrt(params.v0)
  const upVar = (sigma + volBump) ** 2
  const downVar = Math.max(1e-6, (sigma - volBump) ** 2)
  const scale = (next) => ({ v0: next, theta: params.theta * (next / params.v0) })
  const volUp = hestonPrice({ ...base, ...params, ...scale(upVar) }, points).price
  const volDown = hestonPrice({ ...base, ...params, ...scale(downVar) }, points).price
  return { price: mid, delta, gamma, vega: (volUp - volDown) / (2 * volBump), theta: null, rho: null }
}

function modelPrice(row, fit, rate, points) {
  const base = contract(row, rate)
  if (!base) return null
  if (fit.heston) return hestonGreeks(base, fit.heston, points)
  if (!(row.iv > 0)) return null
  return blackScholesMerton({ ...base, vol: row.iv })
}

function sideOf(model, bid, ask) {
  if (model == null || bid == null || ask == null) return null
  if (model > ask) return 'cheap'
  if (model < bid) return 'rich'
  return 'inside'
}

/**
 * Compare a model with each ticker. Heston is used when the smile gate passes.
 * side is cheap when the model is above the ask, rich when it is below the bid.
 */
export function priceDeriveChain(rows, options = {}) {
  const now = options.now ?? null
  const rate = options.rate ?? 0
  const points = options.points ?? 200
  const surface = deriveSurface(rows, now)
  const fit = fitHeston(surface, { now, rate, points: options.fitPoints ?? 80, maxIter: options.maxIter ?? 20 })
  const priced = surface.map((row) => {
    const model = modelPrice(row, fit, rate, points)
    return {
      instrumentName: row.instrumentName,
      modelPrice: model?.price ?? null,
      model,
      venue: {
        bid: row.bid,
        ask: row.ask,
        mark: row.mark,
        iv: row.iv,
        delta: row.delta,
        gamma: row.gamma,
        theta: row.theta,
        vega: row.vega,
        rho: row.rho,
      },
      side: sideOf(model?.price ?? null, row.bid, row.ask),
    }
  })
  return {
    engine: fit.engine,
    heston: fit.heston,
    singleExpiry: fit.singleExpiry,
    reason: fit.reason,
    rows: priced,
  }
}

function decimal(value) {
  if (!Number.isFinite(value)) return '0'
  const text = value.toFixed(8).replace(/\.?0+$/, '')
  return text === '-0' ? '0' : text || '0'
}

function unitsOf(value) {
  const raw = String(value).trim()
  const neg = raw.startsWith('-')
  const body = neg ? raw.slice(1) : raw
  const [whole, frac = ''] = body.split('.')
  const scale = 10n ** 18n
  const w = BigInt(whole || '0')
  const f = BigInt((frac.replace(/\D/g, '') + '000000000000000000').slice(0, 18) || '0')
  const units = w * scale + f
  return neg ? -units : units
}

function floorToStep(value, step) {
  if (!(value > 0) || !Number.isFinite(value)) return null
  const stepText = String(step ?? '').trim()
  if (!stepText || !(Number(stepText) > 0)) return decimal(value)
  const stepUnits = unitsOf(stepText)
  if (stepUnits <= 0n) return null
  const floored = (unitsOf(value.toFixed(12)) / stepUnits) * stepUnits
  if (floored <= 0n) return null
  const scale = 10n ** 18n
  const whole = floored / scale
  const frac = floored % scale
  if (frac === 0n) return whole.toString()
  return `${whole}.${frac.toString().padStart(18, '0').replace(/0+$/, '')}`
}

/**
 * Residual perp that moves net delta to targetDelta.
 * Option delta is signed amount times delta. A perp's delta is its signed size.
 * deltaSource chooses which delta map to pass in. This function does not sign.
 */
export function deriveHedgeDecision(args) {
  const currency = String(args.currency ?? '').trim().toUpperCase()
  if (!currency) throw new Error('currency is required.')
  const perpName = `${currency}-PERP`
  let optionDelta = 0
  let perpDelta = 0
  for (const row of args.positions ?? []) {
    const name = String(row.instrumentName ?? '').trim().toUpperCase()
    const amount = num(row.amount)
    if (amount == null || amount === 0) continue
    if (name === perpName) {
      perpDelta += amount
      continue
    }
    if (!name.startsWith(`${currency}-`)) continue
    const delta = num(args.deltas?.[name] ?? args.deltas?.[row.instrumentName])
    if (delta == null) throw new Error(`Missing delta for ${name}.`)
    optionDelta += amount * delta
  }
  const target = args.targetDelta == null ? 0 : Number(args.targetDelta)
  if (!Number.isFinite(target)) throw new Error('targetDelta must be a number.')
  const net = optionDelta + perpDelta
  const residual = target - net
  const min = args.minResidual != null && args.minResidual > 0 ? args.minResidual : 0
  const floored = Math.abs(residual) <= min ? null : floorToStep(Math.abs(residual), args.perpStep)
  const base = {
    currency,
    optionDelta: decimal(optionDelta),
    perpDelta: decimal(perpDelta),
    netDelta: decimal(net),
    targetDelta: decimal(target),
    instrumentName: perpName,
  }
  if (!floored) {
    return {
      ...base,
      direction: null,
      amount: null,
      message: `No hedge. Net delta ${decimal(net)} is within one step of target ${decimal(target)}.`,
    }
  }
  const direction = residual > 0 ? 'buy' : 'sell'
  return {
    ...base,
    direction,
    amount: floored,
    message: `${direction} ${floored} ${perpName} to move net delta ${decimal(net)} to ${decimal(target)}.`,
  }
}
