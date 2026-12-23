function trimNumber(value, decimals) {
  const n = Number(value)
  if (!(n > 0)) return '0'
  return n.toFixed(decimals).replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '')
}

export function sameLimit(left, right) {
  const a = Number(left)
  const b = Number(right)
  if (!(a > 0) || !(b > 0)) return false
  const factor = 1e6
  return (Math.round(a * factor) / factor).toFixed(6) === (Math.round(b * factor) / factor).toFixed(6)
}

export function levelPrice(level) {
  if (Array.isArray(level)) return Number(level[0])
  return Number(level && (level.px != null ? level.px : level.price))
}

export function levelSize(level) {
  if (Array.isArray(level)) return Number(level[1])
  return Number(level && (level.sz != null ? level.sz : level.size))
}

export function l2BookSides(data) {
  const levels = data && data.levels
  if (!Array.isArray(levels) || levels.length < 2) return { bids: [], asks: [] }
  return {
    bids: Array.isArray(levels[0]) ? levels[0] : [],
    asks: Array.isArray(levels[1]) ? levels[1] : [],
  }
}

export function offeredSizeAtLimit(book, side, limitPx) {
  const levels = side === 'long' ? book && book.asks : side === 'short' ? book && book.bids : null
  let size = 0
  for (const level of levels || []) {
    if (!sameLimit(levelPrice(level), limitPx)) continue
    const sz = levelSize(level)
    if (sz > 0) size += sz
  }
  return size
}

export function entryOfferBlock(input) {
  const side = input && input.side
  const limitPx = Number(input && input.limitPx)
  const orderSize = Number(input && input.orderSize)
  if ((side !== 'long' && side !== 'short') || !(limitPx > 0) || !(orderSize > 0)) {
    return { block: false, offeredSize: 0, reason: '' }
  }
  if (input.readError) {
    return {
      block: true,
      offeredSize: 0,
      reason: 'The offer at the entry could not be read, so no position was opened.',
    }
  }
  const offeredSize = offeredSizeAtLimit(input.book, side, limitPx)
  if (offeredSize + 1e-12 >= orderSize) {
    return {
      block: true,
      offeredSize,
      reason: `The book offers ${trimNumber(offeredSize, 8)} at the entry ${trimNumber(limitPx, 6)}. The order is ${trimNumber(orderSize, 8)}, so no position was opened.`,
    }
  }
  return { block: false, offeredSize, reason: '' }
}

export function markStopBlock(input) {
  const side = input && input.side
  const mark = Number(input && input.mark)
  const stop = Number(input && input.stop)
  if ((side !== 'long' && side !== 'short') || !(stop > 0)) {
    return { block: false, reason: '' }
  }
  if (input.readError || !(mark > 0)) {
    return {
      block: true,
      reason: 'The mark could not be read, so no position was opened.',
    }
  }
  const through = side === 'long' ? !(mark > stop) : !(mark < stop)
  if (through) {
    const sideWord = side === 'long' ? 'above' : 'below'
    return {
      block: true,
      reason: `The mark ${trimNumber(mark, 6)} is not ${sideWord} the stop ${trimNumber(stop, 6)}, so no position was opened.`,
    }
  }
  return { block: false, reason: '' }
}
