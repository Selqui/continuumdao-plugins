/**
 * Paper walk over stored Derive snapshots.
 * An option buy pays the stored ask. An option sell receives the stored bid.
 * The model price is not a fill.
 */

import { perpInitialMargin } from './margin.js'
import { priceSnapshotChain, valueAtSpot } from './price.js'
import {
  MANAGE_SECONDS,
  analysisDue,
  barDecision,
  clampBacktest,
  closeIsFavourable,
  deltaAllowed,
  episodeKey,
  coverageFees,
  fitPackage,
  hedgeCoinSize,
  intrinsicValue,
  legIsPriced,
  num,
  perpStop,
  priceThroughStrike,
  selectExpiry,
  selectLongLeg,
  snapshotAt,
} from './select.js'

function money(value) {
  return Number(Number(value).toFixed(6))
}

function indexOf(snapshot, bar) {
  const fromBar = num(bar && bar.close)
  if (fromBar > 0) return fromBar
  const spot = num(snapshot && snapshot.spot)
  if (spot > 0) return spot
  const ticker = (snapshot && snapshot.tickers || []).find((row) => num(row.index) > 0)
  return num(ticker && ticker.index)
}

function chainRows(snapshot, expiry) {
  return (snapshot && snapshot.tickers || []).filter((row) => num(row.expiry) === expiry)
}

/** Fair prices for one stored expiry. The fill stays the stored bid or ask. */
function pricedExpiry(snapshot, expiry, model, cache) {
  const key = `${num(snapshot && snapshot.ts)}|${expiry}|${model}`
  if (cache.has(key)) return cache.get(key)
  let priced
  try {
    priced = priceSnapshotChain(snapshot, model, expiry)
  } catch (err) {
    priced = { error: err instanceof Error ? err.message : String(err), rows: [] }
  }
  const result = priced && priced.rows && priced.rows.length
    ? priced
    : { ...priced, rows: chainRows(snapshot, expiry) }
  cache.set(key, result)
  return result
}

function quoteLeg(leg, rows) {
  const row = (rows || []).find((item) => item.instrumentName === leg.instrumentName
    || (item.type === leg.type && num(item.strike) === num(leg.strike) && num(item.expiry) === num(leg.expiry)))
  if (!row) return { ...leg, bid: null, ask: null, modelPrice: null, mark: null }
  return {
    ...leg,
    bid: num(row.bid),
    ask: num(row.ask),
    mark: num(row.mark),
    modelPrice: num(row.modelPrice),
    iv: num(row.iv) ?? leg.iv,
    side: row.side ?? leg.side,
    delta: num(row.delta) ?? leg.delta,
    index: num(row.index) ?? leg.index,
    takerFeeRate: num(row.takerFeeRate) ?? leg.takerFeeRate,
    baseFee: num(row.baseFee) ?? leg.baseFee,
    markPriceFeeRateCap: num(row.markPriceFeeRateCap) ?? leg.markPriceFeeRateCap,
  }
}

function perpTouch(snapshot, spot, hedgeSide) {
  const perp = snapshot && snapshot.perp
  const quoted = hedgeSide === 'short' ? num(perp && perp.bid) : num(perp && perp.ask)
  if (quoted > 0) return { price: quoted, synthetic: false }
  if (spot > 0) return { price: spot, synthetic: true }
  return null
}

function perpPnl(hedge, exitPrice) {
  if (!hedge || !(hedge.size > 0) || !(hedge.fill > 0) || !(exitPrice > 0)) return 0
  return hedge.side === 'short'
    ? hedge.size * (hedge.fill - exitPrice)
    : hedge.size * (exitPrice - hedge.fill)
}

/**
 * Walk 30-minute steps from the clamped start through the last snapshot.
 * analysisAt(slice) runs only when a new analysis candle has closed.
 */
export async function walkBacktest(input) {
  const nowSec = num(input.nowSec) ?? (Date.now() / 1000)
  const gate = clampBacktest(input.snapshots, input.startDays ?? null, nowSec, input.buyDeltaDays)
  if (gate.error) return { error: gate.error, span: gate.span, ...(gate.spanNote ? { spanNote: gate.spanNote } : {}) }
  const period = input.analysisPeriodSec
  const bars = (input.bars || []).filter((bar) => {
    const ts = bar.timestampMs != null ? bar.timestampMs / 1000 : null
    return ts != null && ts >= gate.span.start && ts <= gate.span.latest
  })
  const steps = []
  for (let ts = gate.span.start; ts <= gate.span.latest + 1e-6; ts += MANAGE_SECONDS) steps.push(ts)
  const ledger = []
  const skipped = { steps: 0, reasons: {} }
  function note(reason) {
    skipped.steps += 1
    skipped.reasons[reason] = (skipped.reasons[reason] || 0) + 1
  }
  let cash = num(input.initialBalanceUsdc) > 0 ? num(input.initialBalanceUsdc) : 1000
  const book = {
    call: { open: null, consumedEpisode: null },
    put: { open: null, consumedEpisode: null },
  }
  let lastAnalysisOpen = null
  let analysisCalls = 0
  let lastSnapshot = null
  let lastSpot = null
  const model = input.model || 'black-scholes'
  const pricedCache = new Map()

  function closePackage(slot, reason, spot, snapshot, ts) {
    const held = book[slot].open
    if (!held) return
    const rows = pricedExpiry(snapshot, held.expiry, model, pricedCache).rows
    const leg = quoteLeg(held.leg, rows)
    let bid = leg.bid
    let lastBidFill = false
    if (!(bid > 0) && held.lastBid > 0) {
      bid = held.lastBid
      lastBidFill = true
    }
    if (!(bid > 0)) {
      note('The option bid is missing.')
      return
    }
    const optionPnl = held.qty * bid - held.premium
    const touch = held.hedge && held.hedge.size > 0 ? perpTouch(snapshot, spot, held.hedge.side === 'short' ? 'long' : 'short') : null
    const hedgePnl = touch ? perpPnl(held.hedge, touch.price) : 0
    cash += held.reserved + optionPnl + hedgePnl
    ledger.push({
      status: 'closed',
      reason,
      slot,
      structure: held.structure,
      side: held.side,
      strike: held.strike,
      qty: held.qty,
      optionPrice: money(bid),
      pnl: money(optionPnl + hedgePnl),
      balanceUsdc: money(cash),
      ts,
      ...(lastBidFill ? { optionFill: 'last-bid', optionFillTs: held.lastBidTs } : {}),
      ...(touch && touch.synthetic ? { perpFill: 'index' } : {}),
    })
    book[slot] = { open: null, consumedEpisode: held.episode }
  }

  function settlePackage(slot, spot, snapshot, ts) {
    const held = book[slot].open
    if (!held) return
    const value = intrinsicValue(held.leg.type, held.strike, spot)
    const optionPnl = held.qty * value - held.premium
    const touch = held.hedge && held.hedge.size > 0 ? perpTouch(snapshot, spot, held.hedge.side === 'short' ? 'long' : 'short') : null
    const hedgePnl = touch ? perpPnl(held.hedge, touch.price) : 0
    cash += held.reserved + optionPnl + hedgePnl
    ledger.push({
      status: 'closed',
      reason: 'settlement',
      slot,
      structure: held.structure,
      side: held.side,
      strike: held.strike,
      qty: held.qty,
      optionPrice: money(value),
      optionFill: 'settlement',
      settlementPrice: money(spot),
      pnl: money(optionPnl + hedgePnl),
      balanceUsdc: money(cash),
      ts,
      ...(touch && touch.synthetic ? { perpFill: 'index' } : {}),
    })
    book[slot] = { open: null, consumedEpisode: held.episode }
  }

  function flattenHedge(slot, spot, snapshot, ts, reason) {
    const held = book[slot].open
    if (!held || !held.hedge || !(held.hedge.size > 0)) return
    const touch = perpTouch(snapshot, spot, held.hedge.side === 'short' ? 'long' : 'short')
    const hedgePnl = touch ? perpPnl(held.hedge, touch.price) : 0
    cash += (held.hedge.margin || 0) + hedgePnl
    held.reserved -= held.hedge.margin || 0
    held.hedge = { side: held.hedge.side, size: 0, suspended: true, fill: null, margin: 0 }
    ledger.push({
      status: 'suspended',
      slot,
      reason,
      pnl: money(hedgePnl),
      balanceUsdc: money(cash),
      ts,
      ...(touch && touch.synthetic ? { perpFill: 'index' } : {}),
    })
  }

  function tryReopen(slot, snapshot, spot) {
    const held = book[slot].open
    if (!held || !held.hedge || !held.hedge.suspended) return
    const rows = pricedExpiry(snapshot, held.expiry, model, pricedCache).rows
    const leg = quoteLeg(held.leg, rows)
    const reference = num(leg.mark) ?? num(leg.bid)
    const atStop = valueAtSpot({
      type: held.leg.type,
      strike: held.strike,
      expiry: held.expiry,
      nowSec: snapshot.ts,
      spot: held.invalidation,
      iv: leg.iv,
    })
    const lossPer = reference != null && atStop != null ? Math.max(0, reference - atStop) : null
    const hedgeSide = held.side === 'long' ? 'short' : 'long'
    const touch = perpTouch(snapshot, spot, hedgeSide)
    if (lossPer == null || !touch) {
      note('The hedge could not be priced.')
      return
    }
    const distance = hedgeSide === 'short' ? touch.price - held.invalidation : held.invalidation - touch.price
    const perp = snapshot && snapshot.perp
    const fees = coverageFees({
      option: leg,
      perp,
      index: num(leg.index) ?? spot,
      mark: reference,
      invalidation: held.invalidation,
      valueAtInvalidation: atStop,
      perpIndex: num(perp && perp.index) ?? spot,
      perpMark: num(perp && perp.mark) ?? touch.price,
      includeBuy: false,
    })
    const size = hedgeCoinSize({ lossPerContract: lossPer, contracts: held.qty, distance, ...fees })
    const margin = size > 0 ? perpInitialMargin(input.underlying, size, spot) : Infinity
    if (!(size > 0) || !(margin <= cash)) {
      note(size > 0 ? 'Free collateral cannot reopen the perpetual.' : 'The hedge size is zero.')
      return
    }
    cash -= margin
    held.reserved += margin
    held.hedge = { side: hedgeSide, size, fill: touch.price, suspended: false, synthetic: touch.synthetic }
    ledger.push({
      status: 'reopened',
      slot,
      side: hedgeSide,
      amount: size,
      price: money(touch.price),
      balanceUsdc: money(cash),
      ...(touch.synthetic ? { perpFill: 'index' } : {}),
    })
  }

  for (const ts of steps) {
    const snapshot = snapshotAt(input.snapshots, ts)
    if (!snapshot) {
      note('No stored snapshot at this step.')
      continue
    }
    const bar = bars.find((row) => {
      const rowTs = row.timestampMs != null ? row.timestampMs / 1000 : null
      return rowTs != null && Math.abs(rowTs - ts) < 1
    }) || {
      timestampMs: ts * 1000,
      open: indexOf(snapshot, null),
      high: indexOf(snapshot, null),
      low: indexOf(snapshot, null),
      close: indexOf(snapshot, null),
    }
    const spot = indexOf(snapshot, bar)
    lastSnapshot = snapshot
    lastSpot = spot
    for (const slot of ['call', 'put']) {
      const held = book[slot].open
      if (!held) continue
      const rows = pricedExpiry(snapshot, held.expiry, model, pricedCache).rows
      const leg = quoteLeg(held.leg, rows)
      if (num(held.expiry) > 0 && ts > num(held.expiry)) {
        const published = num(snapshot.settlementPrice)
        const printedAfter = num(snapshot.ts) > num(held.expiry)
        if (published > 0 || printedAfter) {
          settlePackage(slot, published > 0 ? published : spot, snapshot, ts)
          continue
        }
      }
      const intrinsic = intrinsicValue(held.leg.type, held.strike, spot)
      if (leg.bid > 0) {
        held.lastBid = leg.bid
        held.lastBidTs = num(snapshot.ts)
        held.awaitingSettlement = false
      } else if (held.lastBid > 0 && held.lastBid >= intrinsic) {
        closePackage(slot, 'no-bid', spot, snapshot, ts)
        continue
      } else if (intrinsic > 0) {
        held.awaitingSettlement = true
      }
      if (held.invalidated) continue
      const decision = barDecision(held, bar, ts, closeIsFavourable(leg))
      if (!decision) continue
      if (decision.action === 'close') {
        if (held.awaitingSettlement && !(leg.bid > 0)) {
          if (decision.reason === 'invalidation') {
            flattenHedge(slot, spot, snapshot, ts, 'invalidation')
            held.invalidated = true
          }
          continue
        }
        closePackage(slot, decision.reason, spot, snapshot, ts)
        continue
      }
      if ((decision.action === 'suspend' || decision.action === 'reopen') && held.hedge && held.hedge.size > 0) {
        flattenHedge(slot, spot, snapshot, ts, 'strike')
      }
      if (decision.action === 'reopen') tryReopen(slot, snapshot, spot)
    }

    const due = analysisDue(input.analysisCandles || [], period, ts, lastAnalysisOpen)
    if (!due.due) continue
    const slice = due.closed.slice(-input.candleCount)
    analysisCalls += 1
    const analyzed = await input.analysisAt(slice, ts)
    lastAnalysisOpen = due.open
    if (!analyzed || analyzed.error) continue
    const route = analyzed.route
    if (!route || route.skip) {
      if (route && route.skip) {
        for (const slot of ['call', 'put']) {
          if (!book[slot].open) book[slot].consumedEpisode = null
        }
      }
      continue
    }
    const slot = route.slot
    if (book[slot].open) {
      if (route.entry > 0) book[slot].open.entry = route.entry
      if (route.invalidation != null) book[slot].open.invalidation = route.invalidation
      if (route.target != null) book[slot].open.target = route.target
      continue
    }
    const key = episodeKey({ analysisType: input.analysisType, pattern: route.pattern, side: route.side })
    if (book[slot].consumedEpisode === key) {
      note('This pattern episode was already traded.')
      continue
    }
    if ((bar.low != null && route.side === 'long' && bar.low <= route.invalidation)
      || (bar.high != null && route.side === 'short' && bar.high >= route.invalidation)) {
      note('The path has already traded through the invalidation.')
      continue
    }
    const expiryPick = selectExpiry(snapshot.tickers || [], ts, input.buyDeltaDays)
    if (!expiryPick) {
      note('No listed expiry on or after the buy date.')
      continue
    }
    const pricedBook = pricedExpiry(snapshot, expiryPick.expiry, model, pricedCache)
    if (pricedBook.error) {
      note(pricedBook.error)
      continue
    }
    const picked = selectLongLeg({ ...route, expiry: expiryPick.expiry }, pricedBook.rows || [])
    if (picked.error) {
      note(picked.error)
      continue
    }
    const priced = legIsPriced(picked.leg)
    if (!priced.ok) {
      note(priced.reason)
      continue
    }
    if (!deltaAllowed(picked.leg, input.competition)) {
      note('The option is outside the competition delta band.')
      continue
    }
    const through = priceThroughStrike(route.side, picked.leg.strike, spot)
    const atStop = valueAtSpot({
      type: picked.leg.type,
      strike: picked.leg.strike,
      expiry: picked.leg.expiry,
      nowSec: ts,
      spot: route.invalidation,
      iv: picked.leg.iv,
    })
    const lossPer = atStop == null ? null : Math.max(0, picked.leg.ask - atStop)
    const hedgeSide = route.side === 'long' ? 'short' : 'long'
    const touch = perpTouch(snapshot, spot, hedgeSide)
    const stop = touch ? perpStop(hedgeSide === 'short' ? 'sell' : 'buy', touch.price, picked.leg.strike) : null
    const hedgeOn = !through && stop != null
    const distance = !touch ? 0 : (hedgeSide === 'short' ? touch.price - route.invalidation : route.invalidation - touch.price)
    const perp = snapshot && snapshot.perp
    const fees = coverageFees({
      option: picked.leg,
      perp,
      index: num(picked.leg.index) ?? spot,
      mark: num(picked.leg.mark) ?? picked.leg.ask,
      invalidation: route.invalidation,
      valueAtInvalidation: atStop,
      perpIndex: num(perp && perp.index) ?? spot,
      perpMark: num(perp && perp.mark) ?? (touch && touch.price),
      includeBuy: true,
    })
    const fitted = fitPackage({
      currency: input.underlying,
      ask: picked.leg.ask,
      lossPerContract: lossPer ?? 0,
      distance,
      spot,
      budget: cash * ((input.percent ?? 5) / 100),
      hedgeRequired: hedgeOn,
      amountStep: picked.leg.amountStep,
      minimumAmount: picked.leg.minimumAmount,
      ...fees,
    })
    if (!(fitted.qty > 0)) {
      note(fitted.reason || 'Collateral cannot cover the option and the perpetual.')
      continue
    }
    const premium = fitted.qty * picked.leg.ask
    const margin = fitted.margin || 0
    cash -= premium + margin
    const hedge = hedgeOn
      ? {
        side: hedgeSide,
        size: fitted.hedgeSize,
        fill: touch.price,
        suspended: false,
        margin,
        synthetic: touch.synthetic,
        stop,
      }
      : { side: hedgeSide, size: 0, suspended: true, margin: 0 }
    book[slot] = {
      open: {
        ...route,
        leg: { ...picked.leg, fill: picked.leg.ask },
        strike: picked.leg.strike,
        expiry: picked.leg.expiry,
        qty: fitted.qty,
        premium,
        reserved: premium + margin,
        openedAtSec: ts,
        sellDeltaDays: input.sellDeltaDays,
        lastBid: picked.leg.bid > 0 ? picked.leg.bid : null,
        lastBidTs: picked.leg.bid > 0 ? num(snapshot.ts) : null,
        episode: key,
        hedge,
      },
      consumedEpisode: key,
    }
    ledger.push({
      status: 'opened',
      slot,
      structure: route.structure,
      side: route.side,
      strike: picked.leg.strike,
      qty: fitted.qty,
      optionPrice: money(picked.leg.ask),
      hedgeSize: hedge.size,
      balanceUsdc: money(cash),
      ts,
      ...(hedge.synthetic ? { perpFill: 'index' } : {}),
    })
  }

  let bookValue = cash
  for (const slot of ['call', 'put']) {
    const held = book[slot].open
    if (!held) continue
    const rows = lastSnapshot ? pricedExpiry(lastSnapshot, held.expiry, model, pricedCache).rows : []
    const leg = quoteLeg(held.leg, rows)
    const currentBid = leg.bid > 0 ? leg.bid : null
    const latestBid = currentBid ?? (held.lastBid > 0 ? held.lastBid : null)
    const intrinsic = intrinsicValue(held.leg.type, held.strike, lastSpot)
    const price = currentBid ?? (intrinsic > 0 ? intrinsic : (latestBid ?? 0))
    const optionFill = currentBid > 0 ? 'bid' : (intrinsic > 0 ? 'intrinsic' : 'last-bid')
    const touch = held.hedge && held.hedge.size > 0
      ? perpTouch(lastSnapshot, lastSpot, held.hedge.side === 'short' ? 'long' : 'short')
      : null
    const hedgePnl = touch ? perpPnl(held.hedge, touch.price) : 0
    const optionValue = held.qty * price
    bookValue += optionValue + (held.hedge && held.hedge.margin || 0) + hedgePnl
    ledger.push({
      status: 'open',
      slot,
      structure: held.structure,
      side: held.side,
      strike: held.strike,
      qty: held.qty,
      optionPrice: money(price),
      optionValue: money(optionValue),
      intrinsic: money(intrinsic),
      optionFill,
      ...(latestBid > 0 ? { latestBid: money(latestBid), ...(currentBid > 0 ? {} : { optionFillTs: held.lastBidTs }) } : {}),
      ...(held.hedge && held.hedge.size > 0 ? { hedgePnl: money(hedgePnl) } : {}),
      balanceUsdc: money(cash),
      ts: lastSnapshot ? num(lastSnapshot.ts) : null,
    })
  }
  return {
    mode: 'backtest',
    span: gate.span,
    ...(gate.spanNote ? { spanNote: gate.spanNote } : {}),
    ledger,
    skipped,
    analysisCalls,
    finalBalanceUsdc: String(money(cash)),
    bookValueUsdc: String(money(bookValue)),
  }
}
