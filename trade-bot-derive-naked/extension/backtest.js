/**
 * Paper walk over stored Derive snapshots.
 * An option buy pays the stored ask. An option sell receives the stored bid.
 * The model price is not a fill.
 */

import { priceSnapshotChain } from './price.js'
import {
  MANAGE_SECONDS,
  analysisDue,
  clampBacktest,
  closeIsFavourable,
  deltaAllowed,
  episodeKey,
  fitPackage,
  intrinsicValue,
  chooseLongLeg,
  num,
  applyExit,
  optionExit,
  selectExpiry,
  smoothedClose,
  stampNoSale,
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
      stampNoSale(held, ts)
      const closes = (input.bars || []).filter((row) => row.timestampMs != null && row.timestampMs / 1000 <= ts).map((row) => row.close)
      const exit = applyExit(held, optionExit({
        open: held,
        nowSec: ts,
        targetFavourable: closeIsFavourable(leg, input.mmProfitTarget ?? 0.01),
        stopFavourable: closeIsFavourable(leg, input.mmProfitStop ?? 0.02),
        smoothed: smoothedClose(closes, input.noSaleCandles),
        previousBar: bar,
        forming: null,
        noSaleCandles: input.noSaleCandles,
        retried: true,
      }))
      if (exit && !(held.awaitingSettlement && !(leg.bid > 0))) closePackage(slot, exit.reason, spot, snapshot, ts)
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
    const otherSlot = slot === 'call' ? 'put' : 'call'
    if (book[otherSlot].open) {
      const other = book[otherSlot].open
      const otherRows = pricedExpiry(snapshot, other.expiry, model, pricedCache).rows
      const otherLeg = quoteLeg(other.leg, otherRows)
      const stopAllowance = input.mmProfitStop ?? 0.02
      if (closeIsFavourable(otherLeg, stopAllowance) && !(other.awaitingSettlement && !(otherLeg.bid > 0))) {
        closePackage(otherSlot, 'reversal', spot, snapshot, ts)
      }
    }
    if (book[slot].open) {
      const held = book[slot].open
      const nextTarget = num(route.target)
      const previousTarget = num(held.target)
      if (nextTarget > 0 && money(nextTarget) !== money(previousTarget)) {
        ledger.push({
          status: 'target',
          slot,
          structure: held.structure,
          side: held.side,
          strike: held.strike,
          previousTarget: previousTarget > 0 ? money(previousTarget) : null,
          target: money(nextTarget),
          ts,
        })
        held.target = nextTarget
      }
      const nextInvalidation = num(route.invalidation)
      if (nextInvalidation > 0) held.invalidation = nextInvalidation
      const nextEntry = num(route.entry)
      if (nextEntry > 0) held.entry = nextEntry
      const rows = pricedExpiry(snapshot, held.expiry, model, pricedCache).rows
      const leg = quoteLeg(held.leg, rows)
      const closes = (input.bars || []).filter((row) => row.timestampMs != null && row.timestampMs / 1000 <= ts).map((row) => row.close)
      const exit = applyExit(held, optionExit({
        open: held,
        nowSec: ts,
        targetFavourable: closeIsFavourable(leg, input.mmProfitTarget ?? 0.01),
        stopFavourable: closeIsFavourable(leg, input.mmProfitStop ?? 0.02),
        smoothed: smoothedClose(closes, input.noSaleCandles),
        previousBar: bar,
        forming: null,
        noSaleCandles: input.noSaleCandles,
        retried: true,
      }))
      if (exit && !(held.awaitingSettlement && !(leg.bid > 0))) closePackage(slot, exit.reason, spot, snapshot, ts)
      continue
    }
    if (book[otherSlot].open) {
      note('The open option stays. Its bid is outside the stop allowance.')
      continue
    }
    const key = episodeKey({ analysisType: input.analysisType, pattern: route.pattern, side: route.side })
    if (book[slot].consumedEpisode === key) {
      note('This pattern episode was already traded.')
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
    const closes = (input.bars || []).filter((row) => row.timestampMs != null && row.timestampMs / 1000 <= ts).map((row) => row.close)
    const picked = chooseLongLeg({
      route: { ...route, expiry: expiryPick.expiry },
      chain: pricedBook.rows || [],
      smoothed: smoothedClose(closes, input.noSaleCandles),
      mmProfit: input.mmProfitTarget,
    })
    if (picked.error) {
      note(picked.error)
      continue
    }
    if (!deltaAllowed(picked.leg, input.competition)) {
      note('The option is outside the competition delta band.')
      continue
    }
    const fitted = fitPackage({
      currency: input.underlying,
      ask: picked.leg.ask,
      spot,
      budget: cash * ((input.percent ?? 5) / 100),
      hedgeRequired: false,
      amountStep: picked.leg.amountStep,
      minimumAmount: picked.leg.minimumAmount,
    })
    if (!(fitted.qty > 0)) {
      note(fitted.reason || 'Collateral cannot cover the option.')
      continue
    }
    const premium = fitted.qty * picked.leg.ask
    cash -= premium
    book[slot] = {
      open: {
        structure: route.structure,
        side: route.side,
        slot: route.slot,
        pattern: route.pattern,
        entry: route.entry,
        target: route.target,
        invalidation: num(route.invalidation) > 0 ? num(route.invalidation) : null,
        leg: { ...picked.leg, fill: picked.leg.ask },
        strike: picked.leg.strike,
        expiry: picked.leg.expiry,
        qty: fitted.qty,
        premium,
        reserved: premium,
        openedAtSec: ts,
        noSaleFromSec: ts,
        sellDeltaDays: input.sellDeltaDays,
        lastBid: picked.leg.bid > 0 ? picked.leg.bid : null,
        lastBidTs: picked.leg.bid > 0 ? num(snapshot.ts) : null,
        episode: key,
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
      hedgeSize: 0,
      balanceUsdc: money(cash),
      ts,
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
