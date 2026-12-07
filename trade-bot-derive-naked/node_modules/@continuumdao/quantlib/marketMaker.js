/*
 * Two-sided option quotes from a tested volatility surface, and the order list
 * a Derive market maker sends on one pass.
 */

import { checkSurface } from './arbitrage.js'
import { black76 } from './black.js'
import { butterflyStrikes } from './butterfly.js'
import { inferEvents, continuousVol, volWithEvents, cumulativeEventVariance } from './events.js'
import { essviPhi, fitEssvi } from './essvi.js'
import { fitSabr, sabrVolatility } from './sabr.js'
import { optionSmile } from './smile.js'
import { fitSvi, sviVolatility } from './svi.js'
import { fitSsvi, ssviPhi, ssviTotalVariance } from './ssvi.js'
import { deriveHedgeDecision } from './derive.js'

const DAY = 24 * 60 * 60

function finite(value) {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function atmTheta(rows) {
  const points = rows
    .map((row) => ({ k: Math.log(row.strike / row.forward), w: row.iv * row.iv * row.time }))
    .sort((a, b) => a.k - b.k)
  if (!points.length) return null
  for (let i = 1; i < points.length; i += 1) {
    if (points[i - 1].k <= 0 && points[i].k >= 0) {
      const span = points[i].k - points[i - 1].k
      const weight = span > 0 ? -points[i - 1].k / span : 0
      return points[i - 1].w + weight * (points[i].w - points[i - 1].w)
    }
  }
  return points[0].w
}

function markInside(row) {
  const bidIv = finite(row.bidIv)
  const askIv = finite(row.askIv)
  const iv = finite(row.iv)
  if (bidIv == null || askIv == null || iv == null) return true
  const lo = Math.min(bidIv, askIv)
  const hi = Math.max(bidIv, askIv)
  return iv >= lo && iv <= hi
}

function grouped(rows, now, options) {
  const start = (options.expiryStartDays ?? 1) * DAY
  const duration = (options.expiryDurationDays ?? 179) * DAY
  const minDelta = options.minDelta ?? 0.05
  const maxDelta = options.maxDelta ?? 0.95
  const groups = new Map()
  for (const row of rows ?? []) {
    const expiry = finite(row.expiry)
    const delta = finite(row.delta)
    const time = finite(row.time) ?? (expiry != null && now != null ? (expiry - now) / (365.25 * DAY) : null)
    if (expiry == null || now == null) continue
    const life = expiry - now
    if (life < start || life > start + duration) continue
    if (delta == null || Math.abs(delta) < minDelta || Math.abs(delta) > maxDelta) continue
    if (!markInside(row)) continue
    const copy = { ...row, time }
    const list = groups.get(expiry) ?? []
    list.push(copy)
    groups.set(expiry, list)
  }
  return [...groups.entries()].map(([expiry, list]) => ({ expiry, time: list[0].time, rows: list }))
}

function smileOk(rows) {
  const smile = optionSmile(rows.map((row) => ({
    ...row,
    expiry: row.expiry,
  })))
  const slice = smile.expiries[0]
  if (!slice || !Number.isFinite(slice.slope)) return false
  if (slice.riskReversal25 != null && !Number.isFinite(slice.riskReversal25)) return false
  return true
}

function varianceFn(slice, model) {
  return (k) => {
    if (model.kind === 'svi') {
      const strike = slice.forward * Math.exp(k)
      const vol = sviVolatility({ ...model.svi, strike, forward: slice.forward, time: slice.time })
      return vol * vol * slice.time
    }
    if (model.kind === 'sabr') {
      const strike = slice.forward * Math.exp(k)
      const vol = sabrVolatility(slice.forward, strike, slice.time, model.sabr.alpha, 1, model.sabr.rho, model.sabr.nu)
      if (!(vol > 0)) return 0
      return vol * vol * slice.time
    }
    const phi = model.kind === 'essvi'
      ? essviPhi(model.essvi, slice.theta)
      : ssviPhi(slice.theta, model.ssvi.eta, model.ssvi.gamma)
    const w = ssviTotalVariance(k, slice.theta, model.rho, phi)
    return w > 0 ? w : 0
  }
}

function ivAt(slice, model, strike) {
  const k = Math.log(strike / slice.forward)
  const w = varianceFn(slice, model)(k)
  if (!(w > 0) || !(slice.time > 0)) return null
  return Math.sqrt(w / slice.time)
}

/**
 * Fit the chain and price each contract that passes the model test.
 * errorCap is the root-mean-square volatility gap. The default is 0.02.
 */
export function fitMarket(rows, options = {}) {
  const now = options.now ?? null
  const cap = options.errorCap ?? 0.02
  const failures = []
  const buckets = grouped(rows, now, options)
  const cleaned = []
  for (const bucket of buckets) {
    const screened = butterflyStrikes(bucket.rows)
    if (screened.length < 2) {
      failures.push({ expiry: bucket.expiry, reason: 'butterfly' })
      continue
    }
    if (!smileOk(screened)) {
      failures.push({ expiry: bucket.expiry, reason: 'smile' })
      continue
    }
    const theta = atmTheta(screened)
    cleaned.push({ ...bucket, rows: screened, theta })
  }
  const events = options.events ?? inferEvents(cleaned.map((bucket) => ({
    time: bucket.time,
    theta: bucket.theta,
    label: String(bucket.expiry),
  })))
  const continuous = []
  for (const bucket of cleaned) {
    const rows = []
    let rejected = false
    for (const row of bucket.rows) {
      const iv = continuousVol(row.iv, row.time, events)
      if (iv == null) {
        rejected = true
        break
      }
      rows.push({ ...row, iv })
    }
    if (rejected) {
      failures.push({ expiry: bucket.expiry, reason: 'event variance' })
      continue
    }
    continuous.push({ ...bucket, rows, theta: atmTheta(rows) })
  }

  const sviByExpiry = new Map()
  for (const bucket of continuous) {
    const fit = fitSvi(bucket.rows, { now })
    sviByExpiry.set(bucket.expiry, fit)
  }
  const surfaceSlices = continuous
    .filter((bucket) => bucket.theta > 0 && bucket.rows.length >= 2)
    .map((bucket) => ({ time: bucket.time, theta: bucket.theta, rows: bucket.rows }))
  let model = null
  if (surfaceSlices.length >= 2) {
    const ssvi = fitSsvi(surfaceSlices)
    if (ssvi.ssvi && ssvi.ssvi.error <= cap) {
      model = { kind: 'ssvi', ssvi: ssvi.ssvi, rho: ssvi.ssvi.rho }
    } else {
      const essvi = fitEssvi(surfaceSlices, ssvi.ssvi)
      if (essvi.essvi && essvi.essvi.error <= cap) {
        model = { kind: 'essvi', essvi: essvi.essvi, rho: essvi.essvi.rho }
      } else if (ssvi.reason || essvi.reason) {
        failures.push({ expiry: null, reason: essvi.reason ?? ssvi.reason })
      }
    }
  }

  const slices = []
  const contracts = []
  const live = []
  for (const bucket of continuous) {
    let sliceModel = model
    const svi = sviByExpiry.get(bucket.expiry)
    if (!sliceModel) {
      if (svi?.svi && svi.svi.error <= cap) sliceModel = { kind: 'svi', svi: svi.svi }
      else {
        const sabr = fitSabr(bucket.rows)
        if (sabr.sabr && sabr.sabr.error <= cap) sliceModel = { kind: 'sabr', sabr: sabr.sabr }
        else {
          failures.push({ expiry: bucket.expiry, reason: sabr.reason ?? svi?.reason ?? 'fit' })
          continue
        }
      }
    } else if (sliceModel.kind === 'ssvi' || sliceModel.kind === 'essvi') {
      const phi = sliceModel.kind === 'essvi'
        ? essviPhi(sliceModel.essvi, bucket.theta)
        : ssviPhi(bucket.theta, sliceModel.ssvi.eta, sliceModel.ssvi.gamma)
      if (!(phi > 0)) {
        failures.push({ expiry: bucket.expiry, reason: 'surface phi' })
        continue
      }
    }
    const slice = { ...bucket, forward: bucket.rows[0].forward }
    const check = checkSurface([{ time: slice.time, totalVariance: varianceFn(slice, sliceModel) }], options)
    if (!check.butterflyFree) {
      failures.push({ expiry: bucket.expiry, reason: 'g(k)' })
      continue
    }
    slices.push({ time: slice.time, totalVariance: varianceFn(slice, sliceModel), expiry: bucket.expiry })
    live.push({ expiry: bucket.expiry, time: slice.time, forward: slice.forward, slice, sliceModel })
    for (const row of bucket.rows) {
      const continuousIv = ivAt(slice, sliceModel, row.strike)
      const iv = volWithEvents(continuousIv, row.time, events)
      if (!(iv > 0)) continue
      const priced = black76({
        type: row.type,
        strike: row.strike,
        forward: row.forward,
        vol: iv,
        time: row.time,
        rate: options.rate ?? 0,
      })
      contracts.push({
        instrumentName: row.instrumentName ?? null,
        type: row.type,
        strike: row.strike,
        expiry: row.expiry,
        forward: row.forward,
        time: row.time,
        iv,
        fair: priced.price,
        delta: priced.delta,
        vanna: priced.vanna,
        volga: priced.volga,
        gamma: priced.gamma,
        vega: priced.vega,
        volume: finite(row.volume),
        venueBid: finite(row.bid),
        venueAsk: finite(row.ask),
        tick: finite(row.tick ?? row.tickSize ?? row.tick_size),
        model: sliceModel.kind,
      })
    }
  }
  if (slices.length >= 2) {
    const calendar = checkSurface(slices, options)
    if (!calendar.calendarFree) {
      const bad = new Set(calendar.calendar.filter((row) => !row.calendarFree).map((row) => row.far))
      for (let i = contracts.length - 1; i >= 0; i -= 1) {
        const bucket = continuous.find((row) => row.expiry === contracts[i].expiry)
        if (bucket && bad.has(bucket.time)) {
          failures.push({ expiry: contracts[i].expiry, reason: 'calendar' })
          contracts.splice(i, 1)
        }
      }
    }
  }
  const dropped = new Set(failures.filter((row) => row.reason === 'calendar').map((row) => row.expiry))
  const grids = []
  for (const entry of live) {
    if (dropped.has(entry.expiry)) continue
    const strikes = contracts.filter((row) => row.expiry === entry.expiry).map((row) => row.strike).filter((strike) => strike > 0)
    if (strikes.length < 2) continue
    const lo = Math.min(...strikes)
    const hi = Math.max(...strikes)
    if (!(hi > lo)) continue
    const points = []
    const steps = 24
    for (let i = 0; i < steps; i += 1) {
      const strike = lo + ((hi - lo) * i) / (steps - 1)
      const continuousIv = ivAt(entry.slice, entry.sliceModel, strike)
      const iv = volWithEvents(continuousIv, entry.time, events)
      if (!(iv > 0)) continue
      points.push({ strike, iv })
    }
    if (points.length >= 2) grids.push({ expiry: entry.expiry, forward: entry.forward, time: entry.time, points })
  }
  const book = contracts.reduce((sum, row) => ({
    delta: sum.delta + row.delta,
    vanna: sum.vanna + row.vanna,
    volga: sum.volga + row.volga,
  }), { delta: 0, vanna: 0, volga: 0 })
  return {
    events,
    eventVariance: events.reduce((sum, event) => sum + event.variance, 0),
    model: model?.kind ?? (contracts[0]?.model ?? null),
    failures,
    contracts,
    grids,
    book,
    cumulativeEventVariance: (time) => cumulativeEventVariance(events, time),
  }
}

function decimalPlaces(value) {
  const text = Number(value).toFixed(8).replace(/0+$/, '').replace(/\.$/, '')
  const dot = text.indexOf('.')
  return dot < 0 ? 0 : text.length - dot - 1
}

/** One price increment. A known tick wins. Otherwise the venue prices supply it, and a whole-number book uses 0.1. */
function quoteStep(tick, venueBid, venueAsk) {
  const step = finite(tick)
  if (step > 0) return step
  const places = Math.max(decimalPlaces(venueBid ?? 0), decimalPlaces(venueAsk ?? 0))
  if (places > 0) return 10 ** -Math.min(places, 8)
  return 0.1
}

function stepAbove(price, step) {
  const units = Math.floor(price / step + 1e-8) + 1
  return Number((units * step).toFixed(decimalPlaces(step)))
}

function stepBelow(price, step) {
  const units = Math.ceil(price / step - 1e-8) - 1
  return Number((units * step).toFixed(decimalPlaces(step)))
}

function touchBid(venueBid, venueAsk, fair, step) {
  const improved = stepAbove(venueBid, step)
  if (improved > venueBid && improved < fair && improved < venueAsk) return improved
  if (venueBid < fair && venueBid < venueAsk) return venueBid
  return null
}

function touchAsk(venueBid, venueAsk, fair, step) {
  const improved = stepBelow(venueAsk, step)
  if (improved < venueAsk && improved > fair && improved > venueBid) return improved
  if (venueAsk > fair && venueAsk > venueBid) return venueAsk
  return null
}

function priceText(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return ''
  return String(Math.round(n * 1e6) / 1e6)
}

/**
 * Bid and ask around fair, on the maker side of the venue.
 * When fair sits inside a tighter book, a side behind that book steps one tick in front of the touch and stays on its own side of fair.
 * Both sides are required. reason explains a quote that cannot bid and offer.
 */
function quoteSides(fair, halfSpread, venueBid, venueAsk, tick) {
  if (!(fair > 0) || !(halfSpread > 0)) return { reason: 'There is no positive fair price.' }
  let bid = fair - halfSpread
  let ask = fair + halfSpread
  if (!(bid > 0) || !(ask > bid)) {
    return { reason: 'A bid at fair minus the half-spread would be at or below zero.' }
  }
  if (venueAsk != null && bid >= venueAsk && venueBid != null) bid = venueBid
  if (venueBid != null && ask <= venueBid && venueAsk != null) ask = venueAsk
  const inside = venueBid != null && venueAsk != null && venueBid < fair && fair < venueAsk
  if (inside) {
    const step = quoteStep(tick, venueBid, venueAsk)
    if (bid < venueBid) bid = touchBid(venueBid, venueAsk, fair, step)
    if (ask > venueAsk) ask = touchAsk(venueBid, venueAsk, fair, step)
  } else {
    if (venueBid != null && !(bid >= venueBid)) bid = null
    if (venueAsk != null && !(ask <= venueAsk)) ask = null
  }
  if (bid > 0 && ask > bid) return { bid, ask }
  const parts = []
  if (!(bid > 0)) {
    if (venueBid != null) parts.push(`The bid would rest behind the venue bid ${priceText(venueBid)}.`)
    else parts.push('The bid would not be positive.')
  }
  if (!(ask > bid)) {
    if (venueAsk != null) parts.push(`The offer would rest behind the venue ask ${priceText(venueAsk)}.`)
    else parts.push('The offer would cross the bid.')
  }
  return { reason: parts.join(' ') || 'The bid and the offer cannot both rest.' }
}

export function makerQuote(fair, halfSpread, venueBid, venueAsk, tick) {
  const row = quoteSides(fair, halfSpread, venueBid, venueAsk, tick)
  if (row.reason) return null
  return { bid: row.bid, ask: row.ask }
}

/** A long inventory lowers both prices. A short inventory raises them. */
export function shadeQuote(bid, ask, inventory, shade) {
  const shift = -Number(inventory || 0) * Number(shade || 0)
  const nextBid = bid + shift
  const nextAsk = ask + shift
  if (!(nextAsk > nextBid) || !(nextBid > 0)) return null
  return { bid: nextBid, ask: nextAsk }
}

/** Extra half-spread when volga is large beside vega. Capped at one extra half-spread. */
export function widenedHalfSpread(halfSpread, volga, vega) {
  if (!(halfSpread > 0)) return halfSpread
  const scale = Math.min(1, Math.abs(Number(volga) || 0) / (10 * Math.max(Number(vega) || 0, 1e-8)))
  return halfSpread * (1 + scale)
}

function floorStep(value, step) {
  if (!(value > 0)) return 0
  const size = finite(step)
  if (!(size > 0)) return value
  return Math.floor(value / size) * size
}

function quoteReason(row, target, index, maxNames, movedExpiry) {
  const later = movedExpiry ? ' The nearer expiry had no strike that could bid and offer.' : ''
  if (!Number.isFinite(maxNames)) return 'Both sides can rest at the touch.'
  const delta = Math.abs(Number(row.delta))
  if (!Number.isFinite(delta)) {
    return index === 0
      ? `This is the first name that can bid and offer.${later}`
      : 'This is the next name that can bid and offer.'
  }
  if (index === 0) {
    return `Absolute delta ${priceText(delta)} is the closest to ${priceText(target)} that can bid and offer.${later}`
  }
  return `Absolute delta ${priceText(delta)} is the next name that can bid and offer.`
}

const SIGNATURE_USD = 0.1
const MINUTES_PER_DAY = 24 * 60
const MINUTES_PER_YEAR = 365.25 * MINUTES_PER_DAY

function usd(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return '0.00'
  return n.toFixed(2)
}

/**
 * Expected USDC from one two-sided quote over the next pass.
 * The fill chance scales the edge and the gamma and vega, because those are worn only if it trades.
 * The bid and the offer are two signatures, 0.20 USDC, whether or not it trades. Missing volume is treated as a certain fill.
 * A reported volume of zero is no fill.
 */
export function profitScore(quote, options = {}) {
  const passMinutes = options.passMinutes > 0 ? Number(options.passMinutes) : 30
  const size = Number(quote.amount)
  const fair = Number(quote.fair)
  const bid = Number(quote.bid)
  const ask = Number(quote.ask)
  const edge = Math.min(fair - bid, ask - fair)
  const pairCost = 2 * SIGNATURE_USD
  if (!(edge > 0) || !(size > 0)) {
    return {
      value: -pairCost,
      gross: 0,
      edge: 0,
      pFill: 0,
      risk: 0,
      pairCost,
      reason: `Trade score -${usd(pairCost)} USDC. The quote has no positive edge.`,
    }
  }
  const volume = finite(quote.volume)
  const pFill = volume == null ? 1 : Math.min(1, Math.max(0, volume) * (passMinutes / MINUTES_PER_DAY))
  const dt = passMinutes / MINUTES_PER_YEAR
  const forward = Number(quote.forward)
  const iv = Number(quote.iv)
  const gamma = Math.abs(Number(quote.gamma) || 0)
  const vega = Math.abs(Number(quote.vega) || 0)
  const gammaCharge = forward > 0 && iv > 0 ? 0.5 * gamma * forward * forward * iv * iv * dt * size : 0
  const vegaCharge = vega * 0.01 * size
  const risk = gammaCharge + vegaCharge
  const gross = pFill * (edge * size - risk)
  const value = gross - pairCost
  let reason
  if (!(pFill > 0)) {
    reason = `Trade score ${usd(value)} USDC. No volume, so no fill is expected, and the two-signature batch costs ${usd(pairCost)} USDC.`
  } else if (edge * size <= risk) {
    reason = `Trade score ${usd(value)} USDC. The spread does not cover the gamma and vega over the next ${passMinutes} minutes.`
  } else {
    reason = `Trade score ${usd(value)} USDC after the ${usd(pairCost)} USDC batch.`
  }
  return { value, gross, edge, pFill, risk, gammaCharge, vegaCharge, pairCost, reason }
}

/**
 * Both sides of each quoted contract, then the diff against resting orders.
 * amount is the same on the bid and the ask. maxNames keeps the first contracts in the given order that can carry both sides.
 * A move inside the half-spread keeps a resting order that is still at the touch.
 * A resting order strictly behind the touch is replaced.
 * skipped and kept are sentences for the pass note.
 */
export function quoteOrders(contracts, options = {}) {
  const halfSpread = options.halfSpread ?? 1
  const shade = options.shade ?? 0
  const step = options.amountStep ?? 0.01
  const budget = options.budget ?? 0
  const inventory = options.inventory ?? {}
  const maxNames = Number.isFinite(options.maxNames) ? Math.max(1, Math.floor(options.maxNames)) : Infinity
  const target = Number.isFinite(Number(options.targetDelta)) ? Math.abs(Number(options.targetDelta)) : 0.25
  const passMinutes = options.passMinutes > 0 ? Number(options.passMinutes) : 30
  const shares = Number.isFinite(maxNames) ? maxNames : null
  const priced = []
  const pending = []
  const skipped = []
  const skipReason = new Map()
  const noteSkip = (row, reason, score) => {
    skipReason.set(row.instrumentName, reason)
    skipped.push({
      instrumentName: row.instrumentName,
      expiry: row.expiry,
      reason,
      score: Number.isFinite(score) ? score : null,
    })
  }
  for (const row of contracts ?? []) {
    if (shares != null && priced.length >= shares) break
    const spread = widenedHalfSpread(halfSpread, row.volga, row.vega)
    const maker = quoteSides(row.fair, spread, row.venueBid, row.venueAsk, row.tick)
    if (maker.reason) {
      noteSkip(row, maker.reason)
      continue
    }
    const held = Number(inventory[row.instrumentName] ?? 0)
    const shaded = shadeQuote(maker.bid, maker.ask, held, shade)
    if (!shaded) {
      noteSkip(row, 'Inventory shade crossed the bid and the offer.')
      continue
    }
    const movedExpiry = skipped.some((item) => Number(item.expiry) < Number(row.expiry))
    const prepared = {
      ...row,
      ...shaded,
      halfSpread: spread,
      movedExpiry,
    }
    if (shares == null) {
      pending.push(prepared)
      continue
    }
    const amount = floorStep((budget / shares) / row.fair, step)
    const score = profitScore({ ...prepared, amount }, { passMinutes })
    if (!(amount > 0) || !(score.value > 0)) {
      noteSkip(row, score.reason, score.value)
      continue
    }
    priced.push({
      ...prepared,
      amount,
      score,
      quoteReason: `${quoteReason(row, target, priced.length, maxNames, movedExpiry)} ${score.reason}`,
    })
  }
  if (shares == null) {
    const each = pending.length ? budget / pending.length : 0
    for (const row of pending) {
      const amount = floorStep(each / row.fair, step)
      const score = profitScore({ ...row, amount }, { passMinutes })
      if (!(amount > 0) || !(score.value > 0)) {
        noteSkip(row, score.reason, score.value)
        continue
      }
      priced.push({
        ...row,
        amount,
        score,
        quoteReason: `${quoteReason(row, target, priced.length, maxNames, row.movedExpiry)} ${score.reason}`,
      })
    }
  }
  const orders = []
  for (const row of priced) {
    const shared = {
      instrumentName: row.instrumentName,
      amount: row.amount,
      fair: row.fair,
      halfSpread: row.halfSpread,
      venueBid: row.venueBid ?? null,
      venueAsk: row.venueAsk ?? null,
      pFill: row.score.pFill,
      risk: row.score.risk,
    }
    orders.push({ ...shared, side: 'buy', limitPrice: row.bid, quoteReason: row.quoteReason, tradeScore: row.score.reason })
    orders.push({ ...shared, side: 'sell', limitPrice: row.ask, tradeScore: row.score.reason })
  }
  const actions = diffOrders(orders, options.openOrders ?? [], halfSpread, skipReason)
  actions.skipped = skipNotes(skipped)
  actions.kept = actions.keptNotes || []
  return actions
}

function skipNotes(skipped) {
  if (!skipped.length) return []
  const best = skipped.reduce((lead, item) => {
    const leadScore = Number.isFinite(lead.score) ? lead.score : Number.NEGATIVE_INFINITY
    const itemScore = Number.isFinite(item.score) ? item.score : Number.NEGATIVE_INFINITY
    return itemScore > leadScore ? item : lead
  })
  const lines = [`Skipped ${best.instrumentName}. ${best.reason}`]
  const rest = skipped.length - 1
  if (rest === 1) lines.push('1 other strike was skipped.')
  else if (rest > 1) lines.push(`${rest} other strikes were skipped.`)
  return lines
}

function restsBehind(order, restingPrice) {
  if (order.side === 'buy') {
    return order.venueBid != null && restingPrice < order.venueBid && order.limitPrice >= order.venueBid
  }
  if (order.side === 'sell') {
    return order.venueAsk != null && restingPrice > order.venueAsk && order.limitPrice <= order.venueAsk
  }
  return false
}

function sideWord(side) {
  return side === 'buy' ? 'bid' : 'offer'
}

function diffOrders(wanted, openOrders, halfSpread, skipReason) {
  const actions = []
  const keptNotes = []
  const used = new Set()
  for (const order of wanted) {
    const resting = (openOrders ?? []).find((row) => (
      row.instrumentName === order.instrumentName && row.side === order.side
    ))
    if (!resting) {
      actions.push({ kind: 'place', ...order })
      continue
    }
    used.add(resting)
    const restingPrice = Number(resting.limitPrice)
    const word = sideWord(order.side)
    if (!restsBehind(order, restingPrice) && Math.abs(order.limitPrice - restingPrice) <= halfSpread) {
      keptNotes.push(`Left the resting ${word} of ${order.instrumentName} at ${priceText(restingPrice)}. It is still at the touch and inside the half-spread.`)
      continue
    }
    const newEdge = order.side === 'buy' ? order.fair - order.limitPrice : order.limitPrice - order.fair
    const oldEdge = order.side === 'buy' ? order.fair - restingPrice : restingPrice - order.fair
    const behind = restsBehind(order, restingPrice)
    const fill = order.pFill > 0 ? order.pFill : 0
    const newGross = fill > 0 ? fill * (newEdge * order.amount - order.risk) : 0
    const oldGross = !behind && fill > 0 && oldEdge > 0 ? fill * (oldEdge * order.amount - order.risk) : 0
    if (newGross - oldGross <= SIGNATURE_USD) {
      keptNotes.push(`Left the resting ${word} of ${order.instrumentName} at ${priceText(restingPrice)}. Replacing it would earn ${usd(newGross - oldGross)} USDC, which does not cover another ${usd(SIGNATURE_USD)} USDC signature.`)
      continue
    }
    const touch = order.side === 'buy' ? order.venueBid : order.venueAsk
    const reason = behind
      ? `The resting ${word} at ${priceText(restingPrice)} is behind the venue ${word} ${priceText(touch)}.`
      : `The resting ${word} at ${priceText(restingPrice)} is more than the half-spread from ${priceText(order.limitPrice)}.`
    actions.push({
      kind: 'replace',
      ...order,
      reason,
      orderId: resting.orderId ?? null,
      nonce: resting.nonce ?? null,
    })
  }
  if (!wanted.length) {
    for (const resting of openOrders ?? []) {
      const word = sideWord(resting.side)
      keptNotes.push(`Left the resting ${word} of ${resting.instrumentName} at ${priceText(resting.limitPrice)}. No quote covers the signature cost, so it is left in place.`)
    }
  }
  for (const resting of openOrders ?? []) {
    if (!wanted.length || used.has(resting)) continue
    const still = wanted.some((order) => order.instrumentName === resting.instrumentName && order.side === resting.side)
    if (still) continue
    const why = skipReason && skipReason.get(resting.instrumentName)
    actions.push({
      kind: 'cancel',
      instrumentName: resting.instrumentName,
      side: resting.side,
      orderId: resting.orderId ?? null,
      reason: why ? `That strike was skipped. ${why}` : 'That strike is no longer quoted.',
    })
  }
  actions.keptNotes = keptNotes
  return actions
}

/**
 * Perp hedge. Inside minResidual, no order. Past outerResidual, a TWAP.
 * Between them, one post-only limit. deriveHedgeDecision sizes the residual.
 */
export function perpHedge(positions, deltas, options = {}) {
  const decision = deriveHedgeDecision({
    currency: options.currency,
    positions,
    deltas,
    targetDelta: 0,
    minResidual: options.minResidual ?? 0,
    perpStep: options.perpStep,
  })
  if (!decision.direction) return { ...decision, ticket: null }
  const residual = Number(decision.amount)
  const outer = options.outerResidual ?? Infinity
  const ticket = residual >= outer ? 'twap' : 'limit'
  return {
    ...decision,
    ticket,
    timeInForce: 'post_only',
    algoDurationSec: ticket === 'twap' ? Math.max(60, options.algoDurationSec ?? 60) : null,
    algoNumSlices: ticket === 'twap' ? Math.max(2, options.algoNumSlices ?? 2) : null,
  }
}

/** Hedge first, then cancels, replaces, and new quotes, capped at limit signatures. */
export function selectActions(actions, limit = 10) {
  const rank = { hedge: 0, cancel: 1, replace: 2, place: 3 }
  const ordered = [...(actions ?? [])].sort((a, b) => (rank[a.kind] ?? 9) - (rank[b.kind] ?? 9))
  const cap = Math.max(0, limit)
  return {
    actions: ordered.slice(0, cap),
    deferred: Math.max(0, ordered.length - cap),
  }
}
