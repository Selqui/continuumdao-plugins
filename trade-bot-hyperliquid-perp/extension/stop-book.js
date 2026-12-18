import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const STOP_FLOOR_ATR_PCT = 5
const STEP_FRACTION = 1e-8

export function stopByBookRequested(value) {
  if (value === true || value === 'true' || value === 1 || value === '1') return true
  if (typeof value !== 'string') return false
  const word = value.trim().toLowerCase()
  return word === 'on' || word === 'stop-by-book'
}

export function counterpartyBookPath(entrypointUrl) {
  const pluginDir = dirname(dirname(fileURLToPath(entrypointUrl)))
  return join(dirname(pluginDir), 'hyperliquid-orderbook', '.counterparty-book.json')
}

export function patternSlotMs(nowMs) {
  const slot = new Date(nowMs)
  slot.setUTCSeconds(0, 0)
  const minute = slot.getUTCMinutes()
  if (minute >= 35) slot.setUTCMinutes(35)
  else if (minute >= 5) slot.setUTCMinutes(5)
  else {
    slot.setUTCMinutes(35)
    slot.setUTCHours(slot.getUTCHours() - 1)
  }
  return slot.getTime()
}

export function bookCoversSlot(fetchedAtMs, nowMs) {
  const fetched = Number(fetchedAtMs)
  if (!Number.isFinite(fetched) || fetched <= 0) return false
  const slot = patternSlotMs(nowMs)
  return fetched >= slot - 4 * 60 * 1000 && fetched <= slot
}

function offsetPrice(anchor, side, pct, atr) {
  const delta = atr * (pct / 100)
  return side === 'long' ? anchor - delta : anchor + delta
}

function formatPx(value) {
  if (!(value > 0)) return ''
  return value.toFixed(6).replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '')
}

function formatUsd(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return '0'
  return n.toFixed(2).replace(/\.00$/, '')
}

function formatPct(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return ''
  const rounded = Math.round(n * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

function atrPct(price, anchor, atr) {
  return Math.abs(Number(price) - Number(anchor)) / Number(atr) * 100
}

function atrPlace(price, anchor, atr) {
  return `${formatPx(price)} (${formatPct(atrPct(price, anchor, atr))}% of one ATR from the pattern invalidation)`
}

export function deskWideStop(fields) {
  const mode = String(fields && fields.invalidationOffsetMode || '').trim().toLowerCase()
  const pct = Number(fields && fields.invalidationOffsetPct)
  if (mode === 'atr' && Number.isFinite(pct) && pct > STOP_FLOOR_ATR_PCT) {
    return { skipped: false, startAtrPct: pct }
  }
  return { skipped: true, note: deskIdleTradeNote(mode, pct) }
}

export function deskIdleTradeNote(mode, pct) {
  let what = 'The trade desk has no ATR invalidation percent.'
  if (mode === 'atr' && Number.isFinite(pct)) {
    what = `The trade desk invalidation is ${formatPct(pct)}% of one ATR.`
  } else if (mode === 'price' && Number.isFinite(pct)) {
    what = `The trade desk invalidation is ${formatPct(pct)}% of price.`
  } else if (Number.isFinite(pct)) {
    what = `The trade desk invalidation is ${formatPct(pct)}%.`
  }
  return `${what} The order book is used only when the trade desk stop is an ATR percent above ${STOP_FLOOR_ATR_PCT}. The stop stays the pattern invalidation.`
}

export function stopByBookDecision(input) {
  const side = input && input.side
  const anchor = Number(input && input.anchor)
  if ((side !== 'long' && side !== 'short') || !(anchor > 0)) {
    return { action: 'skip', reason: 'The order book stop needs a pattern invalidation.' }
  }
  if (!input.bookFresh) return { action: 'skip', reason: 'The order book is not current.' }
  const atr = Number(input.atr)
  const farEdge = Number(input.farEdge)
  if (!(atr > 0)) {
    const edge = farEdge > 0 ? ` The 80% counter target is ${formatPx(farEdge)}.` : ''
    return { action: 'anchor', stop: anchor, reason: `No ATR, so the stop stays the pattern invalidation ${formatPx(anchor)}.${edge}` }
  }
  const start = Number(input.startAtrPct)
  if (!(start > STOP_FLOOR_ATR_PCT)) {
    return { action: 'skip', reason: 'The order book has no wide ATR stop.' }
  }
  const wide = offsetPrice(anchor, side, start, atr)
  const floor = offsetPrice(anchor, side, STOP_FLOOR_ATR_PCT, atr)
  const notional = formatUsd(input.notionalUsd)
  if (!(farEdge > 0)) {
    return {
      action: 'wide',
      stop: wide,
      reason: `The order book has no counter targets. The stop is the widest stop, ${atrPlace(wide, anchor, atr)}.`,
    }
  }
  const further = (price, than) => (side === 'long' ? price < than : price > than)
  const closer = (price, than) => (side === 'long' ? price > than : price < than)
  const edgeInsideWide = side === 'long' ? farEdge > wide : farEdge < wide
  if (!edgeInsideWide) {
    return {
      action: 'skip',
      reason: `The 80% counter target is ${atrPlace(farEdge, anchor, atr)}. The widest stop is ${atrPlace(wide, anchor, atr)}. The 80% level is beyond that stop, so no position was opened. Counter notional ${notional}.`,
    }
  }
  const step = Math.max(farEdge * STEP_FRACTION, 1e-8)
  let stop = side === 'long' ? farEdge - step : farEdge + step
  const onFarSide = (price) => (side === 'long' ? price < farEdge : price > farEdge)
  if (further(stop, wide)) {
    if (!onFarSide(wide)) {
      return {
        action: 'skip',
        reason: `The 80% counter target is ${atrPlace(farEdge, anchor, atr)}. The widest stop is ${atrPlace(wide, anchor, atr)}. The 80% level is beyond that stop, so no position was opened. Counter notional ${notional}.`,
      }
    }
    stop = wide
  }
  if (closer(stop, floor)) {
    if (!onFarSide(floor)) {
      return {
        action: 'skip',
        reason: `The 80% counter target is ${atrPlace(farEdge, anchor, atr)}. The closest stop is ${atrPlace(floor, anchor, atr)}. The 80% level is inside that stop, so no position was opened. Counter notional ${notional}.`,
      }
    }
    stop = floor
  }
  const tightened = further(wide, stop)
  return {
    action: tightened ? 'tighten' : 'wide',
    stop,
    reason: `The 80% counter target is ${atrPlace(farEdge, anchor, atr)}. The stop is ${atrPlace(stop, anchor, atr)}.${tightened ? '' : ' The stop stays at the widest stop.'} Counter notional ${notional}.`,
  }
}

export async function readCounterpartyBook(file) {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed
  } catch {
    return null
  }
}

export function marketBook(book, market) {
  const markets = book && book.markets
  if (!markets || typeof markets !== 'object') return null
  return markets[String(market || '').trim().toUpperCase()] || null
}

export function applyBookStop(input) {
  if (!input || !input.enabled || input.mode === 'backtest') {
    return { action: 'off', stop: input && input.anchor }
  }
  const desk = deskWideStop(input)
  if (desk.skipped) return { action: 'anchor', stop: input.anchor, reason: desk.note }
  const targets = counterTargets(input.book, input.market, input.side)
  return stopByBookDecision({
    side: input.side,
    anchor: input.anchor,
    atr: input.atr,
    startAtrPct: desk.startAtrPct,
    farEdge: targets.farEdge,
    notionalUsd: targets.notionalUsd,
    bookFresh: !!(input.book && bookCoversSlot(input.book.fetchedAtMs, input.nowMs)),
  })
}

export function counterTargets(book, market, side) {
  const row = marketBook(book, market)
  if (!row) return { farEdge: null, notionalUsd: 0 }
  const counter = side === 'long' ? row.shortTargets : row.longTargets
  return {
    farEdge: counter && counter.farEdge != null ? Number(counter.farEdge) : null,
    notionalUsd: counter && counter.notionalUsd != null ? Number(counter.notionalUsd) : 0,
  }
}
