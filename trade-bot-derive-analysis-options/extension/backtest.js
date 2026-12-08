/*
 * Paper walk over stored Derive snapshots.
 * Buys pay the stored ask. Sells receive the stored bid.
 */

import { packageCoverageFees, packageLoss, packageMove, priceSnapshotChain, priceSurfaceChain, venueRows } from './price.js'
import { perpInitialMargin } from './margin.js'
import {
  calendarExit,
  closeIsFavourable,
  entrySlot,
  episodeKey,
  exitPrice,
  hedgeAttach,
  hedgeBar,
  hedgeCoinSize,
  hedgeFromQty,
  intrinsicValue,
  spreadIsPriced,
  num,
  applySameDirection,
  positionConflict,
  positionIsInside,
  routeStructure,
  optionTargetPrice,
  selectExpiry,
  selectLegs,
  selectSurfaceLegs,
  sizeContracts,
  snapshotAt,
  snapshotSpan,
  spanCoversBuyWindow,
  underlyingExit,
  utcDayStart,
} from './select.js'

function money(value) {
  return Number(Number(value).toFixed(6))
}

function optionFill(leg, quantity, price) {
  return {
    instrumentName: leg.instrumentName,
    type: leg.type,
    strike: leg.strike,
    expiry: leg.expiry,
    quantity,
    price: money(price),
  }
}

function splitFills(legs, quantity, priceOf) {
  const bought = []
  const sold = []
  for (const leg of legs) {
    const fill = optionFill(leg, quantity, priceOf(leg))
    if (leg.action === 'buy') bought.push(fill)
    else sold.push(fill)
  }
  return { bought, sold }
}

function closeCash(legs, quantity, quotes) {
  let cash = 0
  for (const leg of legs) {
    const quote = quotes.get(legKey(leg))
    if (!quote) return null
    if (leg.action === 'buy') cash += quantity * quote.bid
    else cash -= quantity * quote.ask
  }
  return cash
}

function legKey(leg) {
  return `${leg.type}|${leg.strike}|${leg.expiry}`
}

function quoteMap(rows) {
  const map = new Map()
  for (const row of rows || []) {
    map.set(`${row.type}|${row.strike}|${row.expiry}`, row)
  }
  return map
}

function refreshLegs(legs, rows) {
  const quotes = quoteMap(rows)
  return legs.map((leg) => {
    const quote = quotes.get(legKey(leg))
    if (!quote) return { ...leg, bid: null, ask: null, modelPrice: null, side: null }
    return {
      ...leg,
      bid: num(quote.bid),
      ask: num(quote.ask),
      mark: num(quote.mark) ?? leg.mark,
      modelPrice: num(quote.modelPrice),
      side: quote.side ?? null,
      iv: num(quote.iv) ?? leg.iv,
      index: num(quote.index) ?? leg.index,
      takerFeeRate: num(quote.takerFeeRate) ?? leg.takerFeeRate,
      baseFee: num(quote.baseFee) ?? leg.baseFee,
      markPriceFeeRateCap: num(quote.markPriceFeeRateCap) ?? leg.markPriceFeeRateCap,
    }
  })
}

function candleNumber(index) {
  return index + 1
}

export function refuseShortTape(snapshots, buyDeltaDays) {
  const span = snapshotSpan(snapshots)
  if (!spanCoversBuyWindow(span, buyDeltaDays)) {
    return {
      error: `Backtest needs at least ${buyDeltaDays} days of stored Derive snapshots.`,
      span,
    }
  }
  return { span }
}

function markToMarket(position, quotes) {
  const close = closeCash(position.legs, position.qty, quotes)
  if (close == null) return 0
  if (position.structure === 'iron-condor') return position.entryCredit + close
  return close - position.debit
}

/**
 * Walk candles that sit inside the stored span.
 * analysisAt(index, slice) returns { analysis, idea } or { error }.
 */
export async function walkBacktest(input) {
  const gate = refuseShortTape(input.snapshots, input.buyDeltaDays)
  if (gate.error) return { error: gate.error, span: gate.span }
  const initial = num(input.initialBalanceUsdc) || 1000
  const rows = input.candles
  const start = Number.isInteger(input.startIndex) ? input.startIndex : Math.min(40, Math.max(10, Math.floor(rows.length / 5)))
  let cash = initial
  let reserved = 0
  const positions = new Map()
  const consumed = new Map()
  const ledger = []
  const balanceSeries = []
  const reasonCounts = new Map()
  let walked = 0
  let analysisErrors = 0
  let analysisError = ''
  function noteSkip(reason) {
    const text = String(reason || 'No clear trade idea.')
    reasonCounts.set(text, (reasonCounts.get(text) || 0) + 1)
  }
  function noteAnalysis(reason) {
    analysisErrors += 1
    if (!analysisError) analysisError = String(reason || 'Analysis failed.')
  }
  function equity(mark) {
    return cash + reserved + (mark || 0)
  }
  function pushOpen(index, built, bar) {
    const fills = splitFills(built.legs, built.qty, (leg) => (leg.action === 'buy' ? leg.ask : leg.bid))
    ledger.push({
      status: 'opened',
      candle: candleNumber(index),
      reason: 'open',
      structure: built.structure,
      side: built.side,
      target: built.target,
      ...(built.optionTarget != null ? { optionTarget: built.optionTarget } : {}),
      invalidation: built.invalidation,
      rangeLow: built.rangeLow,
      rangeHigh: built.rangeHigh,
      entryTimeMs: bar.timestampMs ?? null,
      exitTimeMs: null,
      barsHeld: 0,
      qty: built.qty,
      netPremium: money(built.netPremium * built.qty),
      pnl: 0,
      balanceUsdc: money(equity(0)),
      bought: fills.bought,
      sold: fills.sold,
      underlying: input.underlying,
      ...(built.pattern ? { pattern: built.pattern } : {}),
    })
  }
  function pushClose(index, reason, bar, pnl, held) {
    const quotes = held.quotes
    const exitLegs = held.legs.map((leg) => {
      const quote = quotes.get(legKey(leg))
      const price = leg.action === 'buy' ? quote.bid : quote.ask
      return optionFill(leg, held.qty, price)
    })
    const bought = exitLegs.filter((_, i) => held.legs[i].action === 'sell')
    const sold = exitLegs.filter((_, i) => held.legs[i].action === 'buy')
    ledger.push({
      status: 'closed',
      candle: candleNumber(index),
      reason,
      structure: held.structure,
      side: held.side,
      target: held.target,
      invalidation: held.invalidation,
      rangeLow: held.rangeLow,
      rangeHigh: held.rangeHigh,
      entryTimeMs: held.entryTimeMs,
      exitTimeMs: bar.timestampMs ?? null,
      barsHeld: index - held.openedAt,
      qty: held.qty,
      netPremium: money(pnl),
      pnl: money(pnl),
      balanceUsdc: money(cash),
      bought,
      sold,
      underlying: input.underlying,
      ...(held.pattern ? { pattern: held.pattern } : {}),
    })
  }
  for (let i = start; i < rows.length; i += 1) {
    const bar = rows[i]
    const ts = bar.timestampMs != null ? bar.timestampMs / 1000 : null
    if (ts == null || ts < gate.span.earliest || ts > gate.span.latest) continue
    const snapshot = snapshotAt(input.snapshots, ts)
    walked += 1
    const flatAtStart = positions.size === 0
    if (!snapshot) {
      if (flatAtStart) noteSkip('No stored snapshot at this candle.')
      balanceSeries.push(money(equity(0)))
      continue
    }
    function marksFor(reason, held) {
      if (input.surface && reason !== 'sell-delta') return { rows: venueRows(snapshot, held.expiry), source: 'venue' }
      if (input.surface) return priceSurfaceChain(snapshot, ts, held.expiry, { buyDeltaDays: input.buyDeltaDays })
      return priceSnapshotChain(snapshot, input.model, held.expiry)
    }
    function closeHeld(reason, held, spotNow) {
      const chain = marksFor(reason, held)
      if (chain.error) return chain.error
      const live = refreshLegs(held.legs, chain.rows)
      const quotes = quoteMap(live)
      const proceeds = closeProceeds(held, quotes, spotNow ?? num(bar.close))
      if (proceeds == null) return 'A close quote is missing.'
      const pnl = held.structure === 'iron-condor'
        ? held.entryCredit + proceeds
        : proceeds - held.debit
      cash += held.reserved + pnl
      reserved -= held.reserved
      if (held.hedge && held.hedge.size > 0) {
        cash += held.hedge.margin
        reserved -= held.hedge.margin
      }
      held.quotes = quotes
      pushClose(i, reason, bar, pnl, held)
      return null
    }
    for (const [slot, held] of [...positions]) {
      const level = underlyingExit(held, bar)
      let favourable = false
      if (!level) {
        const mark = input.surface
          ? priceSurfaceChain(snapshot, ts, held.expiry, { buyDeltaDays: input.buyDeltaDays })
          : priceSnapshotChain(snapshot, input.model, held.expiry)
        if (!mark.error) {
          const live = refreshLegs(held.legs, mark.rows)
          held.quotes = quoteMap(live)
          favourable = closeIsFavourable(live)
        }
      }
      const timed = calendarExit(held, ts, favourable)
      const reason = level || timed
      const closeBook = reason ? marksFor(reason, held) : null
      const closeQuotes = closeBook && !closeBook.error ? quoteMap(refreshLegs(held.legs, closeBook.rows)) : null
      const spotNow = num(bar.close)
      if (num(held.expiry) > 0 && ts >= num(held.expiry)) {
        const published = num(snapshot.settlementPrice)
        const printedAfter = num(snapshot.ts) > num(held.expiry)
        if (published > 0 || printedAfter) {
          const settleSpot = published > 0 ? published : spotNow
          const proceeds = settlementProceeds(held.legs, held.qty, settleSpot)
          const pnl = held.structure === 'iron-condor'
            ? held.entryCredit + proceeds
            : proceeds - held.debit
          cash += held.reserved + pnl
          if (held.hedge && held.hedge.size > 0) cash += held.hedge.margin
          reserved -= held.reserved
          if (held.hedge && held.hedge.margin > 0) reserved -= held.hedge.margin
          pushClose(i, 'settlement', bar, pnl, { ...held, quotes: settlementQuotes(held.legs, settleSpot) })
          positions.delete(slot)
          continue
        }
      }
      if (reason && closeQuotes && closeProceeds(held, closeQuotes, spotNow) != null) {
        const failed = closeHeld(reason, held, spotNow)
        if (failed) noteSkip(failed)
        else {
          positions.delete(slot)
          continue
        }
      } else if (reason) {
        held.awaitingSettlement = true
      }
      const move = hedgeBar(held, bar)
      if (move && move.action === 'suspend' && held.hedge && held.hedge.size > 0) {
        cash += held.hedge.margin
        reserved -= held.hedge.margin
        held.hedge = { ...held.hedge, size: 0, margin: 0, suspended: true }
      } else if (move && move.action === 'reopen' && held.hedge && held.hedge.suspended) {
        const marked = marksFor('entry', held)
        const legs = marked.error ? held.legs : refreshLegs(held.legs, marked.rows)
        const reopened = reopenSize(held, legs, snapshot && snapshot.perp, spotNow, ts, input.underlying)
        if (!(reopened.size > 0)) noteSkip(reopened.reason)
        else if (!(reopened.margin > 0) || reopened.margin > cash + 1e-8) noteSkip('Free collateral cannot reopen the perpetual.')
        else {
          cash -= reopened.margin
          reserved += reopened.margin
          held.hedge = { ...held.hedge, size: reopened.size, margin: reopened.margin, suspended: false }
        }
      }
    }
    const slice = rows.slice(0, i + 1)
    const analyzed = await input.analysisAt(i, slice)
    if (analyzed && analyzed.error) {
      if (flatAtStart) noteAnalysis(analyzed.error)
    } else if (analyzed) {
      const spot = num(bar.close)
      const route = routeStructure({
        analysisType: input.analysisType,
        analysis: analyzed.analysis,
        idea: analyzed.idea,
        spot,
      })
      const slotForRoute = entrySlot({ analysisType: input.analysisType, pattern: route.pattern })
      let breakoutCloseFailed = false
      if (route.phase === 'breakout') {
        const held = positions.get(slotForRoute)
        if (held && positionIsInside(held)) {
          const failed = closeHeld('breakout', held)
          if (failed) {
            noteSkip(failed)
            breakoutCloseFailed = true
          } else positions.delete(slotForRoute)
        }
      }
      if (!breakoutCloseFailed && !route.skip) {
        for (const [heldSlot, held] of [...positions]) {
          const reason = positionConflict(held, route)
          if (!reason) continue
          const failed = closeHeld(reason, held)
          if (failed) noteSkip(failed)
          else positions.delete(heldSlot)
        }
      }
      if (!breakoutCloseFailed && route.skip) {
        for (const [slot, key] of [...consumed]) {
          if (key && !positions.has(slot)) consumed.delete(slot)
        }
        if (flatAtStart || route.phase === 'breakout') noteSkip(route.reason)
      } else if (!breakoutCloseFailed) {
        const slot = slotForRoute
        const key = episodeKey({
          analysisType: input.analysisType,
          pattern: route.pattern,
          side: route.side,
        })
        const sameSideOpen = [...positions.values()].filter((held) => (
          held.side === route.side && (route.side === 'long' || route.side === 'short')
        ))
        if (sameSideOpen.length && !positions.has(slot)) {
          const moved = sameSideOpen.some((held) => applySameDirection(held, route))
          noteSkip(moved
            ? 'The open options stay in this direction. The stop and target move to the new idea.'
            : 'The open options are already in this direction.')
        } else if (positions.has(slot)) {
          const held = positions.get(slot)
          if (held && applySameDirection(held, route)) {
            noteSkip('The open options stay in this direction. The stop and target move to the new idea.')
          } else {
            noteSkip(input.analysisType === 'chart_patterns'
              ? 'This chart pattern already has an entry.'
              : 'This analysis already has an entry.')
          }
        } else if ([...positions.keys()].some((heldSlot) => heldSlot !== slot)) {
          noteSkip('An open structure is still on this market.')
        } else if (consumed.get(slot) === key) {
          noteSkip('This pattern episode was already traded.')
        } else {
          if (consumed.has(slot)) consumed.delete(slot)
          const opened = tryOpen({
            route,
            snapshot,
            perp: snapshot.perp,
            spot,
            nowSec: ts,
            model: input.model,
            competition: input.competition,
            percent: input.percent,
            collateral: cash,
            underlying: input.underlying,
            buyDeltaDays: input.buyDeltaDays,
            surface: input.surface,
            targetRangePercent: input.targetRangePercent,
          })
          if (opened.error) noteSkip(opened.error)
          else {
            const unit = opened.netPremium
            const debit = opened.structure === 'iron-condor' ? 0 : -unit * opened.qty
            const credit = opened.structure === 'iron-condor' ? unit * opened.qty : 0
            const hedgeMargin = opened.hedge && opened.hedge.margin > 0 ? opened.hedge.margin : 0
            const optionRisk = opened.risk * opened.qty
            reserved += optionRisk + hedgeMargin
            cash -= optionRisk + hedgeMargin
            positions.set(slot, {
              ...opened,
              phase: opened.phase || null,
              qty: opened.qty,
              debit,
              entryCredit: credit,
              reserved: optionRisk,
              openedAt: i,
              openedAtSec: ts,
              entryTimeMs: bar.timestampMs ?? null,
              sellDeltaDays: input.sellDeltaDays,
              expiry: opened.expiry,
              quotes: quoteMap(opened.legs),
            })
            consumed.set(slot, key)
            pushOpen(i, opened, bar)
          }
        }
      }
    }
    let mark = 0
    for (const held of positions.values()) {
      if (held.quotes) mark += markToMarket(held, held.quotes)
    }
    balanceSeries.push(money(equity(mark)))
  }
  for (const held of positions.values()) {
    const mark = held.quotes ? markToMarket(held, held.quotes) : 0
    const still = splitFills(held.legs, held.qty, (leg) => (leg.action === 'buy' ? leg.ask : leg.bid))
    ledger.push({
      status: 'open',
      candle: rows.length,
      reason: null,
      structure: held.structure,
      side: held.side,
      target: held.target,
      ...(held.optionTarget != null ? { optionTarget: held.optionTarget } : {}),
      invalidation: held.invalidation,
      rangeLow: held.rangeLow,
      rangeHigh: held.rangeHigh,
      entryTimeMs: held.entryTimeMs,
      exitTimeMs: null,
      barsHeld: rows.length - 1 - held.openedAt,
      qty: held.qty,
      netPremium: money(held.netPremium * held.qty),
      pnl: money(mark),
      balanceUsdc: money(cash),
      bought: still.bought,
      sold: still.sold,
      underlying: input.underlying,
      ...(held.pattern ? { pattern: held.pattern } : {}),
    })
  }
  const finalBalance = balanceSeries.length ? balanceSeries[balanceSeries.length - 1] : initial
  const reasons = {}
  for (const [reason, count] of reasonCounts) reasons[reason] = count
  return {
    mode: 'backtest',
    model: input.model,
    span: gate.span,
    ledger,
    skipped: {
      bars: walked,
      analysisErrors,
      ...(analysisError ? { analysisError } : {}),
      reasons,
    },
    balanceSeries,
    initialBalanceUsdc: String(initial),
    finalBalanceUsdc: String(finalBalance),
    finalBalanceRatioPct: initial > 0 ? Number(((finalBalance / initial) * 100).toFixed(4)) : null,
    pctProfit: initial > 0 ? Number((((finalBalance - initial) / initial) * 100).toFixed(4)) : null,
  }
}

function closeProceeds(held, quotes, spot) {
  let cash = 0
  for (const leg of held.legs) {
    const quote = quotes.get(legKey(leg)) || {}
    const priced = {
      ...leg,
      bid: num(quote.bid),
      ask: num(quote.ask),
      modelPrice: num(quote.modelPrice),
    }
    const exit = exitPrice(priced, spot)
    if (exit.held || exit.price == null) return null
    cash += (leg.action === 'buy' ? exit.price : -exit.price) * held.qty
  }
  return cash
}

function settlementProceeds(legs, qty, spot) {
  let cash = 0
  for (const leg of legs) {
    const intrinsic = intrinsicValue(leg.type, leg.strike, spot)
    cash += (leg.action === 'buy' ? intrinsic : -intrinsic) * qty
  }
  return cash
}

function settlementQuotes(legs, spot) {
  const map = new Map()
  for (const leg of legs) {
    const price = intrinsicValue(leg.type, leg.strike, spot)
    map.set(legKey(leg), { bid: price, ask: price })
  }
  return map
}

function reopenSize(held, legs, perp, spot, nowSec, currency) {
  const stop = num(held.invalidation)
  const touch = held.hedge.side === 'short' ? num(perp && perp.bid) || spot : num(perp && perp.ask) || spot
  const distance = held.hedge.side === 'short' ? touch - stop : stop - touch
  const move = packageMove(legs, held.invalidation, nowSec)
  if (move == null) return { size: 0, margin: 0, reason: 'The hedge size is zero.' }
  const fees = packageCoverageFees({
    legs,
    perp,
    spot,
    invalidation: held.invalidation,
    nowSec,
    includeOpen: false,
  })
  const optionFee = fees.optionFeePerContract > 0 ? fees.optionFeePerContract : 0
  const perpFee = fees.perpFeePerCoin > 0 ? fees.perpFeePerCoin : 0
  const loss = move > 0 ? move : 0
  if ((!(loss > 0) && !(optionFee > 0)) || !(distance > 0)) return { size: 0, margin: 0, reason: 'The hedge size is zero.' }
  if (!(distance > perpFee)) {
    return { size: 0, margin: 0, reason: 'The perpetual fees are larger than the move to the invalidation.' }
  }
  const size = hedgeCoinSize({
    lossPerContract: loss,
    contracts: held.qty,
    distance,
    optionFeePerContract: optionFee,
    perpFeePerCoin: perpFee,
  })
  if (!(size > 0)) return { size: 0, margin: 0, reason: 'The hedge size is zero.' }
  const margin = perpInitialMargin(currency, size, spot)
  if (!Number.isFinite(margin)) return { size: 0, margin: 0, reason: 'The hedge size is zero.' }
  return { size, margin, reason: 'The hedge size is zero.' }
}

function sizedLegs(structure, picked, input) {
  const loss = packageLoss(picked.legs, input.route && input.route.invalidation, input.nowSec)
  const fees = packageCoverageFees({
    legs: picked.legs,
    perp: input.perp || (input.snapshot && input.snapshot.perp),
    spot: input.spot,
    invalidation: input.route && input.route.invalidation,
    nowSec: input.nowSec,
    includeOpen: true,
  })
  const attach = hedgeAttach({
    structure,
    side: input.route && input.route.side,
    legs: picked.legs,
    spot: input.spot,
    invalidation: input.route && input.route.invalidation,
    lossPerContract: loss,
    currency: input.underlying,
    ...fees,
  })
  if (attach && attach.reason) return { error: attach.reason }
  const sized = sizeContracts({
    structure,
    legs: picked.legs,
    percent: input.percent,
    collateral: input.collateral,
    currency: input.underlying,
    hedgePerUnit: attach && attach.perUnit,
  })
  if (!(sized.qty > 0)) return { error: sized.reason || 'Collateral cannot buy one contract.' }
  return { sized, hedge: hedgeFromQty(attach, sized.qty, input.underlying, input.spot) }
}

function strikeAnchor(input) {
  const entry = input.route && num(input.route.entry)
  return entry != null && entry > 0 ? entry : input.spot
}

function tryOpen(input) {
  const expiryPick = selectExpiry(input.snapshot.tickers || [], input.nowSec, input.buyDeltaDays)
  if (!expiryPick) return { error: 'No listed expiry on or after the buy date.' }
  const anchor = strikeAnchor(input)
  const strikeTarget = input.route && input.route.target != null
    ? optionTargetPrice(anchor, input.route.target, input.targetRangePercent)
    : null
  const selectRoute = (structure) => ({
    ...input.route,
    structure,
    expiry: expiryPick.expiry,
    ...(strikeTarget != null ? { target: strikeTarget } : {}),
  })
  const openedFrom = (structure, picked, sized, extra) => ({
    ...input.route,
    structure,
    expiry: expiryPick.expiry,
    expiryShifted: expiryPick.shifted,
    legs: picked.legs,
    qty: sized.qty,
    risk: sized.risk,
    netPremium: sized.netPremium,
    ...(extra && extra.hedge ? { hedge: extra.hedge } : {}),
    ...(strikeTarget != null ? {
      optionTarget: strikeTarget,
      targetRangePercent: input.targetRangePercent == null ? 100 : input.targetRangePercent,
    } : {}),
    ...extra,
  })
  if (input.surface) {
    const priced = priceSurfaceChain(input.snapshot, input.nowSec, expiryPick.expiry, { buyDeltaDays: input.buyDeltaDays })
    if (priced.error) return { error: priced.error }
    const attemptSurface = (structure) => {
      const picked = selectSurfaceLegs(selectRoute(structure), priced.rows, anchor, { competition: input.competition })
      if (picked.error) return picked
      const fitted = sizedLegs(structure, picked, input)
      if (fitted.error) return fitted
      return openedFrom(structure, picked, fitted.sized, { priceSource: 'surface', model: priced.model, hedge: fitted.hedge })
    }
    const firstSurface = attemptSurface(input.route.structure)
    if (!firstSurface.error) return firstSurface
    if (input.route.allowStrangle) {
      const secondSurface = attemptSurface('strangle')
      if (!secondSurface.error) return secondSurface
      return { error: secondSurface.error || firstSurface.error }
    }
    return firstSurface
  }
  const priced = input.pricedRows
    ? { source: input.priceSource || 'snapshot', rows: input.pricedRows.filter((row) => num(row.expiry) === expiryPick.expiry) }
    : priceSnapshotChain(input.snapshot, input.model, expiryPick.expiry)
  if (priced.error) return { error: priced.error }
  const chain = input.competition
    ? priced.rows.filter((row) => {
      const delta = Math.abs(num(row.delta) ?? NaN)
      return delta >= 0.1 && delta <= 0.6
    })
    : priced.rows
  const attempt = (structure) => {
    const picked = selectLegs(selectRoute(structure), chain, anchor)
    if (picked.error) return picked
    const pricedLegs = spreadIsPriced(picked.legs)
    if (!pricedLegs.ok) return { error: pricedLegs.reason }
    const fitted = sizedLegs(structure, picked, input)
    if (fitted.error) return fitted
    return openedFrom(structure, picked, fitted.sized, {
      priceSource: input.priceSource === 'live' ? 'live' : priced.source,
      hedge: fitted.hedge,
    })
  }
  const first = attempt(input.route.structure)
  if (!first.error) return first
  if (input.route.allowStrangle) {
    const second = attempt('strangle')
    if (!second.error) return second
    return { error: second.error || first.error }
  }
  return first
}

export { tryOpen }
