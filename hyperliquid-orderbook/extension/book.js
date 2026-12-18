import { readFile, writeFile } from 'node:fs/promises'

export const LEADERBOARD_URL = 'https://stats-data.hyperliquid.xyz/Mainnet/leaderboard'
export const INFO_URL = 'https://api.hyperliquid.xyz/info'
export const DEFAULT_TOP_WALLETS = 50
export const TOP_WALLETS = DEFAULT_TOP_WALLETS
export const MIN_ANSWERS = 50
export const MAX_ORDER_READS = 100
export const WEIGHT_PER_MINUTE = 1200
export const STOP_FLOOR_ATR_PCT = 5
export const FAR_EDGE_COVERAGE = 0.8
export const DEFAULT_CANDLE_INTERVAL = '30m'
export const ATR_PERIOD = 14

export const CANDLE_INTERVAL_MS = {
  '1m': 60_000,
  '3m': 180_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '2h': 7_200_000,
  '4h': 14_400_000,
  '8h': 28_800_000,
  '12h': 43_200_000,
  '1d': 86_400_000,
}

const WEIGHT = {
  clearinghouse: 2,
  subAccounts: 20,
  orders: 20,
  candles: 20,
}

function formatPct(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return ''
  const rounded = Math.round(n * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

export function deskWideStop(fields) {
  const mode = String(fields && fields.invalidationOffsetMode || '').trim().toLowerCase()
  const pct = Number(fields && fields.invalidationOffsetPct)
  if (mode === 'atr' && Number.isFinite(pct) && pct > STOP_FLOOR_ATR_PCT) {
    return { skipped: false, startAtrPct: pct }
  }
  return { skipped: true, note: deskIdleNote(mode, pct) }
}

export function deskIdleNote(mode, pct) {
  let what = 'The trade desk has no ATR invalidation percent.'
  if (mode === 'atr' && Number.isFinite(pct)) {
    what = `The trade desk invalidation is ${formatPct(pct)}% of one ATR.`
  } else if (mode === 'price' && Number.isFinite(pct)) {
    what = `The trade desk invalidation is ${formatPct(pct)}% of price.`
  } else if (Number.isFinite(pct)) {
    what = `The trade desk invalidation is ${formatPct(pct)}%.`
  }
  return `${what} The order book refreshes only when the trade desk stop is an ATR percent above ${STOP_FLOOR_ATR_PCT}. The order book was not refreshed.`
}

export function dayVolume(row) {
  const perfs = row && row.windowPerformances
  if (Array.isArray(perfs)) {
    const day = perfs.find((item) => Array.isArray(item) && item[0] === 'day')
    return Number(day && day[1] && day[1].vlm) || 0
  }
  if (perfs && perfs.day) return Number(perfs.day.vlm) || 0
  return 0
}

export function parseTopWallets(fields) {
  if (!fields || typeof fields !== 'object') return DEFAULT_TOP_WALLETS
  const raw = fields.topWalletsToCheck != null ? fields.topWalletsToCheck : fields['top-wallets-to-check']
  if (raw == null || raw === '') return DEFAULT_TOP_WALLETS
  const n = Number(raw)
  if (Number.isFinite(n) && n >= 1) return Math.floor(n)
  return null
}

export function rankWalletsByDayVolume(rows, limit = TOP_WALLETS) {
  return (rows || [])
    .map((row) => ({
      address: String(row && row.ethAddress || '').trim().toLowerCase(),
      vlm: dayVolume(row),
    }))
    .filter((row) => /^0x[0-9a-f]{40}$/.test(row.address) && row.vlm > 0)
    .sort((a, b) => b.vlm - a.vlm || a.address.localeCompare(b.address))
    .slice(0, limit)
}

function positionNotional(position) {
  const value = Number(position && position.positionValue)
  if (Number.isFinite(value) && value > 0) return value
  const szi = Math.abs(Number(position && position.szi))
  const entry = Number(position && position.entryPx)
  if (szi > 0 && entry > 0) return szi * entry
  return 0
}

export function openPositions(state) {
  const rows = state && Array.isArray(state.assetPositions) ? state.assetPositions : []
  const out = []
  for (const row of rows) {
    const position = row && row.position
    if (!position || !position.coin) continue
    const szi = Number(position.szi)
    if (!Number.isFinite(szi) || szi === 0) continue
    out.push({
      coin: String(position.coin).trim().toUpperCase(),
      side: szi > 0 ? 'long' : 'short',
      entry: Number(position.entryPx) || 0,
      notionalUsd: positionNotional(position),
    })
  }
  return out
}

function accountNotional(positions) {
  return (positions || []).reduce((sum, item) => sum + (Number(item.notionalUsd) || 0), 0)
}

export function orderReadPlan(master, masterState, subAccounts) {
  const plan = []
  const masterPositions = openPositions(masterState)
  if (masterPositions.length) plan.push({ address: master, positions: masterPositions, notionalUsd: accountNotional(masterPositions) })
  for (const sub of subAccounts || []) {
    const address = String(sub && sub.subAccountUser || '').trim().toLowerCase()
    const positions = openPositions(sub && sub.clearinghouseState)
    if (!address || positions.length === 0) continue
    plan.push({ address, positions, notionalUsd: accountNotional(positions) })
  }
  return plan
}

export function selectOrderReads(reads, limit = MAX_ORDER_READS) {
  const rows = Array.isArray(reads) ? reads : []
  if (rows.length <= limit) return rows.slice()
  return rows
    .slice()
    .sort((a, b) => (Number(b.notionalUsd) || 0) - (Number(a.notionalUsd) || 0) || String(a.address).localeCompare(String(b.address)))
    .slice(0, limit)
}

function isTakeProfit(order) {
  const type = String(order && order.orderType || '').toLowerCase()
  return !!(order && order.isPositionTpsl && type.includes('take profit'))
}

export function candleIntervalMs(interval) {
  return CANDLE_INTERVAL_MS[String(interval || DEFAULT_CANDLE_INTERVAL).trim()] || null
}

export function lastCandleCloseMs(nowMs, intervalMs) {
  const now = Number(nowMs)
  const step = Number(intervalMs)
  if (!(now > 0) || !(step > 0)) return null
  return Math.floor(now / step) * step
}

export function parseRecentOrderFactor(fields) {
  if (!fields || typeof fields !== 'object') return null
  const raw = fields.recentOrderFactor != null ? fields.recentOrderFactor : fields['recent-order-factor']
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : null
}

export function sinceLastCandleRequested(value) {
  if (value === true || value === 'true' || value === 1 || value === '1') return true
  if (typeof value !== 'string') return false
  const word = value.trim().toLowerCase()
  return word === 'on' || word === 'since-last-candle'
}

export function sinceLastCandleFrom(fields) {
  if (!fields || typeof fields !== 'object') return false
  if (fields.sinceLastCandle != null) return sinceLastCandleRequested(fields.sinceLastCandle)
  if (fields['since-last-candle'] != null) return sinceLastCandleRequested(fields['since-last-candle'])
  return false
}

export function orderPlacedMs(order) {
  const raw = Number(order && order.timestamp)
  if (!(raw > 0)) return null
  return raw < 1e12 ? raw * 1000 : raw
}

export function targetWithinStopFactor(px, reference, atr, atrPct, factor) {
  if (!(px > 0) || !(reference > 0) || !(atr > 0) || !(atrPct > 0) || !(factor > 0)) return false
  const limit = factor * atr * (atrPct / 100)
  return Math.abs(px - reference) <= limit + 1e-8
}

export function averageTrueRange(bars, period = ATR_PERIOD) {
  const rows = bars || []
  if (rows.length < period + 1) return null
  const ranges = []
  for (let i = 1; i < rows.length; i += 1) {
    const prev = rows[i - 1] && rows[i - 1].close
    const bar = rows[i]
    if (!(prev > 0) || !bar || !(bar.high > 0) || !(bar.low > 0)) continue
    ranges.push(Math.max(bar.high - bar.low, Math.abs(bar.high - prev), Math.abs(bar.low - prev)))
  }
  const window = ranges.slice(-period)
  if (window.length < period) return null
  return window.reduce((sum, value) => sum + value, 0) / window.length
}

function candleBar(row) {
  const t = Number(row && (row.t != null ? row.t : row.timestampMs))
  const high = Number(row && (row.h != null ? row.h : row.high))
  const low = Number(row && (row.l != null ? row.l : row.low))
  const close = Number(row && (row.c != null ? row.c : row.close))
  if (!(t > 0) || !(high > 0) || !(low > 0) || !(close > 0)) return null
  return { t: t < 1e12 ? t * 1000 : t, high, low, close }
}

export function atrAtClose(rows, closeMs, intervalMs, period = ATR_PERIOD) {
  const closeAt = Number(closeMs)
  const step = Number(intervalMs)
  if (!(closeAt > 0) || !(step > 0)) return null
  const bars = (rows || [])
    .map(candleBar)
    .filter((bar) => bar && bar.t + step <= closeAt + 1)
    .sort((a, b) => a.t - b.t)
  const atr = averageTrueRange(bars, period)
  const last = bars[bars.length - 1]
  if (!(atr > 0) || !last || !(last.close > 0)) return null
  return { atr, close: last.close }
}

export function takeProfitLevels(orders, positions) {
  const levels = []
  for (const order of orders || []) {
    if (!isTakeProfit(order)) continue
    const coin = String(order.coin || '').trim().toUpperCase()
    const px = Number(order.triggerPx)
    const sz = Number(order.sz || order.origSz)
    if (!coin || !(px > 0) || !(sz > 0)) continue
    const position = (positions || []).find((item) => item.coin === coin)
    if (!position) continue
    if (position.entry > 0 && position.side === 'long' && !(px > position.entry)) continue
    if (position.entry > 0 && position.side === 'short' && !(px < position.entry)) continue
    levels.push({ coin, side: position.side, px, notionalUsd: sz * px, placedMs: orderPlacedMs(order) })
  }
  return levels
}

function levelWithinBook(level, gate) {
  if (gate && gate.sinceLastCandle) {
    const placed = Number(level && level.placedMs)
    const sinceMs = Number(gate && gate.sinceMs)
    if (!(placed >= sinceMs)) return false
  }
  const factor = Number(gate && gate.recentOrderFactor)
  if (!(factor > 0)) return true
  const coin = level && level.coin
  const atr = Number(gate && gate.atrByCoin && gate.atrByCoin[coin])
  const close = Number(gate && gate.closeByCoin && gate.closeByCoin[coin])
  return targetWithinStopFactor(level.px, close, atr, gate && gate.atrPct, gate && gate.recentOrderFactor)
}

export function farEdgeFromLevels(side, levels, coverage = FAR_EDGE_COVERAGE) {
  const rows = (levels || []).filter((level) => level && level.px > 0 && level.notionalUsd > 0)
  const total = rows.reduce((sum, level) => sum + level.notionalUsd, 0)
  if (!(total > 0)) return { notionalUsd: 0, farEdge: null, levels: [] }
  const sorted = rows.slice().sort((a, b) => (side === 'short' ? b.px - a.px : a.px - b.px))
  const merged = []
  for (const level of sorted) {
    const last = merged[merged.length - 1]
    if (last && last.px === level.px) last.notionalUsd += level.notionalUsd
    else merged.push({ px: level.px, notionalUsd: level.notionalUsd })
  }
  let acc = 0
  let farEdge = merged[0].px
  const need = total * coverage
  for (const level of merged) {
    acc += level.notionalUsd
    farEdge = level.px
    if (acc >= need - 1e-9) break
  }
  return { notionalUsd: total, farEdge, levels: merged }
}

export function assembleMarkets(accounts, gate) {
  const byCoin = new Map()
  for (const account of accounts || []) {
    const levels = takeProfitLevels(account.orders, account.positions).filter((level) => levelWithinBook(level, gate))
    for (const level of levels) {
      const book = byCoin.get(level.coin) || { long: [], short: [] }
      book[level.side].push(level)
      byCoin.set(level.coin, book)
    }
  }
  const markets = {}
  for (const [coin, book] of byCoin) {
    markets[coin] = {
      longTargets: farEdgeFromLevels('long', book.long),
      shortTargets: farEdgeFromLevels('short', book.short),
    }
  }
  return markets
}

export function bookAfterRun(previous, run) {
  const minAnswers = Number(run && run.minAnswers) > 0 ? Number(run.minAnswers) : MIN_ANSWERS
  if (!run || !(run.answered >= minAnswers)) return { write: false, book: previous || null }
  return {
    write: true,
    book: {
      fetchedAtMs: run.fetchedAtMs,
      startAtrPct: run.startAtrPct,
      recentOrderFactor: run.recentOrderFactor,
      sinceLastCandle: run.sinceLastCandle,
      topWalletsToCheck: run.topWallets,
      candleCloseMs: run.candleCloseMs,
      interval: run.interval,
      answered: run.answered,
      markets: run.markets || {},
    },
  }
}

export function createWeightPacer(now = Date.now, sleep = delay) {
  const spent = []
  return async function take(weight) {
    for (;;) {
      const t = now()
      while (spent.length && t - spent[0].at >= 60_000) spent.shift()
      const used = spent.reduce((sum, item) => sum + item.weight, 0)
      if (used + weight <= WEIGHT_PER_MINUTE) {
        spent.push({ at: t, weight })
        return
      }
      const wait = Math.max(20, 60_000 - (t - spent[0].at))
      await sleep(wait)
    }
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return null
  }
}

function coinsForAtr(accounts, sinceLastCandle, sinceMs) {
  const coins = new Set()
  for (const account of accounts || []) {
    for (const level of takeProfitLevels(account.orders, account.positions)) {
      if (sinceLastCandle && !(level.placedMs >= sinceMs)) continue
      coins.add(level.coin)
    }
  }
  return [...coins].sort()
}

export async function refreshOrderbook(deps) {
  const parsed = deskWideStop(deps)
  if (parsed.skipped) return { ok: true, wrote: false, skipped: true, note: parsed.note }
  const factor = parseRecentOrderFactor(deps)
  const sinceLastCandle = sinceLastCandleFrom(deps)
  const top = parseTopWallets(deps)
  if (top == null) return { ok: false, wrote: false, error: 'top-wallets-to-check must be a positive number.' }
  const minAnswers = Math.min(MIN_ANSWERS, top)
  const interval = deps.interval || DEFAULT_CANDLE_INTERVAL
  const intervalMs = candleIntervalMs(interval)
  if ((factor != null || sinceLastCandle) && intervalMs == null) {
    return { ok: false, wrote: false, error: `Candle interval ${interval} is not supported.` }
  }
  const previous = await readJson(deps.bookFile)
  let rows
  try {
    rows = await deps.getLeaderboard()
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err), wrote: false }
  }
  const ranked = rankWalletsByDayVolume(rows && rows.leaderboardRows, top)
  const take = deps.takeWeight || createWeightPacer(deps.now, deps.sleep)
  const deadline = deps.deadlineMs
  let answered = 0
  const reads = []
  for (const wallet of ranked) {
    if (deadline != null && (deps.now ? deps.now() : Date.now()) > deadline) break
    try {
      await take(WEIGHT.clearinghouse)
      const masterState = await deps.postInfo({ type: 'clearinghouseState', user: wallet.address })
      await take(WEIGHT.subAccounts)
      const subs = await deps.postInfo({ type: 'subAccounts', user: wallet.address })
      const subAccounts = Array.isArray(subs) ? subs : []
      answered += 1
      for (const item of orderReadPlan(wallet.address, masterState, subAccounts)) reads.push(item)
    } catch {
      continue
    }
  }
  if (answered < minAnswers) {
    return { ok: false, wrote: false, answered, orderReads: reads.length, error: `Only ${answered} of ${top} wallets answered.` }
  }
  const selected = selectOrderReads(reads)
  const orderReadsSkipped = reads.length - selected.length
  const positioned = []
  for (const item of selected) {
    if (deadline != null && (deps.now ? deps.now() : Date.now()) > deadline) {
      return { ok: false, wrote: false, answered, error: 'The take-profit reads did not finish in time.' }
    }
    let orders
    try {
      await take(WEIGHT.orders)
      orders = await deps.postInfo({ type: 'frontendOpenOrders', user: item.address })
    } catch {
      return { ok: false, wrote: false, answered, error: 'A take-profit read failed.' }
    }
    positioned.push({ positions: item.positions, orders: Array.isArray(orders) ? orders : [] })
  }
  const nowMs = deps.now ? deps.now() : Date.now()
  const sinceMs = factor != null || sinceLastCandle ? lastCandleCloseMs(nowMs, intervalMs) : null
  const atrByCoin = {}
  const closeByCoin = {}
  for (const coin of (factor != null ? coinsForAtr(positioned, sinceLastCandle, sinceMs) : [])) {
    if (deadline != null && (deps.now ? deps.now() : Date.now()) > deadline) {
      return { ok: false, wrote: false, answered, error: 'The ATR reads did not finish in time.' }
    }
    let candles
    try {
      await take(WEIGHT.candles)
      const end = deps.now ? deps.now() : Date.now()
      candles = await deps.postInfo({
        type: 'candleSnapshot',
        req: {
          coin,
          interval,
          startTime: sinceMs - (ATR_PERIOD + 2) * intervalMs,
          endTime: end,
        },
      })
    } catch {
      return { ok: false, wrote: false, answered, error: `The ATR read for ${coin} failed.` }
    }
    const measured = atrAtClose(Array.isArray(candles) ? candles : [], sinceMs, intervalMs)
    if (!measured) continue
    atrByCoin[coin] = measured.atr
    closeByCoin[coin] = measured.close
  }
  const markets = assembleMarkets(positioned, {
    sinceLastCandle,
    sinceMs,
    recentOrderFactor: factor,
    atrPct: parsed.startAtrPct,
    atrByCoin,
    closeByCoin,
  })
  const run = bookAfterRun(previous, {
    answered,
    startAtrPct: parsed.startAtrPct,
    recentOrderFactor: factor,
    sinceLastCandle,
    topWallets: top,
    minAnswers,
    candleCloseMs: sinceMs,
    interval,
    fetchedAtMs: deps.now ? deps.now() : Date.now(),
    markets,
  })
  if (!run.write) return { ok: false, wrote: false, answered }
  await writeFile(deps.bookFile, `${JSON.stringify(run.book, null, 2)}\n`, 'utf8')
  return { ok: true, wrote: true, answered, orderReads: selected.length, orderReadsSkipped, markets: Object.keys(markets).length, book: run.book }
}
