/*
 * Multi-leg spreads from one snapshot.
 * A long leg is bought at the ask and sold at the bid.
 * A short leg is sold at the bid and bought back at the ask.
 */

function sameLeg(row, leg) {
  if (leg.instrumentName && row.instrumentName === leg.instrumentName) return true
  const type = String(leg.type ?? '').toLowerCase()
  const rowType = String(row.type ?? '').toLowerCase()
  const typeOk = type === rowType || (type === 'c' && rowType === 'call') || (type === 'p' && rowType === 'put')
    || (type === 'call' && rowType === 'call') || (type === 'put' && rowType === 'put')
  return typeOk && Number(row.strike) === Number(leg.strike) && Number(row.expiry) === Number(leg.expiry)
}

function label(leg) {
  return leg.instrumentName ?? `${leg.type ?? ''} ${leg.strike ?? ''} ${leg.expiry ?? ''}`.trim()
}

function addGreek(sum, size, value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return sum
  return sum + size * n
}

/** Spread rows for the definitions the caller passes. Missing legs are named and skipped. */
export function buildSpreads(snapshot, definitions) {
  const tickers = snapshot?.tickers ?? []
  return (definitions ?? []).map((definition) => {
    const missing = []
    const legs = []
    let netMark = 0
    let netBid = 0
    let netAsk = 0
    let netDelta = 0
    let netGamma = 0
    let netTheta = 0
    let netVega = 0
    let priced = true
    for (const leg of definition.legs ?? []) {
      const size = Number(leg.size)
      const match = tickers.find((row) => sameLeg(row, leg))
      if (!match || !Number.isFinite(size) || size === 0) {
        missing.push(label(leg))
        priced = false
        continue
      }
      const mark = Number(match.mark)
      const bid = Number(match.bid)
      const ask = Number(match.ask)
      if (!Number.isFinite(mark) || !Number.isFinite(bid) || !Number.isFinite(ask)) {
        missing.push(label(leg))
        priced = false
        continue
      }
      netMark += size * mark
      if (size > 0) {
        netAsk += size * ask
        netBid += size * bid
      } else {
        netAsk += size * bid
        netBid += size * ask
      }
      netDelta = addGreek(netDelta, size, match.delta)
      netGamma = addGreek(netGamma, size, match.gamma)
      netTheta = addGreek(netTheta, size, match.theta)
      netVega = addGreek(netVega, size, match.vega)
      legs.push({
        instrumentName: match.instrumentName ?? null,
        strike: match.strike,
        expiry: match.expiry,
        type: match.type,
        size,
      })
    }
    return {
      name: definition.name ?? null,
      legs,
      missing,
      netMark: priced ? netMark : null,
      netBid: priced ? netBid : null,
      netAsk: priced ? netAsk : null,
      netBidAskWidth: priced ? netAsk - netBid : null,
      netDelta,
      netGamma,
      netTheta,
      netVega,
    }
  })
}
