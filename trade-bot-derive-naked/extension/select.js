/**
 * Naked long option plus a Derive perpetual.
 * A channel or a triangle with no side is skipped. The target is not an exit.
 */

import { perpInitialMargin, perpInitialRate } from './margin.js'

export const PAPER_COLLATERAL = 1000
export const DAY_SECONDS = 86400
export const MANAGE_SECONDS = 30 * 60
export const PERP_STEP = 0.001

/** Derive option amount_step and minimum_amount. Other names stay one whole contract. */
export const OPTION_AMOUNT = Object.freeze({
  BTC: { step: 0.00001, min: 0.01 },
  ETH: { step: 0.01, min: 0.1 },
})

const DEFAULT_OPTION_AMOUNT = { step: 1, min: 1 }
export const COMPETITION_DELTA = { min: 0.1, max: 0.6 }

export const RWA_UNDERLYINGS = Object.freeze([
  'NVDA', 'US100', 'US500', 'WTI', 'ANT', 'GOLD', 'XAU',
])

export const ANALYSIS_TYPES = Object.freeze([
  'trend_structure', 'elliott_waves', 'key_levels', 'key_level_fibonacci',
  'divergence', 'range_volatility', 'bollinger_bands', 'donchian_breakout',
  'supertrend', 'ichimoku', 'z_score', 'moving_averages', 'chart_patterns',
  'momentum', 'candlestick_patterns',
])

export const ANALYSIS_PERIODS = Object.freeze({
  '1h': 3600,
  '4h': 4 * 3600,
  '1d': DAY_SECONDS,
  '1w': 7 * DAY_SECONDS,
})

const MODEL_WORDS = {
  'black-scholes': 'black-scholes',
  blackscholes: 'black-scholes',
  'black scholes': 'black-scholes',
  binomial: 'binomial',
  heston: 'heston',
}

export function num(value) {
  const n = typeof value === 'string' ? Number.parseFloat(value) : Number(value)
  return Number.isFinite(n) ? n : null
}

export function parseModel(value) {
  if (value == null || value === '') return { model: 'black-scholes' }
  const model = MODEL_WORDS[String(value).trim().toLowerCase()]
  if (!model) return { error: 'model must be Black-Scholes, Binomial, or Heston.' }
  return { model }
}

export function utcDayStart(sec) {
  const date = new Date(Number(sec) * 1000)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 1000
}

export function competitionAllows(underlying) {
  return RWA_UNDERLYINGS.includes(String(underlying || '').trim().toUpperCase())
}

export function parseUnderlyings(value) {
  const source = Array.isArray(value) ? value : [value]
  const out = []
  const seen = new Set()
  for (const item of source) {
    if (item == null) continue
    for (const part of String(item).split(/[\s,]+/)) {
      const name = part.trim().toUpperCase()
      if (!name || seen.has(name)) continue
      seen.add(name)
      out.push(name)
    }
  }
  return out
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

export function readPattern(analysis) {
  const setup = analysis && analysis.chartPatternTradeSetup
  const primary = analysis && (analysis.primaryPattern || (analysis.pattern && typeof analysis.pattern === 'object' ? analysis.pattern : null))
  return {
    name: firstString(
      setup && setup.patternName,
      analysis && analysis.patternName,
      typeof analysis?.pattern === 'string' ? analysis.pattern : '',
      primary && primary.name,
    ),
    id: firstString(setup && setup.patternId, analysis && analysis.patternId, primary && primary.id),
  }
}

export function patternFamily(analysis) {
  const pattern = readPattern(analysis)
  const id = `${pattern.id} ${pattern.name}`.toLowerCase().replace(/[\s-]+/g, '_')
  if (id.includes('symmetrical') && id.includes('triangle')) return 'triangle'
  if (id.includes('channel') || id.includes('rectangle') || /(^|_)range($|_)/.test(id)) return 'channel'
  return 'other'
}

function levelPrice(level) {
  if (typeof level === 'number') return level > 0 ? level : null
  const px = level && num(level.price)
  return px != null && px > 0 ? px : null
}

function directionalLevels(idea, analysis) {
  const setup = analysis && analysis.chartPatternTradeSetup
  const target = levelPrice(idea && idea.target) ?? num(setup && setup.targetPrice)
  const invalidation = levelPrice(idea && idea.invalidation) ?? num(setup && setup.invalidationPrice)
  const entry = levelPrice(idea && idea.entry) ?? num(setup && setup.entryPrice)
  const ideaSide = idea && idea.status === 'clear' && (idea.side === 'long' || idea.side === 'short') ? idea.side : null
  const setupSide = setup && setup.status === 'clear' && (setup.side === 'long' || setup.side === 'short') ? setup.side : null
  return { target, invalidation, entry, side: ideaSide || setupSide }
}

function protectiveLevels(side, entry, target, invalidation) {
  if (!(entry > 0)) return { target: null, invalidation: null }
  if (side === 'long') {
    return {
      invalidation: invalidation != null && invalidation < entry ? invalidation : null,
      target: target != null && target > entry ? target : null,
    }
  }
  if (side === 'short') {
    return {
      invalidation: invalidation != null && invalidation > entry ? invalidation : null,
      target: target != null && target < entry ? target : null,
    }
  }
  return { target: null, invalidation: null }
}

function explicitPhase(analysis) {
  const phase = analysis && analysis.chartPatternTradeSetup && analysis.chartPatternTradeSetup.entryPhase
  if (phase === 'inside_pattern') return 'inside'
  if (phase === 'post_breakout_retest' || phase === 'post_breakout_immediate') return 'breakout'
  return null
}

function insidePattern(analysisType, analysis, spot) {
  if (analysisType !== 'chart_patterns') return false
  const family = patternFamily(analysis)
  const phase = explicitPhase(analysis)
  if (family === 'triangle') return phase !== 'breakout'
  if (family !== 'channel') return false
  if (phase === 'breakout') return false
  return true
}

/** A directional idea becomes one long call or one long put. Inside patterns are skipped. */
export function routeStructure({ analysisType, analysis, idea, spot }) {
  const pattern = readPattern(analysis)
  const patternName = analysisType === 'chart_patterns' ? (pattern.name || pattern.id || null) : null
  const phase = explicitPhase(analysis)
  if (insidePattern(analysisType, analysis, spot) && phase !== 'breakout') {
    const levels = directionalLevels(idea, analysis)
    if (!levels.side) {
      return {
        skip: true,
        phase: phase || 'inside',
        reason: patternFamily(analysis) === 'channel'
          ? 'The channel has no directional trade idea.'
          : 'The triangle has no directional trade idea.',
        pattern: patternName,
        target: levels.target,
        invalidation: levels.invalidation,
      }
    }
  }
  const levels = directionalLevels(idea, analysis)
  if (!levels.side) {
    return {
      skip: true,
      phase,
      reason: 'No clear trade idea.',
      pattern: patternName,
      target: levels.target,
      invalidation: levels.invalidation,
    }
  }
  const entry = levels.entry > 0 ? levels.entry : (spot > 0 ? spot : null)
  const kept = protectiveLevels(levels.side, entry, levels.target, levels.invalidation)
  if (!(entry > 0) || kept.invalidation == null) {
    return {
      skip: true,
      phase,
      reason: 'The idea has no invalidation on the protective side of the entry.',
      pattern: patternName,
      side: levels.side,
      entry,
      target: kept.target,
      invalidation: null,
    }
  }
  return {
    structure: levels.side === 'long' ? 'long-call' : 'long-put',
    side: levels.side,
    slot: levels.side === 'long' ? 'call' : 'put',
    pattern: patternName,
    entry,
    target: kept.target,
    invalidation: kept.invalidation,
    phase: phase === 'breakout' ? 'breakout' : null,
  }
}

export function episodeKey({ analysisType, pattern, side }) {
  return [analysisType || '', pattern || '', side || ''].join('|')
}

export function emptyBook() {
  return {
    call: { open: null, consumedEpisode: null },
    put: { open: null, consumedEpisode: null },
    lastAnalysisOpen: null,
    lastManagedAt: null,
  }
}

/** Call and put slots. Older spread books are not reused. */
export function bookEntries(book) {
  const fresh = emptyBook()
  if (!book || typeof book !== 'object') return fresh
  if (book.call || book.put || book.lastAnalysisOpen != null || book.lastManagedAt != null) {
    fresh.call = book.call && typeof book.call === 'object' ? book.call : fresh.call
    fresh.put = book.put && typeof book.put === 'object' ? book.put : fresh.put
    fresh.lastAnalysisOpen = num(book.lastAnalysisOpen)
    fresh.lastManagedAt = num(book.lastManagedAt)
    if (!fresh.call.open) fresh.call.open = null
    if (!fresh.put.open) fresh.put.open = null
  }
  return fresh
}

export function selectExpiry(chain, nowSec, buyDeltaDays) {
  const targetDay = utcDayStart(nowSec) + buyDeltaDays * DAY_SECONDS
  const expiries = [...new Set(chain.map((row) => num(row.expiry)).filter((expiry) => expiry != null))].sort((a, b) => a - b)
  const exact = expiries.find((expiry) => utcDayStart(expiry) === targetDay)
  if (exact != null) return { expiry: exact, shifted: false }
  const next = expiries.find((expiry) => utcDayStart(expiry) > targetDay)
  if (next != null) return { expiry: next, shifted: true }
  return null
}

function strikesOf(chain, expiry, type) {
  return [...new Set(
    chain
      .filter((row) => row.type === type && num(row.expiry) === expiry && num(row.strike) > 0)
      .map((row) => num(row.strike)),
  )].sort((a, b) => a - b)
}

function contractAt(chain, expiry, type, strike) {
  return chain.find((row) => row.type === type && num(row.expiry) === expiry && num(row.strike) === strike) || null
}

/** Listed calls above the entry, nearest first. Puts below the entry, nearest first. */
function strikesPastEntry(route, chain) {
  const type = route.side === 'long' ? 'call' : 'put'
  const strikes = strikesOf(chain, route.expiry, type)
  return route.side === 'long'
    ? strikes.filter((row) => row > route.entry)
    : strikes.filter((row) => row < route.entry).reverse()
}

/** A call is still safe while the smoothed index is at or above its strike. A put, at or below. */
export function smoothedAllowsStrike(side, strike, smoothed) {
  const level = Number(strike)
  const price = Number(smoothed)
  if (!(level > 0) || !(price > 0)) return false
  return side === 'long' ? price >= level : price <= level
}

/** Nearest listed call above the entry, or put below it. `offset` 1 is the next strike further out. */
export function selectLongLeg(route, chain, offset = 0) {
  const expiry = route.expiry
  const type = route.side === 'long' ? 'call' : 'put'
  const strike = strikesPastEntry(route, chain)[offset] ?? null
  if (strike == null) return { error: route.side === 'long' ? 'No call above the entry.' : 'No put below the entry.' }
  const row = contractAt(chain, expiry, type, strike)
  if (!row) return { error: 'The long option is not listed.' }
  return {
    leg: {
      action: 'buy',
      instrumentName: row.instrumentName ?? null,
      type,
      strike,
      expiry,
      bid: num(row.bid),
      ask: num(row.ask),
      mark: num(row.mark),
      modelPrice: num(row.modelPrice),
      side: row.side ?? null,
      delta: num(row.delta),
      iv: num(row.iv),
      index: num(row.index),
      amountStep: num(row.amountStep),
      minimumAmount: num(row.minimumAmount),
      takerFeeRate: num(row.takerFeeRate),
      baseFee: num(row.baseFee),
      markPriceFeeRateCap: num(row.markPriceFeeRateCap),
    },
  }
}

/** Fraction. 0.01 is one percent. An omitted value is the one percent default. */
export function mmAllowance(mmProfit) {
  const n = Number(mmProfit)
  return Number.isFinite(n) && n >= 0 ? n : 0.01
}

/** The new mark is the average of the bid and the ask. */
export function quoteMid(leg) {
  const bid = num(leg && leg.bid)
  const ask = num(leg && leg.ask)
  if (!(bid > 0) || !(ask > 0)) return null
  return (bid + ask) / 2
}

/**
 * A buy is fair when the model is within `mmProfit` below the new mark.
 * The ask can sit above the model. A quote whose mark is further above the model is refused.
 */
export function legIsPriced(leg, mmProfit) {
  if (!leg || leg.modelPrice == null || leg.bid == null || leg.ask == null) {
    return { ok: false, reason: 'The option has no fair price or quote.' }
  }
  const mid = quoteMid(leg)
  const model = num(leg.modelPrice)
  if (mid == null || !(model > 0)) return { ok: false, reason: 'The option has no fair price or quote.' }
  if (model >= mid * (1 - mmAllowance(mmProfit))) return { ok: true }
  return { ok: false, reason: 'The buy is above the fair price.' }
}

/** The nearest listed call above the entry, or put below it, when its ask is fair. */
export function chooseLongLeg({ route, chain, mmProfit }) {
  const nearest = selectLongLeg(route, chain, 0)
  if (nearest.error) return nearest
  const priced = legIsPriced(nearest.leg, mmProfit)
  if (priced.ok) return nearest
  return { error: priced.reason }
}

export function deltaAllowed(leg, competition) {
  if (!competition) return true
  const delta = Math.abs(num(leg && leg.delta))
  return delta >= COMPETITION_DELTA.min && delta <= COMPETITION_DELTA.max
}

export function optionAmount(currency) {
  const name = String(currency || '').trim().toUpperCase()
  return OPTION_AMOUNT[name] || DEFAULT_OPTION_AMOUNT
}

export function floorToStep(value, step = PERP_STEP) {
  if (!(value > 0) || !(step > 0)) return 0
  const units = Math.floor((value / step) + 1e-9)
  return Number((units * step).toFixed(8))
}

export function ceilToStep(value, step = PERP_STEP) {
  if (!(value > 0) || !(step > 0)) return 0
  const units = Math.ceil((value / step) - 1e-9)
  return Number((units * step).toFixed(8))
}

function feeSchedule(row) {
  const rate = num(row && (row.takerFeeRate ?? row.taker_fee_rate))
  if (rate == null || rate < 0) return null
  const base = num(row.baseFee ?? row.base_fee)
  const cap = num(row.markPriceFeeRateCap ?? row.mark_price_fee_rate_cap)
  return {
    takerFeeRate: rate,
    baseFee: base > 0 ? base : 0,
    markPriceFeeRateCap: cap > 0 ? cap : 0,
  }
}

/** One taker fill. Rate times index, capped by mark times the mark cap, plus the base fee. */
export function takerFeePerUnit(row, index, mark) {
  const schedule = feeSchedule(row)
  if (!schedule) return 0
  const indexN = num(index)
  if (!(indexN > 0)) return 0
  let variable = schedule.takerFeeRate * indexN
  const markN = num(mark)
  if (schedule.markPriceFeeRateCap > 0 && markN > 0) {
    variable = Math.min(variable, markN * schedule.markPriceFeeRateCap)
  }
  return variable + schedule.baseFee
}

/**
 * Fees one hedge has to earn back.
 * An open includes the option buy. A reopen does not, because that premium fee is already paid.
 * Both include the option sale and the perpetual open and close, priced at the invalidation.
 */
export function coverageFees({
  option,
  perp,
  index,
  mark,
  invalidation,
  valueAtInvalidation,
  perpIndex,
  perpMark,
  includeBuy,
}) {
  const buy = includeBuy ? takerFeePerUnit(option, index, mark) : 0
  const sell = takerFeePerUnit(option, invalidation, valueAtInvalidation)
  return {
    optionFeePerContract: buy + sell,
    perpFeePerCoin: takerFeePerUnit(perp, perpIndex, perpMark) + takerFeePerUnit(perp, invalidation, invalidation),
  }
}

/**
 * Coin size whose profit from the touch to the invalidation covers the option loss and the fees.
 * With no fees the size is floored to the perpetual step. With fees it is raised to that step,
 * and the perpetual's own fees are taken out of the distance first.
 */
export function hedgeCoinSize({
  lossPerContract,
  contracts,
  distance,
  optionFeePerContract = 0,
  perpFeePerCoin = 0,
}) {
  const loss = lossPerContract > 0 ? lossPerContract : 0
  const optionFee = optionFeePerContract > 0 ? optionFeePerContract : 0
  const perpFee = perpFeePerCoin > 0 ? perpFeePerCoin : 0
  if ((!(loss > 0) && !(optionFee > 0)) || !(contracts > 0) || !(distance > 0)) return 0
  const room = distance - perpFee
  if (!(room > 0)) return 0
  const raw = ((loss + optionFee) * contracts) / room
  if (!(optionFee > 0) && !(perpFee > 0)) return floorToStep(raw)
  return ceilToStep(raw)
}

/**
 * Largest contract size on the venue step whose premium, plus perp margin when a hedge
 * is required, fits in the budget. A listed amountStep and minimumAmount win.
 * Without them, BTC and ETH use their known venue minimums.
 */
export function fitPackage({
  currency,
  ask,
  lossPerContract,
  distance,
  spot,
  budget,
  hedgeRequired,
  amountStep,
  minimumAmount,
  optionFeePerContract = 0,
  perpFeePerCoin = 0,
}) {
  if (!(budget > 0)) return { qty: 0, reason: 'No collateral is available.' }
  if (!(ask > 0)) return { qty: 0, reason: 'The option has no ask.' }
  if (hedgeRequired && !(distance > 0)) return { qty: 0, reason: 'The perpetual quote is already through the invalidation.' }
  const optionFee = optionFeePerContract > 0 ? optionFeePerContract : 0
  const perpFee = perpFeePerCoin > 0 ? perpFeePerCoin : 0
  const room = distance - perpFee
  if (hedgeRequired && !(lossPerContract > 0) && !(optionFee > 0)) return { qty: 0, reason: 'The hedge size is zero.' }
  if (hedgeRequired && !(room > 0)) return { qty: 0, reason: 'The perpetual fees are larger than the move to the invalidation.' }
  const listed = optionAmount(currency)
  const step = amountStep > 0 ? amountStep : listed.step
  const min = minimumAmount > 0 ? minimumAmount : listed.min
  const cashPer = (lossPerContract > 0 ? lossPerContract : 0) + optionFee
  const hedgePer = hedgeRequired ? (cashPer / room) * spot * perpInitialRate(currency) : 0
  const per = ask + hedgePer
  if (!(per > 0)) return { qty: 0, reason: 'Collateral cannot cover the option and the perpetual.' }
  let minQty = min
  if (hedgeRequired) {
    const hedgeQty = ceilToStep((PERP_STEP * room) / cashPer, step)
    if (hedgeQty > minQty) minQty = hedgeQty
  }
  let qty = floorToStep(budget / per, step)
  if (qty < minQty) qty = ceilToStep(minQty, step)

  function quote(amount) {
    if (!(amount > 0)) return null
    const premium = amount * ask
    const hedgeSize = hedgeRequired
      ? hedgeCoinSize({ lossPerContract, contracts: amount, distance, optionFeePerContract: optionFee, perpFeePerCoin: perpFee })
      : 0
    if (hedgeRequired && !(hedgeSize > 0)) return null
    const margin = hedgeSize > 0 ? perpInitialMargin(currency, hedgeSize, spot) : 0
    if (!Number.isFinite(margin)) return { error: 'The perpetual margin could not be priced.' }
    const used = premium + margin
    if (used > budget + 1e-8) return null
    return { qty: amount, premium, hedgeSize, margin, used }
  }

  let best = quote(qty)
  if (best && best.error) return { qty: 0, reason: best.error }
  if (!best) {
    while (qty > minQty + 1e-12) {
      qty = floorToStep(qty - step, step)
      if (qty < minQty) break
      best = quote(qty)
      if (best && best.error) return { qty: 0, reason: best.error }
      if (best) break
    }
  }
  if (!best) return { qty: 0, reason: 'Collateral cannot cover the option and the perpetual.' }
  for (let i = 0; i < 100000; i += 1) {
    const next = Number((best.qty + step).toFixed(8))
    const row = quote(next)
    if (!row || row.error) break
    best = row
  }
  return best
}

/** Cash value of a call or put at this index. Derive pays this at expiry. */
export function intrinsicValue(type, strike, spot) {
  const k = num(strike)
  const s = num(spot)
  if (!(k > 0) || !(s > 0)) return 0
  return Math.max(0, type === 'call' ? s - k : k - s)
}

/** A target sale accepts a bid as low as `mmProfit` below the model. */
export function closeIsFavourable(leg, mmProfit) {
  if (!leg || leg.modelPrice == null || leg.bid == null) return false
  const model = num(leg.modelPrice)
  const bid = num(leg.bid)
  if (!(model > 0) || !(bid > 0)) return false
  return bid >= model * (1 - mmAllowance(mmProfit))
}

function saleWindow(position, nowSec) {
  const opened = utcDayStart(position.openedAtSec)
  const sellDay = opened + position.sellDeltaDays * DAY_SECONDS
  const forceDay = sellDay + DAY_SECONDS
  const today = utcDayStart(nowSec)
  return { today, sellDay, forceDay }
}

export function calendarExit(position, nowSec, favourable) {
  const { today, sellDay, forceDay } = saleWindow(position, nowSec)
  if (today >= forceDay) return 'force-exit'
  if (today >= sellDay && favourable) return 'sell-delta'
  return null
}

function sellDayWaiting(position, nowSec) {
  const { today, sellDay, forceDay } = saleWindow(position, nowSec)
  return today >= sellDay && today < forceDay
}

function hitInvalidation(open, bar) {
  if (open.side === 'long') return bar.low != null && bar.low <= open.invalidation
  return bar.high != null && bar.high >= open.invalidation
}

function wentThroughStrike(open, bar) {
  if (open.side === 'long') return (bar.high != null && bar.high >= open.strike) || bar.close > open.strike
  return (bar.low != null && bar.low <= open.strike) || bar.close < open.strike
}

function closeThroughStrike(open, bar) {
  if (open.side === 'long') return bar.close > open.strike
  return bar.close < open.strike
}

function backThroughEntry(open, bar) {
  if (open.side === 'long') return bar.close < open.entry
  return bar.close > open.entry
}

/**
 * Fourier low-pass. Cycles shorter than `periodCandles` are removed and the mean is kept.
 * Returns null when the series is not longer than the cutoff.
 */
export function lowpass(values, periodCandles) {
  const period = Math.floor(Number(periodCandles))
  const samples = (values || []).map((value) => Number(value)).filter((value) => Number.isFinite(value))
  const n = samples.length
  if (!(period >= 2) || n <= period) return null
  const real = new Array(n).fill(0)
  const imag = new Array(n).fill(0)
  for (let k = 0; k < n; k += 1) {
    let sr = 0
    let si = 0
    for (let t = 0; t < n; t += 1) {
      const angle = (2 * Math.PI * k * t) / n
      sr += samples[t] * Math.cos(angle)
      si -= samples[t] * Math.sin(angle)
    }
    real[k] = sr
    imag[k] = si
  }
  const keep = n / period
  for (let k = 0; k < n; k += 1) {
    const bin = k <= n / 2 ? k : n - k
    if (bin > keep) {
      real[k] = 0
      imag[k] = 0
    }
  }
  const out = new Array(n)
  for (let t = 0; t < n; t += 1) {
    let sr = 0
    for (let k = 0; k < n; k += 1) {
      const angle = (2 * Math.PI * k * t) / n
      sr += real[k] * Math.cos(angle) - imag[k] * Math.sin(angle)
    }
    out[t] = sr / n
  }
  return out
}

/**
 * Index used for the invalidation and the target.
 * A cutoff below 4 is the last close. Four or more is the last close of a mirror-padded low-pass.
 */
export function smoothedClose(closes, periodCandles) {
  const values = (closes || []).map((value) => Number(value)).filter((value) => Number.isFinite(value) && value > 0)
  const period = Math.floor(Number(periodCandles))
  if (!(period >= 4)) return values.length ? values[values.length - 1] : null
  if (values.length <= period) return null
  const mirror = values.length > 2 ? values.slice(1, -1).reverse() : []
  const filtered = lowpass([...mirror, ...values, ...mirror], periodCandles)
  if (!filtered) return null
  return filtered[mirror.length + values.length - 1]
}

export function latestClosedBar(bars, periodSec, nowSec) {
  const closed = closedCandles(bars, periodSec, nowSec)
  return closed.length ? closed[closed.length - 1] : null
}

export function formingBar(bars, periodSec, nowSec) {
  const rows = bars || []
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const open = rows[i].timestampMs != null ? rows[i].timestampMs / 1000 : null
    if (open != null && open + periodSec > nowSec) return rows[i]
  }
  return null
}

/** A position with no stored start is one this version found already open. The clock starts now and is not extended later. */
export function stampNoSale(open, nowSec) {
  if (!open || !(nowSec > 0)) return
  if (!(num(open.noSaleFromSec) > 0)) open.noSaleFromSec = nowSec
}

export function insideNoSale(open, nowSec, noSaleCandles) {
  const start = num(open && open.noSaleFromSec)
  const candles = Math.floor(Number(noSaleCandles))
  if (!(start > 0) || !(candles >= 1) || !(nowSec > 0)) return false
  return nowSec < start + candles * MANAGE_SECONDS
}

export function targetReached(side, target, smoothed, previousBar, forming) {
  const level = Number(target)
  if (!(level > 0)) return false
  const bars = [previousBar, forming].filter(Boolean)
  if (side === 'long') {
    if (smoothed != null && smoothed >= level) return true
    return bars.some((bar) => bar.high != null && Number(bar.high) >= level)
  }
  if (smoothed != null && smoothed <= level) return true
  return bars.some((bar) => bar.low != null && Number(bar.low) <= level)
}

export function smoothedThroughStrike(side, strike, smoothed) {
  const level = Number(strike)
  if (!(smoothed > 0) || !(level > 0)) return false
  return side === 'long' ? smoothed < level : smoothed > level
}

/**
 * Sell day and expiry first, including inside the no-sale window.
 * Then a fair target, then the smoothed index through the invalidation.
 * The target uses mm-profit-target. The invalidation uses mm-profit-stop.
 * An invalidation with an unfair bid is flagged and sold on a later run once the bid is inside that allowance.
 * The first unfair quote asks for one more read. A wick through the invalidation does not sell.
 */
export function optionExit({
  open,
  nowSec,
  favourable,
  targetFavourable,
  stopFavourable,
  smoothed,
  previousBar,
  forming,
  noSaleCandles,
  retried,
}) {
  if (!open) return null
  const targetOk = targetFavourable != null ? targetFavourable : favourable
  const stopOk = stopFavourable != null ? stopFavourable : favourable
  const again = retried === true
  const timed = calendarExit(open, nowSec, targetOk)
  if (timed) return { action: 'close', reason: timed }
  if (!again && sellDayWaiting(open, nowSec) && !targetOk) return { action: 'retry', reason: 'sell-delta' }
  if (insideNoSale(open, nowSec, noSaleCandles)) return null
  if (open.pendingSale === 'invalidation') {
    if (stopOk) return { action: 'close', reason: 'invalidation' }
    if (!again) return { action: 'retry', reason: 'invalidation' }
  }
  if (smoothed == null) return null
  if (targetReached(open.side, open.target, smoothed, previousBar, forming)) {
    if (targetOk) return { action: 'close', reason: 'target' }
    if (!again) return { action: 'retry', reason: 'target' }
  }
  if (smoothedThroughStrike(open.side, open.invalidation, smoothed)) {
    if (stopOk) return { action: 'close', reason: 'invalidation' }
    if (!again) return { action: 'retry', reason: 'invalidation' }
    return { action: 'flag', reason: 'invalidation' }
  }
  return null
}

/** Remember an invalidation that could not be sold. A close is left for the caller. */
export function applyExit(open, exit) {
  if (!open || !exit) return null
  if (exit.action === 'flag') {
    open.pendingSale = exit.reason
    return null
  }
  return exit
}

/** Calendar exit only. The target and the strike are decided by optionExit. */
export function barDecision(open, _bar, nowSec, favourable) {
  if (!open) return null
  const timed = calendarExit(open, nowSec, favourable)
  if (timed) return { action: 'close', reason: timed }
  return null
}

/** Replay bars after the last check. The first invalidation or sell day ends the path. */
export function replayPath(open, bars, favourableAt) {
  const events = []
  let cursor = open
  for (const bar of bars || []) {
    const nowSec = bar.timestampMs != null ? bar.timestampMs / 1000 : null
    const favourable = typeof favourableAt === 'function' ? favourableAt(bar, cursor) : false
    const decision = barDecision(cursor, bar, nowSec, favourable)
    if (!decision) continue
    events.push({ ...decision, bar })
    if (decision.action === 'close') break
    if (decision.action === 'suspend') {
      cursor = { ...cursor, hedge: { ...(cursor.hedge || {}), size: 0, suspended: true } }
    }
    if (decision.action === 'reopen') {
      cursor = { ...cursor, hedge: { ...(cursor.hedge || {}), suspended: false } }
    }
  }
  return events
}

export function pathHitsInvalidation(route, bars) {
  const probe = {
    side: route.side,
    invalidation: route.invalidation,
    strike: Number.POSITIVE_INFINITY,
    entry: route.entry,
    sellDeltaDays: 0,
    openedAtSec: Number.POSITIVE_INFINITY,
    hedge: { suspended: false, size: 0 },
  }
  if (route.side === 'short') probe.strike = 0
  return (bars || []).some((bar) => hitInvalidation(probe, bar))
}

export function priceThroughStrike(side, strike, price) {
  if (side === 'long') return price > strike
  return price < strike
}

/** A suspended hedge stays off while price is through the strike. A close back through the entry reopens it. */
export function flatThroughOpen(open, spot) {
  const hedge = open && open.hedge
  if (!hedge || hedge.suspended || hedge.size > 0 || num(hedge.fill) > 0) return false
  return priceThroughStrike(open.side, open.strike, spot)
}

/** A short stop sits above the entry. A long stop sits below it. */
export function perpStop(direction, limit, strike) {
  const px = Number(limit)
  const stop = Number(strike)
  if (!(px > 0) || !(stop > 0)) return null
  if (direction === 'sell' && stop > px) return stop
  if (direction === 'buy' && stop < px) return stop
  return null
}

/** The exchange stop has already flattened the perpetual, and price is still through the strike. */
export function stoppedHedge(open, liveSigned, spot) {
  const hedge = open && open.hedge
  if (!hedge || hedge.suspended || !(hedge.size > 0)) return false
  if (Math.abs(Number(liveSigned) || 0) > 1e-8) return false
  return priceThroughStrike(open.side, open.strike, spot)
}

/** A candle is closed when its open plus the period is at or before the run. */
export function closedCandles(candles, periodSec, nowSec) {
  return (candles || []).filter((bar) => {
    const open = bar.timestampMs != null ? bar.timestampMs / 1000 : null
    return open != null && open + periodSec <= nowSec
  })
}

/** True when the newest closed analysis candle is newer than the one already analysed. */
export function analysisDue(candles, periodSec, nowSec, lastOpen) {
  const closed = closedCandles(candles, periodSec, nowSec)
  const newest = closed.length ? closed[closed.length - 1] : null
  const open = newest && newest.timestampMs != null ? newest.timestampMs / 1000 : null
  if (open == null) return { due: false, open: null, closed }
  if (lastOpen != null && open <= lastOpen) return { due: false, open, closed }
  return { due: true, open, closed }
}

export function barsAfter(bars, lastManagedAt) {
  if (lastManagedAt == null) {
    const last = (bars || [])[(bars || []).length - 1]
    return last ? [last] : []
  }
  return (bars || []).filter((bar) => {
    const ts = bar.timestampMs != null ? bar.timestampMs / 1000 : null
    return ts != null && ts > lastManagedAt
  })
}

/**
 * Closed candles newer than the cursor.
 * A candle still inside its period is left out, so the next run reads it once it has closed.
 */
export function managementBars(bars, lastManagedAt, periodSec, nowSec) {
  const closed = closedCandles(bars, periodSec, nowSec)
  if (lastManagedAt == null) return closed.length ? [closed[closed.length - 1]] : []
  return closed.filter((bar) => bar.timestampMs / 1000 > lastManagedAt)
}

export const REGISTRATION_WAIT_SECONDS = 60

export function registrationStep(status) {
  if (status && status.registered) return null
  if (status && status.ownerLoginFresh) {
    return {
      decision: 'register',
      tool: 'ctm_derive_build_set_session_key_multisign',
      purposeText: 'Derive: register order book key',
      waitSeconds: REGISTRATION_WAIT_SECONDS,
      reason: 'The owner login is saved. Open the registration. It allows option and perp orders. Wait 1 minute, then call this decision tool again. That call continues the analysis once the key is registered. The key lasts about 7 days.',
    }
  }
  return {
    decision: 'login',
    tool: 'ctm_derive_build_owner_login_multisign',
    purposeText: 'Derive: sign owner login',
    waitSeconds: REGISTRATION_WAIT_SECONDS,
    reason: 'This KeyGen needs a Derive key that can trade options and perps. A read-only key does not count. Open the owner login. Wait 1 minute for auto-agree and auto-broadcast, then call this decision tool again. If the login is saved, the next result registers the key.',
  }
}

function instrumentKey(row) {
  return String((row && (row.instrumentName || row.instrument_name)) || '').trim().toUpperCase()
}

export function accountBook(positions, orders) {
  const held = new Map()
  for (const row of positions || []) {
    const name = instrumentKey(row)
    const amount = num(row && row.amount)
    if (!name || amount == null || amount === 0) continue
    held.set(name, (held.get(name) || 0) + amount)
  }
  const working = new Set()
  for (const row of orders || []) {
    const name = instrumentKey(row)
    const direction = String(row && row.direction || '').trim().toLowerCase()
    if (name && (direction === 'buy' || direction === 'sell')) working.add(`${name}|${direction}`)
  }
  return { held, working }
}

/**
 * A stored option against the live account.
 * held means the long is on the account. working means a buy is still open.
 * missing means neither, so the pattern was not processed.
 * unread means the account was not loaded and the book must be left alone.
 */
export function reconcileOpen(open, book) {
  if (!open) return { status: 'flat' }
  if (!book || !book.held || !book.working) return { status: 'unread' }
  const name = String(open.leg && open.leg.instrumentName || '').trim().toUpperCase()
  if (!name) return { status: 'missing' }
  const held = book.held.get(name) || 0
  if (held > 0) return { status: 'held', qty: held }
  if (book.working.has(`${name}|buy`)) return { status: 'working' }
  return { status: 'missing' }
}

export function perpPosition(book, currency) {
  if (!book || !book.held) return 0
  return book.held.get(`${String(currency || '').trim().toUpperCase()}-PERP`) || 0
}

/** A sell reduces a long perpetual. A buy reduces a short one. A new hedge does not. */
export function perpOrderReduces(liveSigned, direction) {
  const live = Number(liveSigned) || 0
  if (direction === 'sell') return live > 0
  if (direction === 'buy') return live < 0
  return false
}

/** A new perpetual is signed before an option buy, after any option sell that frees margin. */
export function insertOpeningPerp(actions, perpAction) {
  const list = actions || []
  const index = list.findIndex((action) => {
    const legs = action && action.payload && action.payload.kind === 'derive-spread' && action.payload.legs
    return Array.isArray(legs) && legs.some((leg) => leg && leg.direction === 'buy')
  })
  if (index < 0) return [...list, perpAction]
  return [...list.slice(0, index), perpAction, ...list.slice(index)]
}

/** Desired net is long-put size minus short-call size. The order is the gap to the live perpetual. */
export function netPerpOrder(currency, callOpen, putOpen, liveSigned) {
  const call = callOpen && callOpen.hedge && callOpen.hedge.side === 'short' ? callOpen.hedge.size : 0
  const put = putOpen && putOpen.hedge && putOpen.hedge.side === 'long' ? putOpen.hedge.size : 0
  const desired = (put || 0) - (call || 0)
  const gap = desired - (liveSigned || 0)
  const size = floorToStep(Math.abs(gap))
  if (!(size > 0)) return null
  return {
    instrumentName: `${String(currency || '').trim().toUpperCase()}-PERP`,
    direction: gap > 0 ? 'buy' : 'sell',
    amount: size,
    desired,
  }
}

export function snapshotSpan(snapshots) {
  const times = (snapshots || []).map((row) => num(row && row.ts)).filter((ts) => ts != null)
  if (!times.length) return null
  return { earliest: Math.min(...times), latest: Math.max(...times) }
}

function tickerKey(ticker) {
  if (ticker && ticker.instrumentName) return String(ticker.instrumentName)
  return `${num(ticker && ticker.expiry)}|${num(ticker && ticker.strike)}|${ticker && (ticker.type || ticker.optionType) || ''}`
}

/** Every expiry stored at one timestamp is one book. The last row alone is only the nearest expiry. */
export function mergeBook(docs) {
  const rows = (docs || []).filter((row) => row && typeof row === 'object')
  if (!rows.length) return null
  const tickers = []
  const seen = new Set()
  for (const doc of rows) {
    for (const ticker of doc.tickers || []) {
      const key = tickerKey(ticker)
      if (seen.has(key)) continue
      seen.add(key)
      tickers.push(ticker)
    }
  }
  return { ...rows[rows.length - 1], tickers }
}

/** The stored book at or before tsSec. Documents that share that timestamp are merged. */
export function snapshotAt(snapshots, tsSec) {
  let foundTs = null
  for (const row of snapshots || []) {
    const ts = num(row && row.ts)
    if (ts != null && ts <= tsSec) foundTs = ts
    else if (ts != null && ts > tsSec) break
  }
  if (foundTs == null) return null
  return mergeBook((snapshots || []).filter((row) => num(row && row.ts) === foundTs))
}

/**
 * Backtest window inside the stored snapshots.
 * startDays counts back from the run. A start before the first snapshot clamps to it.
 */
export function clampBacktest(snapshots, startDays, nowSec, buyDeltaDays) {
  const span = snapshotSpan(snapshots)
  if (!span) return { error: 'Backtest needs stored Derive snapshots, and the options database is missing.' }
  const requestedStart = startDays != null ? nowSec - startDays * DAY_SECONDS : null
  if (requestedStart != null && requestedStart > span.latest) {
    return {
      error: 'The requested start is after the last stored snapshot.',
      span: { ...span, requestedStart, start: null },
    }
  }
  let start = requestedStart == null ? span.earliest : Math.max(requestedStart, span.earliest)
  const notes = []
  if (requestedStart != null && requestedStart < span.earliest) {
    notes.push('The requested start is before the first stored snapshot. The walk starts at the first snapshot.')
  }
  if (span.latest - start < buyDeltaDays * DAY_SECONDS) {
    notes.push('The stored tape is shorter than buy-delta-days. A package still open at the last snapshot stays on the final row.')
  }
  return {
    span: { earliest: span.earliest, latest: span.latest, requestedStart, start },
    spanNote: notes.join(' '),
  }
}
