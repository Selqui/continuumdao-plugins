import { decideUnderlying } from './decide.js'

function finite(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function indexOf(document) {
  const direct = finite(document.index)
  if (direct != null) return direct
  for (const row of document.rows ?? document.tickers ?? []) {
    const index = finite(row.indexPx ?? row.index ?? row.I)
    if (index != null && index > 0) return index
  }
  return null
}

/**
 * Replay stored snapshots. Each bar refits the surface.
 * A stored bid at or above the resting ask sells. A stored ask at or below the resting bid buys.
 * The ledger is split into spread PnL, the greek path, and the perpetual hedge PnL.
 */
export function replayBook(documents, options = {}) {
  const held = new Map()
  const resting = new Map()
  let cash = 0
  let greekPnl = 0
  let hedgePnl = 0
  let prevIndex = null
  let prevDelta = 0
  let hedgeSize = 0
  let lastContracts = []
  for (const document of documents ?? []) {
    const index = indexOf(document)
    if (prevIndex != null && index != null) {
      greekPnl += prevDelta * (index - prevIndex)
      hedgePnl += hedgeSize * (index - prevIndex)
    }
    const rows = document.rows ?? document.tickers ?? []
    for (const row of rows) {
      const name = String(row.instrumentName ?? '').toUpperCase()
      const quote = resting.get(name)
      if (!quote) continue
      const bid = finite(row.bid ?? row.bidPx)
      const ask = finite(row.ask ?? row.askPx)
      if (quote.ask != null && bid != null && bid >= quote.ask) {
        cash += quote.ask * quote.amount
        held.set(name, (held.get(name) ?? 0) - quote.amount)
      } else if (quote.bid != null && ask != null && ask <= quote.bid) {
        cash -= quote.bid * quote.amount
        held.set(name, (held.get(name) ?? 0) + quote.amount)
      }
    }
    const positions = [...held.entries()].map(([instrumentName, amount]) => ({ instrumentName, amount }))
    const decision = decideUnderlying(rows, {
      ...options,
      now: document.ts,
      positions,
      openOrders: [],
    })
    lastContracts = decision.contracts
    resting.clear()
    for (const action of decision.actions) {
      if (action.kind === 'hedge') {
        const amount = finite(action.amount)
        if (amount != null) hedgeSize += action.side === 'buy' ? amount : -amount
        continue
      }
      if (action.kind !== 'place' && action.kind !== 'replace') continue
      const quote = resting.get(action.instrumentName) ?? { amount: action.amount }
      if (action.side === 'buy') quote.bid = action.limitPrice
      if (action.side === 'sell') quote.ask = action.limitPrice
      quote.amount = action.amount
      resting.set(action.instrumentName, quote)
    }
    prevDelta = 0
    for (const [name, amount] of held) {
      const contract = decision.contracts.find((row) => row.instrumentName === name)
      if (contract) prevDelta += amount * contract.delta
    }
    if (index != null) prevIndex = index
  }
  let mark = 0
  for (const [name, amount] of held) {
    const contract = lastContracts.find((row) => row.instrumentName === name)
    if (contract) mark += amount * contract.fair
  }
  return {
    spreadPnl: cash + mark,
    greekPnl,
    hedgePnl,
  }
}
