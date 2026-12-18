import { readFile, writeFile } from 'node:fs/promises'

export const LEADERBOARD_URL = 'https://stats-data.hyperliquid.xyz/Mainnet/leaderboard'
export const INFO_URL = 'https://api.hyperliquid.xyz/info'
export const TOP_WALLETS = 100
export const MIN_ANSWERS = 50
export const MAX_ORDER_READS = 100
export const WEIGHT_PER_MINUTE = 1200
export const STOP_FLOOR_ATR_PCT = 5
export const FAR_EDGE_COVERAGE = 0.8

const WEIGHT = {
  clearinghouse: 2,
  subAccounts: 20,
  orders: 20,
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
    levels.push({ coin, side: position.side, px, notionalUsd: sz * px })
  }
  return levels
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

export function assembleMarkets(accounts) {
  const byCoin = new Map()
  for (const account of accounts || []) {
    const levels = takeProfitLevels(account.orders, account.positions)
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
  if (!run || !(run.answered >= MIN_ANSWERS)) return { write: false, book: previous || null }
  return {
    write: true,
    book: {
      fetchedAtMs: run.fetchedAtMs,
      startAtrPct: run.startAtrPct,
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

export async function refreshOrderbook(deps) {
  const parsed = deskWideStop(deps)
  if (parsed.skipped) return { ok: true, wrote: false, skipped: true, note: parsed.note }
  const previous = await readJson(deps.bookFile)
  let rows
  try {
    rows = await deps.getLeaderboard()
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err), wrote: false }
  }
  const ranked = rankWalletsByDayVolume(rows && rows.leaderboardRows, TOP_WALLETS)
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
  if (answered < MIN_ANSWERS) {
    return { ok: false, wrote: false, answered, orderReads: reads.length, error: `Only ${answered} wallets answered.` }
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
  const markets = assembleMarkets(positioned)
  const run = bookAfterRun(previous, {
    answered,
    startAtrPct: parsed.startAtrPct,
    fetchedAtMs: deps.now ? deps.now() : Date.now(),
    markets,
  })
  if (!run.write) return { ok: false, wrote: false, answered }
  await writeFile(deps.bookFile, `${JSON.stringify(run.book, null, 2)}\n`, 'utf8')
  return { ok: true, wrote: true, answered, orderReads: selected.length, orderReadsSkipped, markets: Object.keys(markets).length, book: run.book }
}
