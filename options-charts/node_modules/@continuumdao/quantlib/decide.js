/*
 * Decisions a plugin can make from one stored snapshot.
 * The snapshot is the document written by the options store. No venue is fetched.
 */

import { binomial } from './binomial.js'
import { baroneAdesiWhaley } from './baroneAdesiWhaley.js'
import {
  black76,
  blackScholesMerton,
  dividendForForward,
  impliedVolBlack76,
  yearFraction,
} from './black.js'
import { fitHeston, hestonPrice } from './heston.js'
import { optionSmile } from './smile.js'
import { fitSviByExpiry, sviVolatility } from './svi.js'

function sviMap(tickers, now) {
  const fits = new Map()
  for (const slice of fitSviByExpiry(tickers, { now })) {
    fits.set(slice.expiry == null ? 'none' : String(slice.expiry), slice)
  }
  return fits
}

export const OPTION_MODELS = Object.freeze([
  'black76',
  'black-scholes',
  'binomial',
  'barone-adesi-whaley',
  'heston',
  'svi',
])

const MODELS = new Set(OPTION_MODELS)

function num(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function requireModel(model) {
  if (!MODELS.has(model)) {
    throw new Error('model must be black76, black-scholes, binomial, barone-adesi-whaley, heston, or svi.')
  }
}

/** cheap when the model is above the ask, rich when it is below the bid. */
export function quoteSide(model, bid, ask) {
  if (model == null || bid == null || ask == null) return null
  if (model > ask) return 'cheap'
  if (model < bid) return 'rich'
  return 'inside'
}

function contractOf(ticker, snapshot, rate) {
  const spot = num(ticker.index) ?? num(snapshot?.spot)
  const forward = num(ticker.forward) ?? spot
  const strike = num(ticker.strike)
  const expiry = num(ticker.expiry)
  const time = num(ticker.time) ?? (expiry != null && snapshot?.ts != null ? yearFraction(snapshot.ts, expiry) : null)
  const type = ticker.type === 'call' || ticker.type === 'put' ? ticker.type : null
  if (!(spot > 0) || !(forward > 0) || !(strike > 0) || !(time > 0) || !type) return null
  return {
    type,
    spot,
    strike,
    forward,
    time,
    rate,
    dividend: dividendForForward(spot, forward, time, rate),
  }
}

/** Venue IV when the ticker has one, otherwise IV inverted from the mark. */
export function attachImpliedVol(ticker, snapshot, rate = 0) {
  const base = contractOf(ticker, snapshot, rate)
  const ivVenue = num(ticker.iv)
  let ivMark = null
  let ivReason = null
  if (!base) ivReason = 'missing contract'
  else if (num(ticker.mark) == null) ivReason = 'no mark'
  else {
    const solved = impliedVolBlack76({
      type: base.type,
      strike: base.strike,
      forward: base.forward,
      price: Number(ticker.mark),
      time: base.time,
      rate,
    })
    ivMark = solved.iv
    ivReason = solved.reason
  }
  const iv = ivVenue != null && ivVenue > 0 ? ivVenue : ivMark
  return { ...ticker, iv, ivVenue, ivMark, ivReason }
}

function greeksOf(priced) {
  if (!priced || typeof priced !== 'object') return null
  return {
    delta: priced.delta ?? null,
    gamma: priced.gamma ?? null,
    vega: priced.vega ?? null,
    theta: priced.theta ?? null,
    rho: priced.rho ?? null,
  }
}

function priceModel(model, base, vol, fit) {
  if (model === 'heston') {
    if (!fit?.heston) return { price: null, greeks: null, reason: fit?.reason ?? 'heston fit refused' }
    const priced = hestonPrice({ ...base, ...fit.heston })
    return { price: priced.price, greeks: greeksOf(priced), reason: null }
  }
  if (model === 'svi') {
    if (!fit?.svi) return { price: null, greeks: null, reason: fit?.reason ?? 'thin smile', modelVol: null }
    const modelVol = sviVolatility({
      strike: base.strike,
      forward: fit.svi.forward,
      time: fit.svi.time,
      ...fit.svi,
    })
    const priced = black76({
      type: base.type,
      strike: base.strike,
      forward: base.forward,
      vol: modelVol,
      time: base.time,
      rate: base.rate,
    })
    return { price: priced.price, greeks: greeksOf(priced), reason: null, modelVol }
  }
  if (!(vol > 0)) return { price: null, greeks: null, reason: 'no vol' }
  if (model === 'black76') {
    const priced = black76({ type: base.type, strike: base.strike, forward: base.forward, vol, time: base.time, rate: base.rate })
    return { price: priced.price, greeks: greeksOf(priced), reason: null }
  }
  if (model === 'black-scholes') {
    const priced = blackScholesMerton({ ...base, vol })
    return { price: priced.price, greeks: greeksOf(priced), reason: null }
  }
  if (model === 'binomial') {
    const priced = binomial({ ...base, vol, exercise: 'european', tree: 'crr', steps: 128 })
    return { price: priced.price, greeks: greeksOf(priced), reason: null }
  }
  const priced = baroneAdesiWhaley({ ...base, vol })
  return { price: priced.price, greeks: greeksOf(priced), reason: null }
}

/**
 * Price one contract. heston is a fitHeston parameter object.
 * svi is the parameter object from fitSvi.
 */
export function priceOption(input) {
  requireModel(input.model)
  const rate = input.rate ?? 0
  const spot = num(input.spot ?? input.index)
  const forward = num(input.forward) ?? spot
  const strike = num(input.strike)
  const time = num(input.time)
  const type = input.type === 'call' || input.type === 'put' ? input.type : null
  if (!(spot > 0) || !(forward > 0) || !(strike > 0) || !(time > 0) || !type) {
    return { price: null, greeks: null, reason: 'missing contract' }
  }
  const base = {
    type,
    spot,
    strike,
    forward,
    time,
    rate,
    dividend: input.dividend == null ? dividendForForward(spot, forward, time, rate) : Number(input.dividend),
  }
  const fit = input.model === 'svi'
    ? { svi: input.svi ?? null, reason: input.svi ? null : 'thin smile' }
    : { heston: input.heston ?? null, reason: input.reason ?? (input.heston ? null : 'heston fit refused') }
  return priceModel(input.model, base, num(input.vol), fit)
}

function expiryKey(ticker) {
  const expiry = num(ticker.expiry)
  return expiry == null ? 'none' : String(expiry)
}

function selectTickers(tickers, query) {
  return tickers.filter((ticker) => {
    if (query.strike != null && num(ticker.strike) !== Number(query.strike)) return false
    if (query.expiry != null && num(ticker.expiry) !== Number(query.expiry)) return false
    if (query.type && ticker.type !== query.type) return false
    if (query.strikeMin != null && !(num(ticker.strike) >= query.strikeMin)) return false
    if (query.strikeMax != null && !(num(ticker.strike) <= query.strikeMax)) return false
    if (query.expiryMin != null && !(num(ticker.expiry) >= query.expiryMin)) return false
    if (query.expiryMax != null && !(num(ticker.expiry) <= query.expiryMax)) return false
    const abs = Math.abs(num(ticker.delta) ?? NaN)
    if (query.minDelta != null && !(abs >= query.minDelta)) return false
    if (query.maxDelta != null && !(abs <= query.maxDelta)) return false
    return true
  })
}

function withVols(snapshot, rate) {
  return (snapshot?.tickers ?? []).map((ticker) => attachImpliedVol(ticker, snapshot, rate))
}

function hestonQuotes(tickers) {
  return tickers.filter((ticker) => num(ticker.iv) > 0 && num(ticker.strike) > 0 && num(ticker.time ?? ticker.expiry) > 0)
}

/**
 * Attach implied vols and fit Heston and SVI once.
 * priceSnapshot, impliedVols, snapshotSmile, assessContract, and assessRange accept this value
 * and do not fit again. A liquidity floor on the smile still refits that filtered slice.
 */
export function prepareSnapshot(snapshot, options = {}) {
  if (snapshot?.prepared === true) {
    if (options.rate != null && options.rate !== snapshot.rate) throw new Error('prepared snapshot rate does not match.')
    return snapshot
  }
  const rate = options.rate ?? 0
  const tickers = withVols(snapshot, rate)
  const now = snapshot?.ts ?? null
  return {
    prepared: true,
    snapshot,
    rate,
    tickers,
    fit: fitHeston(hestonQuotes(tickers), { now, rate }),
    sviByExpiry: sviMap(tickers, now),
  }
}

function preparedOf(snapshot, options) {
  if (snapshot?.prepared !== true) return null
  if (options.rate != null && options.rate !== snapshot.rate) throw new Error('prepared snapshot rate does not match.')
  return snapshot
}

function header(snapshot, fit, model) {
  return {
    venue: snapshot?.venue ?? null,
    underlying: snapshot?.underlying ?? null,
    ts: snapshot?.ts ?? null,
    engine: fit?.engine ?? null,
    singleExpiry: fit?.singleExpiry ?? null,
    hestonReason: fit?.reason ?? null,
    model,
  }
}

function rowResult(ticker, model, fit, sviByExpiry, rate, snapshot) {
  const base = contractOf(ticker, snapshot, rate)
  const slice = model === 'svi' ? sviByExpiry.get(expiryKey(ticker)) : fit
  if (!base) {
    return {
      instrumentName: ticker.instrumentName ?? null,
      type: ticker.type ?? null,
      strike: num(ticker.strike),
      expiry: num(ticker.expiry),
      modelPrice: null,
      side: null,
      reason: 'missing contract',
      ivVenue: ticker.ivVenue ?? null,
      ivMark: ticker.ivMark ?? null,
      venue: { bid: num(ticker.bid), ask: num(ticker.ask), mark: num(ticker.mark) },
    }
  }
  const priced = priceModel(model, base, num(ticker.iv), slice)
  return {
    instrumentName: ticker.instrumentName ?? null,
    type: base.type,
    strike: base.strike,
    expiry: num(ticker.expiry),
    modelPrice: priced.price,
    greeks: priced.greeks,
    side: quoteSide(priced.price, num(ticker.bid), num(ticker.ask)),
    reason: priced.reason,
    ivVenue: ticker.ivVenue ?? null,
    ivMark: ticker.ivMark ?? null,
    iv: num(ticker.iv),
    ...(model === 'svi' ? { modelVol: priced.modelVol ?? null } : {}),
    venue: {
      bid: num(ticker.bid),
      ask: num(ticker.ask),
      mark: num(ticker.mark),
      delta: num(ticker.delta),
    },
  }
}

/**
 * Price every selected ticker on a snapshot.
 * Filters are strike, expiry, type, strikeMin, strikeMax, expiryMin, expiryMax, minDelta, and maxDelta.
 */
export function priceSnapshot(snapshot, options = {}) {
  requireModel(options.model)
  const prepared = preparedOf(snapshot, options)
  const rate = prepared ? prepared.rate : (options.rate ?? 0)
  const source = prepared ? prepared.snapshot : snapshot
  const tickers = prepared ? prepared.tickers : withVols(snapshot, rate)
  const fit = prepared ? prepared.fit : fitHeston(hestonQuotes(tickers), { now: source?.ts ?? null, rate })
  const sviByExpiry = prepared
    ? prepared.sviByExpiry
    : (options.model === 'svi' ? sviMap(tickers, source?.ts ?? null) : new Map())
  const rows = selectTickers(tickers, options).map((ticker) => rowResult(ticker, options.model, fit, sviByExpiry, rate, source))
  return { ...header(source, fit, options.model), rows }
}

/** Venue IV and mark IV for the selected tickers. */
export function impliedVols(snapshot, options = {}) {
  const prepared = preparedOf(snapshot, options)
  const rate = prepared ? prepared.rate : (options.rate ?? 0)
  const source = prepared ? prepared.snapshot : snapshot
  const tickers = prepared ? prepared.tickers : withVols(snapshot, rate)
  const rows = selectTickers(tickers, options).map((ticker) => ({
    instrumentName: ticker.instrumentName ?? null,
    type: ticker.type ?? null,
    strike: num(ticker.strike),
    expiry: num(ticker.expiry),
    ivVenue: ticker.ivVenue ?? null,
    ivMark: ticker.ivMark ?? null,
    reason: ticker.ivVenue > 0 ? null : ticker.ivReason,
  }))
  return {
    venue: source?.venue ?? null,
    underlying: source?.underlying ?? null,
    ts: source?.ts ?? null,
    rows,
  }
}

/** Smile, smirk, and a per-expiry SVI fit. quoteStrikes reads the curve off the listed strikes. */
export function snapshotSmile(snapshot, options = {}) {
  const prepared = preparedOf(snapshot, options)
  const source = prepared ? prepared.snapshot : snapshot
  const rate = prepared ? prepared.rate : (options.rate ?? 0)
  const tickers = prepared ? prepared.tickers : withVols(snapshot, rate)
  const expiry = options.expiry == null ? null : Number(options.expiry)
  const rows = tickers.filter((ticker) => expiry == null || num(ticker.expiry) === expiry)
  const floor = options.minOpenInterest != null || options.minVolume != null
  const smile = optionSmile(rows, {
    weight: options.weight ?? 'none',
    minOpenInterest: options.minOpenInterest,
    minVolume: options.minVolume,
    now: source?.ts ?? null,
    quoteStrikes: options.quoteStrikes,
    sviByExpiry: prepared && !floor ? prepared.sviByExpiry : null,
  })
  return {
    venue: source?.venue ?? null,
    underlying: source?.underlying ?? null,
    ts: source?.ts ?? null,
    ...smile,
  }
}

/** One contract. strike, expiry, and type are required. */
export function assessContract(snapshot, options = {}) {
  if (options.strike == null || options.expiry == null || !options.type) {
    throw new Error('strike, expiry, and type are required.')
  }
  const priced = priceSnapshot(snapshot, options)
  const row = priced.rows[0] ?? null
  if (!row) throw new Error('no contract')
  const { rows, ...rest } = priced
  return { ...rest, row }
}

/** A strike span, an expiry span, or a delta band, with counts of cheap, rich, and inside. */
export function assessRange(snapshot, options = {}) {
  const priced = priceSnapshot(snapshot, options)
  const counts = { cheap: 0, rich: 0, inside: 0, skipped: 0 }
  for (const row of priced.rows) {
    if (row.side === 'cheap' || row.side === 'rich' || row.side === 'inside') counts[row.side] += 1
    else counts.skipped += 1
  }
  return { ...priced, counts }
}
