import { readDeriveTicker, fitMarket, quoteOrders, perpHedge, selectActions } from '@continuumdao/quantlib'

export const SIGNATURE_CAP = 10
export const PAPER_COLLATERAL = 1000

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

/**
 * One underlying. Returns fits, failures, quotes, the hedge, and at most ten signatures.
 * Hedge first. The rest of the book waits for the next pass.
 */
export function decideUnderlying(rows, options = {}) {
  const now = options.now ?? Math.floor(Date.now() / 1000)
  const currency = String(options.currency || '').toUpperCase()
  const fitted = fitMarket(tickersFrom(rows, now), {
    now,
    errorCap: options.errorCap ?? 0.02,
    expiryStartDays: options.expiryStartDays,
    expiryDurationDays: options.expiryDurationDays,
    minDelta: options.minDelta,
    maxDelta: options.maxDelta,
    rate: 0,
    events: options.events,
  })
  const budget = (options.collateral ?? PAPER_COLLATERAL) * ((options.percent ?? 5) / 100)
  const orders = quoteOrders(fitted.contracts, {
    halfSpread: options.halfSpread ?? 1,
    shade: options.shade ?? 0,
    amountStep: options.amountStep ?? 0.01,
    budget,
    inventory: inventoryOf(options.positions, currency),
    openOrders: options.openOrders ?? [],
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
    actions: selected.actions,
    deferred: selected.deferred,
  }
}

function orderOf(action, subaccountId, perpLimitPrice) {
  const limit = action.limitPrice != null ? action.limitPrice : (action.kind === 'hedge' ? perpLimitPrice : null)
  return {
    instrumentName: action.instrumentName,
    direction: action.side,
    amount: String(action.amount),
    timeInForce: 'post_only',
    ...(limit != null && Number.isFinite(Number(limit)) ? { limitPrice: String(limit) } : {}),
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
