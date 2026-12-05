import { readDeriveTicker, fitMarket, quoteOrders, perpHedge, selectActions } from '@continuumdao/quantlib'
import { priceText } from './price.js'
import { shortOptionInitialMargin } from './margin.js'

export const SIGNATURE_CAP = 10
export const PAPER_COLLATERAL = 1000
export const EXPIRY_START_DAYS = 7
export const QUOTE_NAMES = 1
export const TARGET_DELTA = 0.25

function finite(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

export function tickersFrom(rows, now) {
  return (rows ?? []).map((row) => readDeriveTicker(row, now)).filter((row) => row.strike != null && row.type && row.iv > 0)
}

function inventoryOf(positions, currency) {
  const map = {}
  const name = String(currency || '').toUpperCase()
  for (const row of positions ?? []) {
    const instrument = String(row.instrumentName ?? row.instrument_name ?? '').toUpperCase()
    if (!instrument || instrument === `${name}-PERP`) continue
    const amount = finite(row.amount) ?? finite(row.size)
    if (amount == null || amount === 0) continue
    map[instrument] = (map[instrument] ?? 0) + amount
  }
  return map
}

function bookOf(positions, contracts, currency) {
  const perp = `${String(currency).toUpperCase()}-PERP`
  const model = new Map()
  for (const row of contracts) {
    if (row.instrumentName) model.set(String(row.instrumentName).toUpperCase(), row.delta)
  }
  const rows = []
  const deltas = {}
  for (const row of positions ?? []) {
    const instrumentName = String(row.instrumentName ?? row.instrument_name ?? '').toUpperCase()
    const amount = finite(row.amount) ?? finite(row.size)
    if (!instrumentName || amount == null || amount === 0) continue
    if (instrumentName === perp) {
      rows.push({ instrumentName, amount: String(amount) })
      continue
    }
    const delta = model.has(instrumentName) ? model.get(instrumentName) : finite(row.delta)
    if (delta == null) continue
    deltas[instrumentName] = delta
    rows.push({ instrumentName, amount: String(amount) })
  }
  if (!rows.some((row) => row.instrumentName === perp)) rows.push({ instrumentName: perp, amount: '0' })
  return { rows, deltas }
}

function restingOrders(rows, currency) {
  const prefix = `${String(currency || '').toUpperCase()}-`
  const orders = []
  for (const row of rows ?? []) {
    const instrumentName = String(row.instrumentName ?? row.instrument_name ?? '').toUpperCase()
    const side = String(row.side ?? row.direction ?? '').toLowerCase()
    const limitPrice = finite(row.limitPrice ?? row.limit_price ?? row.price)
    if (!instrumentName.startsWith(prefix) || instrumentName.endsWith('-PERP')) continue
    if (side !== 'buy' && side !== 'sell') continue
    if (limitPrice == null) continue
    orders.push({
      instrumentName,
      side,
      limitPrice,
      orderId: row.orderId ?? row.order_id ?? null,
      nonce: row.nonce ?? null,
    })
  }
  return orders
}

/** Every expiry in the window, nearest first, and within an expiry the names closest to targetDelta. The caller keeps the first names that can bid and offer. */
export function chooseContracts(contracts, count, options = {}) {
  const halfSpread = options.halfSpread ?? 1
  const minDelta = options.minDelta ?? 0.05
  const maxDelta = options.maxDelta ?? 0.95
  const target = options.targetDelta ?? TARGET_DELTA
  const rows = (contracts ?? []).filter((row) => {
    const delta = Math.abs(Number(row.delta))
    return row.fair > halfSpread && row.expiry != null && delta >= minDelta && delta <= maxDelta
  })
  if (!rows.length) return []
  const names = Math.max(1, Math.floor(count) || 1)
  return rows
    .sort((a, b) => {
      const expiry = Number(a.expiry) - Number(b.expiry)
      if (expiry !== 0) return expiry
      const distance = Math.abs(Math.abs(Number(a.delta)) - target) - Math.abs(Math.abs(Number(b.delta)) - target)
      if (distance !== 0) return distance
      const name = String(a.instrumentName || '').localeCompare(String(b.instrumentName || ''))
      if (name !== 0) return name
      return a.fair - b.fair
    })
    .slice(0, names)
}

/**
 * One underlying. The default quotes one later contract with the whole budget.
 * fullBook quotes every passing contract, up to ten signatures.
 * A resting order inside the half-spread is left in place.
 */
function optionOrder(action) {
  const name = String(action.instrumentName || '').toUpperCase()
  return (action.kind === 'place' || action.kind === 'replace') && !name.endsWith('-PERP')
}

/** Initial margin of every short option this pass would leave working. */
function shortMarginForQuotes(actions, contracts, tickers, currency) {
  const byName = new Map((contracts ?? []).map((row) => [String(row.instrumentName || '').toUpperCase(), row]))
  const spotOf = new Map()
  const markOf = new Map()
  for (const row of tickers ?? []) {
    const key = String(row.instrumentName || '').toUpperCase()
    if (!key) continue
    if (row.index > 0) spotOf.set(key, row.index)
    if (row.mark != null && row.mark >= 0) markOf.set(key, row.mark)
  }
  let required = 0
  for (const action of actions ?? []) {
    if ((action.kind !== 'place' && action.kind !== 'replace') || action.side !== 'sell') continue
    const name = String(action.instrumentName || '').toUpperCase()
    if (name.endsWith('-PERP')) continue
    const contract = byName.get(name)
    if (!contract) return Infinity
    const spot = spotOf.get(name) ?? contract.forward
    const mark = markOf.has(name) ? markOf.get(name) : contract.fair
    required += shortOptionInitialMargin({
      type: contract.type,
      strike: contract.strike,
      spot,
      mark,
      amount: action.amount,
      currency,
    })
  }
  return required
}

export function decideUnderlying(rows, options = {}) {
  const now = options.now ?? Math.floor(Date.now() / 1000)
  const currency = String(options.currency || '').toUpperCase()
  const tickers = tickersFrom(rows, now)
  const fitted = fitMarket(tickers, {
    now,
    errorCap: options.errorCap ?? 0.02,
    expiryStartDays: options.expiryStartDays ?? EXPIRY_START_DAYS,
    expiryDurationDays: options.expiryDurationDays,
    minDelta: options.minDelta,
    maxDelta: options.maxDelta,
    rate: 0,
    events: options.events,
  })
  const halfSpread = options.halfSpread ?? 1
  const quoteNames = options.quoteNames ?? QUOTE_NAMES
  const chosen = options.fullBook
    ? fitted.contracts
    : chooseContracts(fitted.contracts, Number.POSITIVE_INFINITY, {
      halfSpread,
      minDelta: options.minDelta,
      maxDelta: options.maxDelta,
      targetDelta: options.targetDelta,
    })
  const budget = (options.collateral ?? PAPER_COLLATERAL) * ((options.percent ?? 5) / 100)
  const orders = quoteOrders(chosen, {
    halfSpread,
    shade: options.shade ?? 0,
    amountStep: options.amountStep ?? 0.01,
    budget,
    inventory: inventoryOf(options.positions, currency),
    openOrders: restingOrders(options.openOrders, currency),
    targetDelta: options.targetDelta,
    passMinutes: options.passMinutes ?? 30,
    ...(options.fullBook ? {} : { maxNames: quoteNames }),
  })
  const book = bookOf(options.positions, fitted.contracts, currency)
  const hedge = perpHedge(book.rows, book.deltas, {
    currency,
    minResidual: options.minResidual ?? 0,
    outerResidual: options.outerResidual ?? Infinity,
    perpStep: options.perpStep ?? '0.001',
  })
  const hedgeActions = hedge.direction ? [{
    kind: 'hedge',
    instrumentName: hedge.instrumentName,
    side: hedge.direction,
    amount: hedge.amount,
    ticket: hedge.ticket,
    timeInForce: 'post_only',
    algoDurationSec: hedge.algoDurationSec,
    algoNumSlices: hedge.algoNumSlices,
  }] : []
  const selected = selectActions([...hedgeActions, ...orders], options.signatureCap ?? SIGNATURE_CAP)
  const collateral = options.collateral ?? PAPER_COLLATERAL
  const required = shortMarginForQuotes(selected.actions, fitted.contracts, tickers, currency)
  const quoteSkipped = required > collateral
    ? 'Free collateral cannot cover the short option margin, so no option orders are placed.'
    : null
  const actions = quoteSkipped ? selected.actions.filter((action) => !optionOrder(action)) : selected.actions
  const liveNames = new Set(actions.filter((action) => optionOrder(action)).map((action) => action.instrumentName))
  const quoted = []
  const seen = new Set()
  for (const action of orders) {
    if (action.kind !== 'place' || action.side !== 'buy' || !action.quoteReason) continue
    if (!liveNames.has(action.instrumentName) || seen.has(action.instrumentName)) continue
    seen.add(action.instrumentName)
    quoted.push(`Quoted ${action.instrumentName}. ${action.quoteReason}`)
  }
  const notes = [...(orders.skipped || []), ...quoted, ...(orders.kept || [])]
  return {
    currency,
    model: fitted.model,
    events: fitted.events,
    failures: fitted.failures,
    book: fitted.book,
    contracts: fitted.contracts.map((row) => ({
      instrumentName: row.instrumentName,
      type: row.type,
      strike: row.strike,
      expiry: row.expiry,
      fair: row.fair,
      iv: row.iv,
      delta: row.delta,
      vanna: row.vanna,
      volga: row.volga,
    })),
    hedge,
    actions,
    notes,
    deferred: selected.deferred,
    ...(quoteSkipped ? { quoteSkipped } : {}),
  }
}

function orderOf(action, subaccountId, perpLimitPrice) {
  const limit = action.limitPrice != null ? action.limitPrice : (action.kind === 'hedge' ? perpLimitPrice : null)
  const text = priceText(limit, action.tick)
  return {
    instrumentName: action.instrumentName,
    direction: action.side,
    amount: String(action.amount),
    timeInForce: 'post_only',
    ...(text ? { limitPrice: text } : {}),
    ...(action.kind === 'replace' && action.orderId ? { orderIdToCancel: action.orderId } : {}),
    ...(action.kind === 'replace' && !action.orderId && action.nonce ? { nonceToCancel: action.nonce } : {}),
    ...(action.ticket === 'twap' ? {
      ticketKind: 'twap',
      algoDurationSec: action.algoDurationSec,
      algoNumSlices: action.algoNumSlices,
    } : {}),
    subaccountId,
  }
}

/**
 * Places and replaces share one existing EIP-712 compose request.
 * A cancel is a personal-sign and stays its own request.
 */
export function payloadsFor(result, subaccountId, perpLimitPrice) {
  const orders = []
  const payloads = []
  let hedge = false
  for (const action of result.actions) {
    if (action.kind === 'cancel') {
      payloads.push({
        kind: 'cancel',
        tool: 'ctm_derive_build_cancel_multisign',
        toolArguments: {
          instrumentName: action.instrumentName,
          orderId: action.orderId,
          subaccountId,
          chainId: 1,
        },
      })
      continue
    }
    if (action.kind === 'hedge') hedge = true
    orders.push(orderOf(action, subaccountId, perpLimitPrice))
  }
  if (orders.length) {
    const priced = orders.every((row) => row.limitPrice != null)
    payloads.unshift({
      kind: 'batch',
      tool: 'create_compose_eip712_multi_sign_request',
      toolArguments: {
        chainId: 1,
        purpose: 'Derive options quotes',
        orders,
      },
      ...(hedge && !priced ? {
        limitPrice: 'The perpetual order has no limitPrice. Read the public perpetual book. A buy rests at the venue bid. A sell rests at the venue ask. Call this decision tool again with the same arguments and perpLimitPrice set to that price. The next result carries signatures for one compose request.',
      } : {}),
    })
  }
  return payloads
}
