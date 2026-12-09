/*
 * Pure spread selection for trade-bot-derive-analysis-options.
 * Strike choice, richness, collateral, the exit calendar, and the directional hedge live here.
 * This file does not read the network or the options database.
 */

import { perpInitialMargin, perpInitialRate } from './margin.js'

export const PAPER_COLLATERAL = 1000
export const DAY_SECONDS = 86400
export const COMPETITION_DELTA = { min: 0.1, max: 0.6 }

export const RWA_UNDERLYINGS = Object.freeze([
  'NVDA',
  'US100',
  'US500',
  'WTI',
  'ANT',
  'GOLD',
  'XAU',
])

export const ANALYSIS_PERIODS = Object.freeze(['1h', '4h', '1d', '1w'])
export const MANAGE_SECONDS = 1800
export const PERP_STEP = 0.001

export const OPTION_AMOUNT = Object.freeze({
  BTC: { step: 0.00001, min: 0.01 },
  ETH: { step: 0.01, min: 0.1 },
})
const DEFAULT_OPTION_AMOUNT = { step: 1, min: 1 }

export const ANALYSIS_TYPES = Object.freeze([
  'trend_structure',
  'elliott_waves',
  'key_levels',
  'key_level_fibonacci',
  'divergence',
  'range_volatility',
  'bollinger_bands',
  'donchian_breakout',
  'supertrend',
  'ichimoku',
  'z_score',
  'moving_averages',
  'chart_patterns',
  'momentum',
  'candlestick_patterns',
])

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

/** A missing value is 100. `50` and `50%` are the same. */
export function parseTargetRangePercent(value) {
  if (value == null || value === '') return { percent: 100 }
  const text = String(value).replace(/%/g, '').trim()
  if (text === '') return { percent: 100 }
  const n = Number(text)
  if (!Number.isFinite(n) || n < 0) return { error: 'targetRangePercent must be a percentage of at least 0.' }
  return { percent: n }
}

/** The option price is this share of the distance from the entry to the analysis target. */
export function optionTargetPrice(entry, target, percent) {
  const spot = num(entry)
  const goal = num(target)
  if (goal == null) return null
  if (spot == null) return goal
  const share = num(percent)
  const pct = share == null ? 100 : share
  return spot + (pct / 100) * (goal - spot)
}

export function parseModel(value) {
  if (value == null || value === '') return { model: 'black-scholes' }
  const key = String(value).trim().toLowerCase()
  const model = MODEL_WORDS[key]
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
      analysis && analysis.setup && analysis.setup.patternName,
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

function collectPrices(analysis) {
  const prices = []
  const primary = analysis && (analysis.primaryPattern || (analysis.pattern && typeof analysis.pattern === 'object' ? analysis.pattern : null))
  const lists = [analysis && analysis.keyLevels, primary && primary.keyLevels, analysis && analysis.levels]
  for (const list of lists) {
    if (!Array.isArray(list)) continue
    for (const row of list) {
      const px = num(row && row.price != null ? row.price : row)
      if (px != null && px > 0) prices.push(px)
    }
  }
  const explicitHigh = num(analysis && (analysis.rangeHigh ?? analysis.upper ?? analysis.high))
  const explicitLow = num(analysis && (analysis.rangeLow ?? analysis.lower ?? analysis.low))
  if (explicitHigh != null) prices.push(explicitHigh)
  if (explicitLow != null) prices.push(explicitLow)
  return prices
}

function channelBounds(analysis) {
  const prices = [...new Set(collectPrices(analysis).map((px) => Number(px.toFixed(8))))]
  if (prices.length < 2) return null
  const rangeHigh = Math.max(...prices)
  const rangeLow = Math.min(...prices)
  if (!(rangeHigh > rangeLow)) return null
  return { rangeHigh, rangeLow }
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

/** Keep a stop or target only when it sits on the protective side of the entry. */
function protectiveLevels(side, entry, target, invalidation) {
  if (!(entry > 0)) return { target, invalidation }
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

/** Analyzer phase. Absent when the setup does not say inside or breakout. */
function explicitPhase(analysis) {
  const phase = analysis && analysis.chartPatternTradeSetup && analysis.chartPatternTradeSetup.entryPhase
  if (phase === 'inside_pattern') return 'inside'
  if (phase === 'post_breakout_retest' || phase === 'post_breakout_immediate') return 'breakout'
  return null
}

function directionalRoute({ analysisType, analysis, idea, phase }) {
  const pattern = readPattern(analysis)
  const patternName = analysisType === 'chart_patterns' ? (pattern.name || pattern.id || null) : null
  const levels = directionalLevels(idea, analysis)
  if (!levels.side) {
    return {
      skip: true,
      phase,
      reason: 'No clear trade idea.',
      pattern: patternName,
      target: levels.target,
      invalidation: levels.invalidation,
      statedTarget: levels.target,
      statedInvalidation: levels.invalidation,
    }
  }
  const kept = protectiveLevels(levels.side, levels.entry, levels.target, levels.invalidation)
  const vertical = kept.target != null
  return {
    structure: vertical
      ? (levels.side === 'long' ? 'bull-call' : 'bear-put')
      : (levels.side === 'long' ? 'long-call' : 'long-put'),
    side: levels.side,
    pattern: patternName,
    entry: levels.entry,
    target: kept.target,
    invalidation: kept.invalidation,
    statedTarget: levels.target,
    statedInvalidation: levels.invalidation,
    rangeLow: null,
    rangeHigh: null,
    phase,
  }
}

/** Route one analysis to a structure, or a skip reason. A breakout phase closes an inside spread. */
function withStatedLevels(route, idea, analysis) {
  const levels = directionalLevels(idea, analysis)
  return {
    ...route,
    statedTarget: levels.target,
    statedInvalidation: levels.invalidation,
  }
}

export function routeStructure({ analysisType, analysis, idea, spot }) {
  const pattern = readPattern(analysis)
  const phase = explicitPhase(analysis)
  if (analysisType === 'chart_patterns' && patternFamily(analysis) === 'channel') {
    const bounds = channelBounds(analysis)
    const name = pattern.name || pattern.id
    if (!bounds) return withStatedLevels({ skip: true, phase: phase || 'inside', reason: 'Channel has no bounds.', pattern: name }, idea, analysis)
    const insideSpot = spot > bounds.rangeLow && spot < bounds.rangeHigh
    const broken = phase === 'breakout' || (phase !== 'inside' && !insideSpot)
    if (!broken) {
      return withStatedLevels({
        structure: 'iron-condor',
        side: 'neutral',
        pattern: name,
        target: null,
        invalidation: null,
        rangeLow: bounds.rangeLow,
        rangeHigh: bounds.rangeHigh,
        phase: 'inside',
      }, idea, analysis)
    }
    return directionalRoute({ analysisType, analysis, idea, phase: 'breakout' })
  }
  if (analysisType === 'chart_patterns' && patternFamily(analysis) === 'triangle') {
    const name = pattern.name || pattern.id
    if (phase === 'breakout') return directionalRoute({ analysisType, analysis, idea, phase: 'breakout' })
    return withStatedLevels({
      structure: 'straddle',
      side: 'neutral',
      pattern: name,
      target: null,
      invalidation: null,
      rangeLow: null,
      rangeHigh: null,
      allowStrangle: true,
      phase: 'inside',
    }, idea, analysis)
  }
  return directionalRoute({
    analysisType,
    analysis,
    idea,
    phase: analysisType === 'chart_patterns' ? phase : null,
  })
}

function pricesMatch(left, right) {
  if (left == null || right == null) return false
  return Number(Number(left).toFixed(6)) === Number(Number(right).toFixed(6))
}

/**
 * An opposite direction closes the open options.
 * A new pattern on the same side leaves them open. A skipped idea leaves them open.
 */
export function positionConflict(open, route) {
  if (!open || !route || route.skip) return null
  const openSide = String(open.side || '').trim().toLowerCase()
  const nextSide = String(route.side || '').trim().toLowerCase()
  if (openSide && nextSide && openSide !== nextSide) return 'The direction changed.'
  return null
}

/**
 * A same-direction idea keeps the open options.
 * A new stop or target replaces the stored one. A level the idea does not have stays.
 * The returned target is the price the spread closes through.
 */
export function sameDirectionLevels(open, route) {
  if (!open || !route || route.skip) return null
  const openSide = String(open.side || '').trim().toLowerCase()
  const nextSide = String(route.side || '').trim().toLowerCase()
  if ((openSide !== 'long' && openSide !== 'short') || openSide !== nextSide) return null
  const nextTarget = route.target != null
    ? optionTargetPrice(open.entry, route.target, open.targetRangePercent)
    : null
  const currentTarget = open.optionTarget != null ? open.optionTarget : open.target
  const target = nextTarget != null && !pricesMatch(nextTarget, currentTarget) ? nextTarget : null
  const invalidation = route.invalidation != null && !pricesMatch(route.invalidation, open.invalidation)
    ? route.invalidation
    : null
  if (target == null && invalidation == null) return null
  return { target, invalidation }
}

/** Write a same-direction stop or target onto the open options. */
export function applySameDirection(open, route) {
  const change = sameDirectionLevels(open, route)
  if (!change) return null
  if (change.invalidation != null) open.invalidation = change.invalidation
  if (change.target != null) {
    open.target = route.target
    open.optionTarget = change.target
  }
  return change
}

function instrumentKey(row) {
  return String((row && (row.instrumentName || row.instrument_name)) || '').trim().toUpperCase()
}

/** Signed size by instrument, and working orders as `NAME|buy` or `NAME|sell`. */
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

function heldAmount(book, leg) {
  return book.held.get(instrumentKey(leg)) || 0
}

function orderWorking(book, leg, direction) {
  return book.working.has(`${instrumentKey(leg)}|${direction}`)
}

/** `held` is a full qty. `partial` is a smaller position. `working` is a resting order. `flat` can be sent. */
function legCoverage(book, leg, qty, direction) {
  const amount = direction === 'sell' ? -heldAmount(book, leg) : heldAmount(book, leg)
  if (amount + 1e-9 >= qty) return 'held'
  if (amount > 1e-9) return 'partial'
  if (orderWorking(book, leg, direction)) return 'working'
  return 'flat'
}

/**
 * Buys go out first. A short goes out only after every long in the structure is a position.
 * A bull call buys the call, then sells the higher call. A bear put buys the put, then sells the lower put.
 * An iron condor buys both wings before either short. A resting order is not sent again.
 */
export function legsToOpen(legs, qty, book) {
  if (!book) return { legs: [], waiting: 'The Derive positions were not read.', complete: false }
  const rows = legs || []
  const buys = rows.filter((leg) => leg.action === 'buy')
  const sells = rows.filter((leg) => leg.action === 'sell')
  const buyState = buys.map((leg) => legCoverage(book, leg, qty, 'buy'))
  if (buyState.some((state) => state !== 'held')) {
    const ready = buys.filter((leg, index) => buyState[index] === 'flat')
    return {
      legs: ready,
      waiting: ready.length ? null : 'The long option is not a position yet.',
      complete: false,
    }
  }
  const sellState = sells.map((leg) => legCoverage(book, leg, qty, 'sell'))
  if (sellState.some((state) => state !== 'held')) {
    const ready = sells.filter((leg, index) => sellState[index] === 'flat')
    return {
      legs: ready,
      waiting: ready.length ? null : 'The short option is not a position yet.',
      complete: false,
    }
  }
  return { legs: [], waiting: null, complete: true }
}

/**
 * A close buys the shorts back before it sells the longs.
 * The long stays until every short is flat.
 */
export function legsToClose(legs, qty, book) {
  if (!book) return { legs: [], waiting: 'The Derive positions were not read.', done: false }
  const rows = legs || []
  const shortState = rows.filter((leg) => leg.action === 'sell').map((leg) => ({
    leg,
    state: legCoverage(book, leg, qty, 'sell'),
  }))
  if (shortState.some((row) => row.state === 'held' || row.state === 'partial' || row.state === 'working')) {
    const ready = shortState.filter((row) => row.state === 'held').map((row) => row.leg)
    return {
      legs: ready,
      waiting: ready.length ? null : 'The short option is not flat yet.',
      done: false,
    }
  }
  const longState = rows.filter((leg) => leg.action === 'buy').map((leg) => ({
    leg,
    state: legCoverage(book, leg, qty, 'buy'),
  }))
  if (longState.some((row) => row.state === 'held' || row.state === 'partial' || row.state === 'working')) {
    const ready = longState.filter((row) => row.state === 'held').map((row) => row.leg)
    return {
      legs: ready,
      waiting: ready.length ? null : 'The long option is not flat yet.',
      done: false,
    }
  }
  return { legs: [], waiting: null, done: true }
}

function mentionedOrders(actions) {
  const names = new Set()
  const opening = new Set()
  for (const action of actions || []) {
    if (!action) continue
    const legs = [
      ...((action.payload && action.payload.legs) || []),
      ...(action.bought || []),
      ...(action.sold || []),
    ]
    for (const leg of legs) {
      const name = instrumentKey(leg)
      if (!name) continue
      names.add(name)
      const direction = String(leg.direction || leg.action || '').toLowerCase()
      if (action.decision === 'open' && direction === 'buy') opening.add(name)
    }
    if (action.decision === 'open') {
      for (const leg of action.bought || []) {
        const name = instrumentKey(leg)
        if (name) opening.add(name)
      }
    }
  }
  return { names, opening }
}

function planKeepsOption(name, amount, plans, book, opening) {
  for (const open of plans || []) {
    const legs = (open && open.legs) || []
    const leg = legs.find((row) => instrumentKey(row) === name)
    if (!leg) continue
    if (leg.action === 'buy' && amount > 0) return true
    if (leg.action !== 'sell' || !(amount < 0)) continue
    const longs = legs.filter((row) => row.action === 'buy')
    if (!longs.length) continue
    const covered = longs.every((row) => (book.held.get(instrumentKey(row)) || 0) > 1e-9)
    const buying = longs.some((row) => opening.has(instrumentKey(row)))
    if (covered || buying) return true
  }
  return false
}

/**
 * A new pair waits until this underlying's options and perpetual are off the account.
 * The book can drop a structure when its close is sent, before that perpetual fill is on the account.
 */
export function accountExposureBlock(account, market) {
  if (!account || !account.held) return null
  const prefix = `${String(market || '').trim().toUpperCase()}-`
  if (prefix === '-') return null
  let option = false
  let perpetual = false
  for (const [name, amount] of account.held) {
    if (!name.startsWith(prefix) || !(Math.abs(amount) > 1e-9)) continue
    if (name === `${prefix}PERP`) perpetual = true
    else if (/-\d{8}-\d/.test(name)) option = true
  }
  if (option && perpetual) return 'An option and a perpetual are still on the account.'
  if (option) return 'An option is still on the account.'
  if (perpetual) return 'A perpetual is still on the account.'
  return null
}

/**
 * Held options this decision does not use.
 * A planned long stays. A short stays when a covering long is already on the account,
 * or this run is buying that long. Anything else is closed after the planned actions.
 */
export function unexplainedOptions(book, plans, actions, underlying) {
  if (!book || !book.held) return []
  const prefix = String(underlying || '').trim().toUpperCase()
  if (!prefix) return []
  const { names, opening } = mentionedOrders(actions)
  const leftovers = []
  for (const [name, amount] of book.held) {
    if (!name.startsWith(`${prefix}-`) || !/-\d{8}-\d/.test(name)) continue
    if (names.has(name)) continue
    if (planKeepsOption(name, amount, plans, book, opening)) continue
    leftovers.push({
      instrumentName: name,
      amount,
      side: amount > 0 ? 'long' : 'short',
    })
  }
  return leftovers
}

/** Legs that are already positions or have a resting order. An unsent short stays off the note. */
export function legsOnTheBook(legs, qty, book) {
  if (!book) return legs || []
  return (legs || []).filter((leg) => {
    const direction = leg.action === 'buy' ? 'buy' : 'sell'
    const state = legCoverage(book, leg, qty, direction)
    return state === 'held' || state === 'partial' || state === 'working'
  })
}

/** An iron condor, straddle, or strangle, or a position stored as inside. */
export function positionIsInside(open) {
  if (!open) return false
  if (open.phase === 'breakout') return false
  if (open.phase === 'inside') return true
  return open.structure === 'iron-condor' || open.structure === 'straddle' || open.structure === 'strangle'
}

export function episodeKey({ analysisType, pattern, side }) {
  return [analysisType || '', pattern || '', side || ''].join('|')
}

/** Keep the first occurrence of each underlying, in the order supplied. */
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

/** One slot per chart pattern. Other analysis types have one slot each. */
export function entrySlot({ analysisType, pattern }) {
  if (analysisType === 'chart_patterns') {
    return `chart:${String(pattern || '').trim().toLowerCase()}`
  }
  return `analysis:${analysisType || ''}`
}

/** Read the per-pattern book. A legacy single `open` becomes one slot. */
export function bookEntries(book) {
  if (!book || typeof book !== 'object') return {}
  if (book.entries && typeof book.entries === 'object' && !Array.isArray(book.entries)) return book.entries
  if (!book.open && !book.consumedEpisode) return {}
  const parts = String(book.consumedEpisode || '').split('|')
  const analysisType = (book.open && book.open.analysisType) || parts[0] || ''
  const pattern = (book.open && book.open.pattern) || parts[1] || ''
  return {
    [entrySlot({ analysisType, pattern })]: {
      open: book.open || null,
      consumedEpisode: book.consumedEpisode || null,
    },
  }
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

function nearestAbove(strikes, price) {
  return strikes.find((strike) => strike > price) ?? null
}

function nearestBelow(strikes, price) {
  const below = strikes.filter((strike) => strike < price)
  return below.length ? below[below.length - 1] : null
}

function nearestTo(strikes, price) {
  if (!strikes.length) return null
  return strikes.reduce((best, strike) => (Math.abs(strike - price) < Math.abs(best - price) ? strike : best))
}

function legFrom(chain, expiry, type, strike, action) {
  const row = contractAt(chain, expiry, type, strike)
  if (!row) return null
  return {
    action,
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
  }
}

/** Bull call, bear put, iron condor, straddle, or strangle legs. Strikes differ except on a straddle. */
export function selectLegs(route, chain, spot) {
  const expiry = route.expiry
  const calls = strikesOf(chain, expiry, 'call')
  const puts = strikesOf(chain, expiry, 'put')
  if (route.structure === 'long-call') {
    const strike = nearestAbove(calls, spot)
    if (strike == null) return { error: 'No call above spot.' }
    const bought = legFrom(chain, expiry, 'call', strike, 'buy')
    if (!bought) return { error: 'The long call is not listed.' }
    return { legs: [bought] }
  }
  if (route.structure === 'long-put') {
    const strike = nearestBelow(puts, spot)
    if (strike == null) return { error: 'No put below spot.' }
    const bought = legFrom(chain, expiry, 'put', strike, 'buy')
    if (!bought) return { error: 'The long put is not listed.' }
    return { legs: [bought] }
  }
  if (route.structure === 'bull-call') {
    const longStrike = nearestAbove(calls, spot)
    if (longStrike == null) return { error: 'No call above spot.' }
    const shorts = calls.filter((strike) => strike > longStrike)
    const shortStrike = nearestTo(shorts, route.target)
    if (shortStrike == null) return { error: 'No higher call for the target.' }
    const bought = legFrom(chain, expiry, 'call', longStrike, 'buy')
    const sold = legFrom(chain, expiry, 'call', shortStrike, 'sell')
    if (!bought || !sold) return { error: 'The bull call strikes are not listed.' }
    return { legs: [bought, sold] }
  }
  if (route.structure === 'bear-put') {
    const longStrike = nearestBelow(puts, spot)
    if (longStrike == null) return { error: 'No put below spot.' }
    const shorts = puts.filter((strike) => strike < longStrike)
    const shortStrike = nearestTo(shorts, route.target)
    if (shortStrike == null) return { error: 'No lower put for the target.' }
    const bought = legFrom(chain, expiry, 'put', longStrike, 'buy')
    const sold = legFrom(chain, expiry, 'put', shortStrike, 'sell')
    if (!bought || !sold) return { error: 'The bear put strikes are not listed.' }
    return { legs: [bought, sold] }
  }
  if (route.structure === 'iron-condor') {
    const shortCall = nearestTo(calls, route.rangeHigh)
    const shortPut = nearestTo(puts, route.rangeLow)
    if (shortCall == null || shortPut == null || !(shortPut < shortCall)) {
      return { error: 'The channel does not map to two different strikes.' }
    }
    const longCall = nearestAbove(calls, shortCall)
    const longPut = nearestBelow(puts, shortPut)
    if (longCall == null || longPut == null) return { error: 'The iron condor wings are not listed.' }
    const ordered = [longPut, shortPut, shortCall, longCall]
    if (new Set(ordered).size !== 4 || !(longPut < shortPut && shortPut < shortCall && shortCall < longCall)) {
      return { error: 'The iron condor strikes are not distinct.' }
    }
    const legs = [
      legFrom(chain, expiry, 'put', longPut, 'buy'),
      legFrom(chain, expiry, 'put', shortPut, 'sell'),
      legFrom(chain, expiry, 'call', shortCall, 'sell'),
      legFrom(chain, expiry, 'call', longCall, 'buy'),
    ]
    if (legs.some((leg) => !leg)) return { error: 'An iron condor leg is not listed.' }
    return { legs }
  }
  if (route.structure === 'straddle') {
    const shared = [...new Set([...calls, ...puts])].sort((a, b) => Math.abs(a - spot) - Math.abs(b - spot) || a - b)
    for (const strike of shared) {
      const call = legFrom(chain, expiry, 'call', strike, 'buy')
      const put = legFrom(chain, expiry, 'put', strike, 'buy')
      if (call && put) return { legs: [call, put] }
    }
    return { error: 'No strike lists both a call and a put.' }
  }
  const callStrike = nearestAbove(calls, spot)
  const putStrike = nearestBelow(puts, spot)
  if (callStrike == null || putStrike == null || callStrike === putStrike) {
    return { error: 'The strangle needs two different strikes.' }
  }
  const call = legFrom(chain, expiry, 'call', callStrike, 'buy')
  const put = legFrom(chain, expiry, 'put', putStrike, 'buy')
  if (!call || !put) return { error: 'The strangle strikes are not listed.' }
  return { legs: [call, put] }
}

export const SURFACE_MIN_DELTA = 0.15
export const SURFACE_MAX_DELTA = 0.6
const COMPETITION_MIN_DELTA = 0.1
const COMPETITION_MAX_DELTA = 0.6

function deltaInBand(leg, min, max) {
  const delta = Math.abs(num(leg && leg.delta))
  return delta >= min && delta <= max
}

function bandAllows(legs, competition) {
  const min = competition ? COMPETITION_MIN_DELTA : SURFACE_MIN_DELTA
  const max = competition ? COMPETITION_MAX_DELTA : SURFACE_MAX_DELTA
  return legs.every((leg) => {
    if (!competition && leg.action !== 'buy') return true
    return deltaInBand(leg, min, max)
  })
}

function netCash(legs) {
  let buy = 0
  let sell = 0
  for (const leg of legs) {
    if (leg.action === 'buy') buy += leg.ask
    else sell += leg.bid
  }
  return { debit: buy - sell, credit: sell - buy }
}

function prefer(candidate, best) {
  if (!best) return true
  if (candidate.score !== best.score) return candidate.score > best.score
  return candidate.width > best.width
}

/**
 * Same structure as selectLegs. The short strike stays on the target or the channel.
 * The long strike is the one in the delta band with the most width per unit of debit,
 * or the most credit per unit of wing width, and only when every leg is at or better than fair.
 */
export function selectSurfaceLegs(route, chain, spot, options = {}) {
  const expiry = route.expiry
  const competition = options.competition === true
  const calls = strikesOf(chain, expiry, 'call')
  const puts = strikesOf(chain, expiry, 'put')
  const accept = (built, emptyError) => {
    if (!built.length) return { error: emptyError }
    let best = null
    for (const row of built) {
      if (!bandAllows(row.legs, competition)) continue
      if (!legsArePriced(row.legs).ok) continue
      if (prefer(row, best)) best = row
    }
    if (!best) return { error: `No ${route.structure} in the delta band is priced at or better than fair.` }
    return { legs: best.legs }
  }
  if (route.structure === 'long-call') {
    const built = []
    for (const strike of calls.filter((row) => row > spot)) {
      const leg = legFrom(chain, expiry, 'call', strike, 'buy')
      if (!leg) continue
      const { debit } = netCash([leg])
      if (!(debit > 0)) continue
      built.push({ legs: [leg], width: 1, score: -Math.abs(strike - spot) })
    }
    return accept(built, 'No call above spot.')
  }
  if (route.structure === 'long-put') {
    const built = []
    for (const strike of puts.filter((row) => row < spot)) {
      const leg = legFrom(chain, expiry, 'put', strike, 'buy')
      if (!leg) continue
      const { debit } = netCash([leg])
      if (!(debit > 0)) continue
      built.push({ legs: [leg], width: 1, score: -Math.abs(strike - spot) })
    }
    return accept(built, 'No put below spot.')
  }
  if (route.structure === 'bull-call') {
    const built = []
    for (const longStrike of calls.filter((strike) => strike > spot)) {
      const shortStrike = nearestTo(calls.filter((strike) => strike > longStrike), route.target)
      if (shortStrike == null) continue
      const legs = [
        legFrom(chain, expiry, 'call', longStrike, 'buy'),
        legFrom(chain, expiry, 'call', shortStrike, 'sell'),
      ]
      if (legs.some((leg) => !leg)) continue
      const { debit } = netCash(legs)
      const width = shortStrike - longStrike
      if (!(debit > 0) || !(width > 0)) continue
      built.push({ legs, width, score: width / debit })
    }
    return accept(built, 'No call above spot.')
  }
  if (route.structure === 'bear-put') {
    const built = []
    for (const longStrike of puts.filter((strike) => strike < spot)) {
      const shortStrike = nearestTo(puts.filter((strike) => strike < longStrike), route.target)
      if (shortStrike == null) continue
      const legs = [
        legFrom(chain, expiry, 'put', longStrike, 'buy'),
        legFrom(chain, expiry, 'put', shortStrike, 'sell'),
      ]
      if (legs.some((leg) => !leg)) continue
      const { debit } = netCash(legs)
      const width = longStrike - shortStrike
      if (!(debit > 0) || !(width > 0)) continue
      built.push({ legs, width, score: width / debit })
    }
    return accept(built, 'No put below spot.')
  }
  if (route.structure === 'iron-condor') {
    const shortCall = nearestTo(calls, route.rangeHigh)
    const shortPut = nearestTo(puts, route.rangeLow)
    if (shortCall == null || shortPut == null || !(shortPut < shortCall)) {
      return { error: 'The channel does not map to two different strikes.' }
    }
    const built = []
    for (const longCall of calls.filter((strike) => strike > shortCall)) {
      for (const longPut of puts.filter((strike) => strike < shortPut)) {
        const ordered = [longPut, shortPut, shortCall, longCall]
        if (new Set(ordered).size !== 4 || !(longPut < shortPut && shortPut < shortCall && shortCall < longCall)) continue
        const legs = [
          legFrom(chain, expiry, 'put', longPut, 'buy'),
          legFrom(chain, expiry, 'put', shortPut, 'sell'),
          legFrom(chain, expiry, 'call', shortCall, 'sell'),
          legFrom(chain, expiry, 'call', longCall, 'buy'),
        ]
        if (legs.some((leg) => !leg)) continue
        const { credit } = netCash(legs)
        const wing = Math.max(longCall - shortCall, shortPut - longPut)
        if (!(credit > 0) || !(wing > 0)) continue
        built.push({ legs, width: wing, score: credit / wing })
      }
    }
    return accept(built, 'The iron condor wings are not listed.')
  }
  if (route.structure === 'straddle') {
    const built = []
    const shared = [...new Set([...calls, ...puts])].sort((a, b) => a - b)
    for (const strike of shared) {
      const legs = [
        legFrom(chain, expiry, 'call', strike, 'buy'),
        legFrom(chain, expiry, 'put', strike, 'buy'),
      ]
      if (legs.some((leg) => !leg)) continue
      const { debit } = netCash(legs)
      if (!(debit > 0)) continue
      built.push({ legs, width: -debit, score: -Math.abs(strike - spot) })
    }
    return accept(built, 'No strike lists both a call and a put.')
  }
  const built = []
  for (const callStrike of calls.filter((strike) => strike > spot)) {
    for (const putStrike of puts.filter((strike) => strike < spot && strike !== callStrike)) {
      const legs = [
        legFrom(chain, expiry, 'call', callStrike, 'buy'),
        legFrom(chain, expiry, 'put', putStrike, 'buy'),
      ]
      if (legs.some((leg) => !leg)) continue
      const { debit } = netCash(legs)
      const width = callStrike - putStrike
      if (!(debit > 0) || !(width > 0)) continue
      built.push({ legs, width, score: width / debit })
    }
  }
  return accept(built, 'The strangle needs two different strikes.')
}

/**
 * A listed spread may pay the ask and hit the bid.
 * The extra debit may be as large as the quoted width of the legs.
 * Beyond that the package is rich and the trade is refused.
 * The surface path still uses legsArePriced, which requires each leg through the model.
 */
export function spreadIsPriced(legs) {
  if (!legs || !legs.length) return { ok: false, reason: 'The spread has no legs.' }
  let overpay = 0
  let room = 0
  for (const leg of legs) {
    if (leg.modelPrice == null || leg.bid == null || leg.ask == null) {
      return { ok: false, reason: 'A leg has no fair price or quote.' }
    }
    room += Math.max(0, leg.ask - leg.bid)
    if (leg.action === 'buy') overpay += leg.ask - leg.modelPrice
    else overpay += leg.modelPrice - leg.bid
  }
  if (overpay > room + 1e-9) return { ok: false, reason: 'The spread is rich by more than the quoted markets.' }
  return { ok: true }
}

/** A rich call refuses the structure. A buy must be at or below fair. A sell must be at or above fair. */
export function legsArePriced(legs) {
  if (legs.some((leg) => leg.type === 'call' && leg.side === 'rich')) {
    return { ok: false, reason: 'A call leg is rich.' }
  }
  for (const leg of legs) {
    if (leg.modelPrice == null || leg.bid == null || leg.ask == null) {
      return { ok: false, reason: 'A leg has no fair price or quote.' }
    }
    if (leg.action === 'buy') {
      if (leg.side === 'rich' || !(leg.ask <= leg.modelPrice)) {
        return { ok: false, reason: 'A buy is above the fair price.' }
      }
    } else if (!(leg.bid >= leg.modelPrice)) {
      return { ok: false, reason: 'A sell is below the fair price.' }
    }
  }
  return { ok: true }
}

function condorWidth(legs) {
  const longCall = legs.find((leg) => leg.action === 'buy' && leg.type === 'call')
  const shortCall = legs.find((leg) => leg.action === 'sell' && leg.type === 'call')
  const longPut = legs.find((leg) => leg.action === 'buy' && leg.type === 'put')
  const shortPut = legs.find((leg) => leg.action === 'sell' && leg.type === 'put')
  return Math.max(longCall.strike - shortCall.strike, shortPut.strike - longPut.strike)
}

export function unitEconomics(structure, legs) {
  let buy = 0
  let sell = 0
  for (const leg of legs) {
    if (leg.action === 'buy') buy += leg.ask
    else sell += leg.bid
  }
  if (structure === 'iron-condor') {
    const credit = sell - buy
    const maxLoss = condorWidth(legs) - credit
    return { risk: maxLoss, netPremium: credit }
  }
  const debit = buy - sell
  return { risk: debit, netPremium: -debit }
}

export function sizeContracts({ structure, legs, percent, collateral, currency, hedgePerUnit }) {
  const budget = Number(collateral) * (Number(percent) / 100)
  if (!(budget > 0)) return { qty: 0, reason: 'No collateral is available.' }
  const unit = unitEconomics(structure, legs)
  if (!(unit.risk > 0)) return { qty: 0, reason: 'The spread has no price.' }
  const { step, min } = packageAmount(legs, currency)
  const extra = num(hedgePerUnit) > 0 ? num(hedgePerUnit) : 0
  const per = unit.risk + extra
  let qty = floorToStep(budget / per, step)
  if (qty + 1e-12 < min) {
    const raised = ceilToStep(min, step)
    if (!(raised > 0) || raised * per > budget + 1e-8) {
      return { qty: 0, reason: 'Collateral cannot buy one contract.', risk: unit.risk, netPremium: unit.netPremium }
    }
    qty = raised
  }
  let best = qty
  for (let i = 0; i < 100000; i += 1) {
    const next = Number((best + step).toFixed(8))
    if (next * per > budget + 1e-8) break
    best = next
  }
  return { qty: best, risk: unit.risk, netPremium: unit.netPremium, hedgePerUnit: extra }
}

export function snapshotSpan(snapshots) {
  const times = (snapshots || []).map((row) => num(row && row.ts)).filter((ts) => ts != null)
  if (!times.length) return null
  return { earliest: Math.min(...times), latest: Math.max(...times) }
}

export function spanCoversBuyWindow(span, buyDeltaDays) {
  if (!span) return false
  return span.latest - span.earliest >= buyDeltaDays * DAY_SECONDS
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

/** Favourable close sells longs at or above fair and buys shorts back at or below fair. */
export function closeIsFavourable(legs) {
  for (const leg of legs) {
    if (leg.modelPrice == null || leg.bid == null || leg.ask == null) return false
    if (leg.action === 'buy' && !(leg.bid >= leg.modelPrice)) return false
    if (leg.action === 'sell' && !(leg.ask <= leg.modelPrice)) return false
  }
  return true
}

export function underlyingExit(position, bar) {
  if (!position || (position.side !== 'long' && position.side !== 'short')) return null
  const open = bar && (bar.open != null ? bar.open : bar.close)
  if (!(open > 0)) return null
  const single = position.structure === 'long-call' || position.structure === 'long-put'
  const goal = single ? null : (position.optionTarget != null ? position.optionTarget : position.target)
  const hits = []
  if (position.side === 'long') {
    if (position.invalidation != null && bar.low != null && bar.low <= position.invalidation) hits.push(['invalidation', position.invalidation])
    if (goal != null && bar.high != null && bar.high >= goal) hits.push(['target', goal])
  } else {
    if (position.invalidation != null && bar.high != null && bar.high >= position.invalidation) hits.push(['invalidation', position.invalidation])
    if (goal != null && bar.low != null && bar.low <= goal) hits.push(['target', goal])
  }
  if (!hits.length) return null
  hits.sort((a, b) => Math.abs(open - a[1]) - Math.abs(open - b[1]))
  return hits[0][0]
}

/**
 * Calendar exit. The sell day closes only at a favourable quote.
 */
export function calendarExit(position, nowSec, favourable) {
  const opened = utcDayStart(position.openedAtSec)
  const sellDay = opened + position.sellDeltaDays * DAY_SECONDS
  const today = utcDayStart(nowSec)
  if (today >= sellDay && favourable) return 'sell-delta'
  return null
}

export function optionAmount(currency) {
  const name = String(currency || '').trim().toUpperCase()
  return OPTION_AMOUNT[name] || DEFAULT_OPTION_AMOUNT
}

export function packageAmount(legs, currency) {
  const listed = optionAmount(currency)
  let step = listed.step
  let min = listed.min
  for (const leg of legs || []) {
    const legStep = num(leg.amountStep)
    const legMin = num(leg.minimumAmount)
    if (legStep > 0 && legStep > step) step = legStep
    if (legMin > 0 && legMin > min) min = legMin
  }
  return { step, min }
}

export function floorToStep(value, step) {
  if (!(value > 0) || !(step > 0)) return 0
  const units = Math.floor((value / step) + 1e-9)
  return Number((units * step).toFixed(8))
}

export function ceilToStep(value, step) {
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
 * Coin size whose profit from the touch to the invalidation covers the package loss and the fees.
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
  if (!(optionFee > 0) && !(perpFee > 0)) return floorToStep(raw, PERP_STEP)
  return ceilToStep(raw, PERP_STEP)
}

export function isDirectional(structure) {
  return structure === 'long-call' || structure === 'long-put' || structure === 'bull-call' || structure === 'bear-put'
}

export function directionalLongStrike(open) {
  const legs = open && Array.isArray(open.legs) ? open.legs : []
  const type = open && (open.structure === 'long-put' || open.structure === 'bear-put') ? 'put' : 'call'
  if (!isDirectional(open && open.structure)) return null
  const leg = legs.find((row) => row && row.action === 'buy' && row.type === type)
  return leg ? num(leg.strike) : null
}

/** A close through the long strike flattens the hedge. A close back through the entry reopens it. */
export function hedgeBar(open, bar) {
  if (!open || !isDirectional(open.structure)) return null
  const strike = directionalLongStrike(open)
  const close = num(bar && bar.close)
  const entry = num(open.entry)
  if (!(strike > 0) || close == null) return null
  const suspended = Boolean(open.hedge && open.hedge.suspended)
  const through = open.side === 'short' ? close < strike : close > strike
  const back = entry != null && (open.side === 'short' ? close > entry : close < entry)
  if (through) return suspended ? null : { action: 'suspend', reason: 'strike' }
  if (suspended && back) return { action: 'reopen', reason: 'entry' }
  return null
}

export function priceThroughStrike(side, strike, spot) {
  if (!(strike > 0) || !(spot > 0)) return false
  return side === 'short' ? spot < strike : spot > strike
}

/** A suspended hedge stays off while price is through the long strike. A close back through the entry reopens it. */
export function flatThroughOpen(open, spot) {
  const hedge = open && open.hedge
  if (!hedge || hedge.suspended || hedge.size > 0 || num(hedge.fill) > 0) return false
  if (!isDirectional(open.structure)) return false
  return priceThroughStrike(open.side, directionalLongStrike(open), spot)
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

/** The exchange stop has already flattened the perpetual, and price is still through the long strike. */
export function stoppedHedge(open, liveSigned, spot) {
  const hedge = open && open.hedge
  if (!hedge || hedge.suspended || !(hedge.size > 0)) return false
  if (Math.abs(Number(liveSigned) || 0) > 1e-8) return false
  return priceThroughStrike(open.side, directionalLongStrike(open), spot)
}

export function intrinsicValue(type, strike, spot) {
  const k = num(strike)
  const px = num(spot)
  if (!(k > 0) || !(px > 0)) return 0
  return type === 'put' ? Math.max(0, k - px) : Math.max(0, px - k)
}

export function closedCandles(candles, periodSec, nowSec) {
  return (candles || []).filter((bar) => {
    const open = bar && bar.timestampMs != null ? bar.timestampMs / 1000 : null
    return open != null && open + periodSec <= nowSec
  })
}

export function analysisDue(candles, periodSec, nowSec, lastOpen) {
  const closed = closedCandles(candles, periodSec, nowSec)
  const last = closed.length ? closed[closed.length - 1] : null
  const open = last && last.timestampMs != null ? last.timestampMs / 1000 : null
  if (open == null) return { due: false, closed, open: null }
  if (lastOpen != null && open <= lastOpen) return { due: false, closed, open }
  return { due: true, closed, open }
}

/**
 * Directional hedge quote. Iron condors, straddles, and strangles return null.
 * Already through the long strike leaves the hedge suspended. A later close back through the entry reopens it.
 */
export function hedgeAttach({
  structure,
  side,
  legs,
  spot,
  invalidation,
  lossPerContract,
  currency,
  optionFeePerContract = 0,
  perpFeePerCoin = 0,
}) {
  if (!isDirectional(structure)) return null
  const hedgeSide = side === 'short' ? 'long' : 'short'
  const strike = directionalLongStrike({ structure, legs })
  const through = priceThroughStrike(side, strike, spot)
  if (through) {
    return { side: hedgeSide, size: 0, margin: 0, suspended: true, perUnit: 0 }
  }
  const stop = num(invalidation)
  const distance = hedgeSide === 'short' ? num(spot) - stop : stop - num(spot)
  const optionFee = optionFeePerContract > 0 ? optionFeePerContract : 0
  const perpFee = perpFeePerCoin > 0 ? perpFeePerCoin : 0
  const loss = lossPerContract > 0 ? lossPerContract : 0
  if ((!(loss > 0) && !(optionFee > 0)) || !(distance > 0) || !(num(spot) > 0)) {
    return { side: hedgeSide, size: 0, margin: 0, suspended: false, perUnit: 0 }
  }
  const room = distance - perpFee
  if (!(room > 0)) {
    return {
      side: hedgeSide,
      size: 0,
      margin: 0,
      suspended: false,
      perUnit: 0,
      reason: 'The perpetual fees are larger than the move to the invalidation.',
    }
  }
  const perUnit = ((loss + optionFee) / room) * num(spot) * perpInitialRate(currency)
  return {
    side: hedgeSide,
    size: 0,
    margin: 0,
    suspended: false,
    perUnit,
    distance,
    lossPerContract: loss,
    optionFeePerContract: optionFee,
    perpFeePerCoin: perpFee,
  }
}

export function hedgeFromQty(attach, qty, currency, spot) {
  if (!attach) return null
  if (attach.suspended) {
    return { side: attach.side, size: 0, margin: 0, suspended: true, perUnit: 0 }
  }
  if (attach.reason) {
    return { side: attach.side, size: 0, margin: 0, suspended: false, perUnit: 0, reason: attach.reason }
  }
  const optionFee = attach.optionFeePerContract > 0 ? attach.optionFeePerContract : 0
  const perpFee = attach.perpFeePerCoin > 0 ? attach.perpFeePerCoin : 0
  const loss = attach.lossPerContract > 0 ? attach.lossPerContract : 0
  if ((!(loss > 0) && !(optionFee > 0)) || !(attach.distance > 0) || !(qty > 0)) {
    return { side: attach.side, size: 0, margin: 0, suspended: Boolean(attach.through), perUnit: 0 }
  }
  const size = hedgeCoinSize({
    lossPerContract: loss,
    contracts: qty,
    distance: attach.distance,
    optionFeePerContract: optionFee,
    perpFeePerCoin: perpFee,
  })
  if (!(size > 0)) return { side: attach.side, size: 0, margin: 0, suspended: false, perUnit: attach.perUnit }
  const margin = perpInitialMargin(currency, size, spot)
  if (!Number.isFinite(margin)) return { side: attach.side, size: 0, margin: 0, suspended: false, perUnit: 0 }
  return {
    side: attach.side,
    size,
    margin,
    suspended: false,
    perUnit: attach.perUnit,
    distance: attach.distance,
    lossPerContract: loss,
    optionFeePerContract: optionFee,
    perpFeePerCoin: perpFee,
    reopenSize: size,
    reopenMargin: margin,
  }
}

/** A long with no bid sells at the last bid only when that bid covers intrinsic. A short with no ask is kept. */
export function exitPrice(leg, spot) {
  if (!leg) return { price: null, held: true }
  if (leg.action === 'buy') {
    if (num(leg.bid) > 0) return { price: num(leg.bid), held: false }
    const intrinsic = intrinsicValue(leg.type, leg.strike, spot)
    if (num(leg.lastBid) > 0 && num(leg.lastBid) >= intrinsic) return { price: num(leg.lastBid), held: false, lastBid: true }
    if (intrinsic > 0) return { price: null, held: true }
    return { price: null, held: true }
  }
  if (num(leg.ask) > 0) return { price: num(leg.ask), held: false }
  const fair = num(leg.modelPrice)
  const lastAsk = num(leg.lastAsk)
  if (lastAsk > 0 && fair != null && lastAsk <= fair) return { price: lastAsk, held: false, lastAsk: true }
  return { price: null, held: true }
}

export function barsAfter(bars, lastManagedAt) {
  const rows = bars || []
  if (lastManagedAt == null) return rows.length ? [rows[rows.length - 1]] : []
  return rows.filter((bar) => {
    const ts = bar && bar.timestampMs != null ? bar.timestampMs / 1000 : null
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

/**
 * The next Derive signature when this KeyGen is not registered.
 * Login is one signature. Register is the next, and only after that login is saved.
 * A registered key lasts about 7 days, so a null result means the decision can run.
 */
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
