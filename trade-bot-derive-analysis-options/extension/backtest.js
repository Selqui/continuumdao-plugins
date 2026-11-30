/*
 * Paper walk over stored Derive snapshots.
 * Buys pay the stored ask. Sells receive the stored bid.
 */

import { priceSnapshotChain } from './price.js'
import {
  calendarExit,
  closeIsFavourable,
  episodeKey,
  legsArePriced,
  num,
  routeStructure,
  selectExpiry,
  selectLegs,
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
      modelPrice: num(quote.modelPrice),
      side: quote.side ?? null,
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
  let position = null
  let consumed = null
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
      ...(built.pattern ? { pattern: built.pattern } : {}),
    })
  }
  function pushClose(index, reason, bar, pnl) {
    const quotes = position.quotes
    const exitLegs = position.legs.map((leg) => {
      const quote = quotes.get(legKey(leg))
      const price = leg.action === 'buy' ? quote.bid : quote.ask
      return optionFill(leg, position.qty, price)
    })
    const bought = exitLegs.filter((_, i) => position.legs[i].action === 'sell')
    const sold = exitLegs.filter((_, i) => position.legs[i].action === 'buy')
    ledger.push({
      status: 'closed',
      candle: candleNumber(index),
      reason,
      structure: position.structure,
      side: position.side,
      target: position.target,
      invalidation: position.invalidation,
      rangeLow: position.rangeLow,
      rangeHigh: position.rangeHigh,
      entryTimeMs: position.entryTimeMs,
      exitTimeMs: bar.timestampMs ?? null,
      barsHeld: index - position.openedAt,
      qty: position.qty,
      netPremium: money(pnl),
      pnl: money(pnl),
      balanceUsdc: money(cash),
      bought,
      sold,
      ...(position.pattern ? { pattern: position.pattern } : {}),
    })
  }
  for (let i = start; i < rows.length; i += 1) {
    const bar = rows[i]
    const ts = bar.timestampMs != null ? bar.timestampMs / 1000 : null
    if (ts == null || ts < gate.span.earliest || ts > gate.span.latest) continue
    const snapshot = snapshotAt(input.snapshots, ts)
    walked += 1
    const flatAtStart = !position
    if (!snapshot) {
      if (flatAtStart) noteSkip('No stored snapshot at this candle.')
      balanceSeries.push(money(equity(0)))
      continue
    }
    let mark = 0
    if (position) {
      const chain = priceSnapshotChain(snapshot, input.model, position.expiry)
      if (chain.error) {
        noteSkip(chain.error)
      } else {
        const live = refreshLegs(position.legs, chain.rows)
        const quotes = quoteMap(live)
        position.quotes = quotes
        const level = underlyingExit(position, bar)
        const favourable = closeIsFavourable(live)
        const timed = calendarExit(position, ts, favourable)
        const reason = level || timed
        if (reason && closeCash(position.legs, position.qty, quotes) != null) {
          const proceeds = closeCash(position.legs, position.qty, quotes)
          const pnl = position.structure === 'iron-condor'
            ? position.entryCredit + proceeds
            : proceeds - position.debit
          cash += reserved + pnl
          reserved = 0
          pushClose(i, reason, bar, pnl)
          position = null
        } else if (utcDayStart(ts) >= utcDayStart(position.openedAtSec) + position.sellDeltaDays * 86400 && !favourable) {
          position.awaitingForce = true
        }
      }
    }
    if (!position) {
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
        if (route.skip) {
          if (consumed) consumed = null
          if (flatAtStart) noteSkip(route.reason)
        } else {
          const key = episodeKey({
            analysisType: input.analysisType,
            pattern: route.pattern,
            side: route.side,
          })
          if (consumed === key) {
            noteSkip('This pattern episode was already traded.')
          } else if (consumed && consumed !== key) {
            consumed = null
          }
          if (consumed !== key) {
            const opened = tryOpen({
              route,
              snapshot,
              spot,
              nowSec: ts,
              model: input.model,
              competition: input.competition,
              percent: input.percent,
              collateral: cash,
              underlying: input.underlying,
              buyDeltaDays: input.buyDeltaDays,
            })
            if (opened.error) noteSkip(opened.error)
            else {
              const unit = opened.netPremium
              const debit = opened.structure === 'iron-condor' ? 0 : -unit * opened.qty
              const credit = opened.structure === 'iron-condor' ? unit * opened.qty : 0
              const risk = opened.risk * opened.qty
              reserved = risk
              cash -= risk
              position = {
                ...opened,
                qty: opened.qty,
                debit,
                entryCredit: credit,
                openedAt: i,
                openedAtSec: ts,
                entryTimeMs: bar.timestampMs ?? null,
                sellDeltaDays: input.sellDeltaDays,
                expiry: opened.expiry,
                quotes: quoteMap(opened.legs),
              }
              consumed = key
              pushOpen(i, opened, bar)
            }
          }
        }
      }
    }
    if (position && position.quotes) mark = markToMarket(position, position.quotes)
    balanceSeries.push(money(equity(position ? mark : 0)))
  }
  if (position) {
    const last = rows[rows.length - 1]
    const mark = position.quotes ? markToMarket(position, position.quotes) : 0
    const held = splitFills(position.legs, position.qty, (leg) => (leg.action === 'buy' ? leg.ask : leg.bid))
    ledger.push({
      status: 'open',
      candle: rows.length,
      reason: null,
      structure: position.structure,
      side: position.side,
      target: position.target,
      invalidation: position.invalidation,
      rangeLow: position.rangeLow,
      rangeHigh: position.rangeHigh,
      entryTimeMs: position.entryTimeMs,
      exitTimeMs: null,
      barsHeld: rows.length - 1 - position.openedAt,
      qty: position.qty,
      netPremium: money(position.netPremium * position.qty),
      pnl: money(mark),
      balanceUsdc: money(cash),
      bought: held.bought,
      sold: held.sold,
      ...(position.pattern ? { pattern: position.pattern } : {}),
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

function tryOpen(input) {
  const expiryPick = selectExpiry(input.snapshot.tickers || [], input.nowSec, input.buyDeltaDays)
  if (!expiryPick) return { error: 'No listed expiry on or after the buy date.' }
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
    const picked = selectLegs({ ...input.route, structure, expiry: expiryPick.expiry }, chain, input.spot)
    if (picked.error) return picked
    const pricedLegs = legsArePriced(picked.legs)
    if (!pricedLegs.ok) return { error: pricedLegs.reason }
    const sized = sizeContracts({
      structure,
      legs: picked.legs,
      percent: input.percent,
      collateral: input.collateral,
    })
    if (sized.qty < 1) return { error: sized.reason }
    return {
      ...input.route,
      structure,
      expiry: expiryPick.expiry,
      expiryShifted: expiryPick.shifted,
      legs: picked.legs,
      qty: sized.qty,
      risk: sized.risk,
      netPremium: sized.netPremium,
      priceSource: priced.source,
    }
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
