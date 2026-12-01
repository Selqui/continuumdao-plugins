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

export function payloadsFor(result, subaccountId) {
  return result.actions.map((action) => {
    if (action.kind === 'cancel') {
      return {
        kind: 'cancel',
        tool: 'ctm_derive_build_cancel_multisign',
        toolArguments: {
          instrumentName: action.instrumentName,
          orderId: action.orderId,
          subaccountId,
          chainId: 1,
        },
      }
    }
    const hedge = action.kind === 'hedge'
    const toolArguments = {
      instrumentName: action.instrumentName,
      direction: action.side,
      amount: String(action.amount),
      maxFee: '1000',
      subaccountId,
      timeInForce: 'post_only',
      chainId: 1,
      ...(action.kind === 'replace' && action.orderId ? { orderIdToCancel: action.orderId } : {}),
      ...(action.kind === 'replace' && !action.orderId && action.nonce ? { nonceToCancel: action.nonce } : {}),
      ...(action.ticket === 'twap' ? {
        ticketKind: 'twap',
        algoDurationSec: action.algoDurationSec,
        algoNumSlices: action.algoNumSlices,
      } : {}),
    }
    if (hedge) {
      return {
        kind: 'hedge',
        tool: 'ctm_derive_build_place_order_multisign',
        toolArguments,
        limitPrice: 'Read the public perpetual book first. A buy rests at the venue bid. A sell rests at the venue ask. Put that price in toolArguments.limitPrice before calling the tool.',
      }
    }
    return {
      kind: action.kind,
      tool: action.kind === 'replace' ? 'ctm_derive_build_replace_order_multisign' : 'ctm_derive_build_place_order_multisign',
      toolArguments: { ...toolArguments, limitPrice: String(action.limitPrice) },
    }
  })
}
