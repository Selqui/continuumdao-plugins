export const SWEEP_BARS = 5
export const SWEEP_WICK_ATR_GAP = 0.25

export function reclaimBars(value) {
  const n = Number(value)
  return Number.isInteger(n) && n >= 1 ? n : SWEEP_BARS
}

export function intervalMsFromHours(hours) {
  const n = Number(hours)
  return n > 0 ? n * 3600 * 1000 : null
}

export function barTimeMs(bar) {
  const raw = Number(bar && (bar.timestampMs ?? bar.t ?? bar.time))
  if (!(raw > 0)) return null
  return raw < 1e12 ? raw * 1000 : raw
}

export function barIsClosed(bar, nowMs, intervalMs) {
  const start = barTimeMs(bar)
  if (!(start > 0) || !(intervalMs > 0) || !(nowMs > 0)) return true
  return nowMs >= start + intervalMs
}

export function closedRows(rows, nowMs, intervalMs) {
  return (rows || []).filter((bar) => bar && barIsClosed(bar, nowMs, intervalMs))
}

export function wickedThrough(side, bar, invalidation) {
  if (!(invalidation > 0) || !bar) return false
  if (side === 'long') return Number(bar.low) <= invalidation
  if (side === 'short') return Number(bar.high) >= invalidation
  return false
}

export function closedBackThrough(side, close, invalidation) {
  const px = Number(close)
  if (!(px > 0) || !(invalidation > 0)) return false
  if (side === 'long') return px > invalidation
  if (side === 'short') return px < invalidation
  return false
}

export function priceBeyond(side, price, invalidation) {
  const px = Number(price)
  if (!(px > 0) || !(invalidation > 0)) return true
  if (side === 'long') return px <= invalidation
  if (side === 'short') return px >= invalidation
  return true
}

export function priceBackThrough(side, price, invalidation) {
  return closedBackThrough(side, price, invalidation)
}

export function sweepEntryPrice(side, lastClose, current) {
  const close = Number(lastClose)
  const now = Number(current)
  if (!(close > 0)) return null
  if (!(now > 0)) return close
  if (side === 'long') return now < close ? now : close
  if (side === 'short') return now > close ? now : close
  return null
}

export function atrOffsetStop(side, entry, atr, pct) {
  const px = Number(entry)
  const range = Number(atr)
  const offset = Number(pct)
  if (!(px > 0) || !(range > 0) || !(offset > 0)) return null
  const stop = side === 'long' ? px - range * (offset / 100) : side === 'short' ? px + range * (offset / 100) : null
  return stop > 0 ? stop : null
}

export function armSweep(idea, signalAtMs) {
  const side = idea && idea.side
  const originalEntry = Number(idea && idea.entry && idea.entry.price)
  const originalInvalidation = Number(idea && idea.invalidation && idea.invalidation.price)
  const target = Number(idea && idea.target && idea.target.price)
  if ((side !== 'long' && side !== 'short') || !(originalEntry > 0) || !(originalInvalidation > 0) || !(signalAtMs > 0)) {
    return null
  }
  return {
    side,
    originalEntry,
    originalInvalidation,
    target: target > 0 ? target : null,
    signalAtMs,
    wickAtMs: null,
    wickExtreme: null,
    reclaimed: false,
  }
}

export function sweepExtreme(side, rows, wickAtMs, intervalMs, currentPrice) {
  if ((side !== 'long' && side !== 'short') || !(wickAtMs > 0)) return null
  let extreme = null
  const consider = (value) => {
    const px = Number(value)
    if (!(px > 0)) return
    if (extreme == null) extreme = px
    else extreme = side === 'long' ? Math.min(extreme, px) : Math.max(extreme, px)
  }
  for (const bar of rows || []) {
    const start = barTimeMs(bar)
    if (start == null) continue
    const ends = intervalMs > 0 ? start + intervalMs : start
    if (intervalMs > 0 ? ends <= wickAtMs : start < wickAtMs) continue
    consider(side === 'long' ? bar.low : bar.high)
  }
  consider(currentPrice)
  return extreme
}

export function wickStop(side, extreme, atr, gap = SWEEP_WICK_ATR_GAP) {
  const px = Number(extreme)
  const range = Number(atr)
  const fraction = Number(gap)
  if ((side !== 'long' && side !== 'short') || !(px > 0) || !(range > 0) || !(fraction > 0)) return null
  const stop = side === 'long' ? px - range * fraction : side === 'short' ? px + range * fraction : null
  return stop > 0 ? stop : null
}

function protectiveStop(side, entry, stop) {
  return stop > 0 && (side === 'long' ? stop < entry : stop > entry)
}

export function reclaimStop(side, entry, extreme, atr, settings) {
  const px = Number(entry)
  const atrStop = offsetStop(side, px, atr, settings)
  const beyondWick = wickStop(side, extreme, atr)
  const stops = [atrStop, beyondWick].filter((stop) => protectiveStop(side, px, stop))
  if (!stops.length) return null
  const stop = side === 'long' ? Math.min(...stops) : Math.max(...stops)
  return {
    stop,
    from: beyondWick != null && stop === beyondWick ? 'wick' : 'atr',
  }
}

function barsFrom(rows, fromMs) {
  return (rows || []).filter((bar) => {
    const t = barTimeMs(bar)
    return t != null && t >= fromMs
  })
}

// The trigger candle is candle 0. Later closed candles are 1, 2, and so on.
export function barsSinceTrigger(rows, signalAtMs, nowMs, intervalMs) {
  if (!(signalAtMs > 0)) return 0
  return closedRows(rows, nowMs, intervalMs).filter((bar) => {
    const t = barTimeMs(bar)
    return t != null && t > signalAtMs
  }).length
}

export function advanceSweep(state, rows, nowMs, intervalMs, currentPrice, bars) {
  const limit = reclaimBars(bars)
  if (!state || (state.side !== 'long' && state.side !== 'short')) {
    return { action: 'drop', state: null, reason: 'The waiting open was dropped.' }
  }
  const closed = closedRows(rows, nowMs, intervalMs)
  const watched = barsFrom(rows, state.signalAtMs)
  let next = { ...state }
  const wickBar = watched.find((bar) => wickedThrough(next.side, bar, next.originalInvalidation))
  const markWick = priceBeyond(next.side, currentPrice, next.originalInvalidation)
  if (!next.wickAtMs && (wickBar || markWick)) {
    next.wickAtMs = wickBar ? barTimeMs(wickBar) : nowMs
    next.reclaimed = false
  }
  if (next.wickAtMs) {
    next.wickExtreme = sweepExtreme(next.side, rows, next.wickAtMs, intervalMs, currentPrice)
  }
  if (!next.wickAtMs) {
    const passed = barsSinceTrigger(rows, next.signalAtMs, nowMs, intervalMs)
    if (passed >= limit) {
      return {
        action: 'drop',
        state: null,
        reason: `No wick within ${limit} bars of the trigger candle. The open was dropped.`,
      }
    }
    return {
      action: 'wait',
      state: next,
      reason: 'The open is waiting for a wick through the original invalidation.',
    }
  }
  const afterWick = closed.filter((bar) => {
    const t = barTimeMs(bar)
    return t != null && t >= next.wickAtMs
  })
  const reclaim = afterWick.find((bar) => closedBackThrough(next.side, bar.close, next.originalInvalidation))
  if (reclaim) next.reclaimed = true
  else next.reclaimed = false
  if (!next.reclaimed) {
    const wickClosed = afterWick.length > 0 && barTimeMs(afterWick[0]) === next.wickAtMs
    const later = wickClosed ? afterWick.length - 1 : afterWick.length
    if (later >= limit) {
      return {
        action: 'drop',
        state: null,
        reason: `${limit} bars closed beyond the original invalidation. The open was dropped.`,
      }
    }
    return {
      action: 'wait',
      state: next,
      reason: 'The invalidation was wicked. The open waits for a candle close back through that level.',
    }
  }
  if (priceBeyond(next.side, currentPrice, next.originalInvalidation)) {
    return {
      action: 'wait',
      state: next,
      reason: 'Price is still beyond the original invalidation. The open waits.',
    }
  }
  const last = closed.at(-1)
  const entry = sweepEntryPrice(next.side, last && last.close, currentPrice)
  if (!priceBackThrough(next.side, entry, next.originalInvalidation)) {
    return {
      action: 'wait',
      state: next,
      reason: 'The entry price is not back through the original invalidation. The open waits.',
    }
  }
  return { action: 'open', state: next, entry, reason: '' }
}

function notePrice(value) {
  const n = Number(value)
  if (!(n > 0)) return ''
  return String(Number(n.toFixed(6)))
}

function barsBeyond(state, rows, nowMs, intervalMs) {
  if (!state || !state.wickAtMs) return 0
  const closed = closedRows(rows, nowMs, intervalMs)
  const afterWick = closed.filter((bar) => {
    const t = barTimeMs(bar)
    return t != null && t >= state.wickAtMs
  })
  const wickClosed = afterWick.length > 0 && barTimeMs(afterWick[0]) === state.wickAtMs
  return wickClosed ? Math.max(0, afterWick.length - 1) : afterWick.length
}

export function sweepNote(input) {
  const state = input && input.state
  const side = (state && state.side) || (input && input.side) || ''
  const entry = notePrice(state && state.originalEntry)
  const invalidation = notePrice(state && state.originalInvalidation)
  const price = notePrice(input && input.currentPrice)
  const who = side === 'long' || side === 'short' ? `${side} ` : ''
  const levels = [
    entry ? `Original entry ${entry}` : '',
    invalidation ? `Original invalidation ${invalidation}` : '',
    price ? `Current price ${price}` : '',
  ].filter(Boolean).join('. ')
  const tail = levels ? ` ${levels}.` : ''
  if (input && input.action === 'drop') {
    if (input.dropReason) return `${input.dropReason}${tail}`
    const bars = reclaimBars(input.reclaimBars)
    return `${bars} bars closed beyond the original invalidation. The ${who}open was dropped.${tail}`
  }
  if (input && input.action === 'open') {
    const limit = notePrice(input.entry)
    const stop = notePrice(input.stop)
    const stopText = input.stopFrom === 'wick'
      ? `The stop is just beyond the sweep wick ${stop}`
      : `The stop is the ATR offset ${stop}`
    return `A candle closed back through the original invalidation. The ${who}limit is ${limit}. ${stopText}.${tail}`
  }
  if (input && input.recorded) {
    const bars = reclaimBars(input && input.reclaimBars)
    return `The ${who}open is recorded and not placed. The trigger candle is candle 0. It waits up to ${bars} bars for a wick through the original invalidation. If those bars pass with no wick, the idea is dropped.${tail}`
  }
  if (state && !state.wickAtMs) {
    const passed = Number(input && input.barsSinceTrigger) || 0
    const bars = reclaimBars(input && input.reclaimBars)
    return `The ${who}open is waiting for a wick through the original invalidation. The trigger candle is candle 0. ${passed} of ${bars} bars have passed. If those bars pass with no wick, the idea is dropped.${tail}`
  }
  if (state && !state.reclaimed) {
    const closed = Number(input && input.barsBeyond) || 0
    const bars = reclaimBars(input.reclaimBars)
    return `The original invalidation was wicked. ${closed} of ${bars} bars have closed beyond it. The open waits for a candle close back through that level.${tail}`
  }
  if (input && input.beyond) {
    return `A candle closed back through the original invalidation. Price is still beyond that level. The open waits.${tail}`
  }
  if (input && input.outside) {
    const limit = notePrice(input.entry)
    return `The reclaim price ${limit} is not back through the original invalidation. The open waits.${tail}`
  }
  if (input && input.noStop) {
    return `The reclaim stop could not be read. The open waits.${tail}`
  }
  return `The ${who}open is waiting.${tail}`
}

export function sweepIdea(state, entry, stop, stopFrom) {
  const idea = {
    status: 'clear',
    side: state.side,
    entry: { price: entry, label: 'reclaim' },
    invalidation: { price: stop, label: stopFrom === 'wick' ? 'sweep wick' : 'ATR offset' },
  }
  const target = Number(state.target)
  if (state.side === 'long' && target > entry) idea.target = { price: target }
  if (state.side === 'short' && target > 0 && target < entry) idea.target = { price: target }
  return idea
}

export function offsetStop(side, entry, atr, settings) {
  const source = settings && typeof settings === 'object' ? settings : {}
  const mode = String(source.invalidationOffsetMode || 'atr').toLowerCase()
  const pct = Number(source.invalidationOffsetPct)
  const px = Number(entry)
  if (!(pct > 0) || !(px > 0)) return null
  if (mode === 'price') {
    const stop = side === 'long' ? px * (1 - pct / 100) : side === 'short' ? px * (1 + pct / 100) : null
    return stop > 0 ? stop : null
  }
  return atrOffsetStop(side, px, atr, pct)
}

export function signalAtMs(rows, nowMs, intervalMs) {
  const closed = closedRows(rows, nowMs, intervalMs)
  const bar = closed.at(-1) || (rows || []).at(-1)
  return barTimeMs(bar)
}

export function resolveSweepOpen(input) {
  const rows = input && input.rows
  const nowMs = input && input.nowMs
  const intervalMs = input && input.intervalMs
  const currentPrice = input && input.currentPrice
  const idea = input && input.idea
  const bars = reclaimBars(input && input.reclaimBars)
  let state = input && input.state
  if (!state) {
    if (!input || !input.canArm) return { action: 'none', state: null, reason: '' }
    const entry = Number(idea && idea.entry && idea.entry.price)
    const invalidation = Number(idea && idea.invalidation && idea.invalidation.price)
    if (!(entry > 0) || !(invalidation > 0)) return { action: 'none', state: null, reason: '' }
    const armed = armSweep(idea, signalAtMs(rows, nowMs, intervalMs))
    if (!armed) return { action: 'none', state: null, reason: '' }
    const stepped = advanceSweep(armed, rows, nowMs, intervalMs, currentPrice, bars)
    if (stepped.action === 'drop') {
      return {
        ...stepped,
        reason: sweepNote({
          action: 'drop',
          state: armed,
          currentPrice,
          reclaimBars: bars,
          dropReason: stepped.reason,
          barsBeyond: barsBeyond(armed, rows, nowMs, intervalMs),
        }),
      }
    }
    const next = stepped.state || armed
    return {
      action: 'wait',
      state: next,
      reason: sweepNote({
        action: 'wait',
        recorded: !next.wickAtMs,
        state: next,
        currentPrice,
        reclaimBars: bars,
        barsSinceTrigger: barsSinceTrigger(rows, next.signalAtMs, nowMs, intervalMs),
        barsBeyond: barsBeyond(next, rows, nowMs, intervalMs),
        beyond: Boolean(next.reclaimed && priceBeyond(next.side, currentPrice, next.originalInvalidation)),
      }),
    }
  }
  const stepped = advanceSweep(state, rows, nowMs, intervalMs, currentPrice, bars)
  if (stepped.action === 'drop') {
    return {
      ...stepped,
      reason: sweepNote({
        action: 'drop',
        state,
        currentPrice,
        reclaimBars: bars,
        dropReason: stepped.reason,
      }),
    }
  }
  if (stepped.action !== 'open') {
    const next = stepped.state || state
    const limit = sweepEntryPrice(next.side, (closedRows(rows, nowMs, intervalMs).at(-1) || {}).close, currentPrice)
    return {
      ...stepped,
      reason: sweepNote({
        action: 'wait',
        state: next,
        currentPrice,
        reclaimBars: bars,
        barsSinceTrigger: barsSinceTrigger(rows, next.signalAtMs, nowMs, intervalMs),
        barsBeyond: barsBeyond(next, rows, nowMs, intervalMs),
        beyond: Boolean(next.reclaimed && priceBeyond(next.side, currentPrice, next.originalInvalidation)),
        outside: Boolean(next.reclaimed && !priceBeyond(next.side, currentPrice, next.originalInvalidation)
          && !priceBackThrough(next.side, limit, next.originalInvalidation)),
        entry: limit,
      }),
    }
  }
  const extreme = stepped.state.wickExtreme
    || sweepExtreme(stepped.state.side, rows, stepped.state.wickAtMs, intervalMs, currentPrice)
  const chosen = reclaimStop(stepped.state.side, stepped.entry, extreme, input.atr, input.settings)
  const stop = chosen && chosen.stop
  if (!protectiveStop(stepped.state.side, stepped.entry, stop)) {
    return {
      action: 'wait',
      state: stepped.state,
      reason: sweepNote({ action: 'wait', noStop: true, state: stepped.state, currentPrice, entry: stepped.entry }),
    }
  }
  return {
    action: 'open',
    state: { ...stepped.state, wickExtreme: extreme },
    entry: stepped.entry,
    stop,
    idea: sweepIdea(stepped.state, stepped.entry, stop, chosen.from),
    reason: sweepNote({
      action: 'open',
      state: stepped.state,
      currentPrice,
      entry: stepped.entry,
      stop,
      stopFrom: chosen.from,
    }),
  }
}
