const INTERVAL_MS = {
  hyperliquid: {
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
    '3d': 259_200_000,
    '1w': 604_800_000,
    '1M': 2_592_000_000,
  },
  derive: {
    '1m': 60_000,
    '5m': 300_000,
    '15m': 900_000,
    '30m': 1_800_000,
    '1h': 3_600_000,
    '4h': 14_400_000,
    '1d': 86_400_000,
    '1w': 604_800_000,
  },
  paradex: {
    '1m': 60_000,
    '3m': 180_000,
    '5m': 300_000,
    '15m': 900_000,
    '30m': 1_800_000,
    '1h': 3_600_000,
    '4h': 14_400_000,
    '1d': 86_400_000,
    '1w': 604_800_000,
  },
  arcus: {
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
    '3d': 259_200_000,
    '1w': 604_800_000,
  },
  gmx: {
    '1m': 60_000,
    '5m': 300_000,
    '15m': 900_000,
    '1h': 3_600_000,
    '4h': 14_400_000,
    '1d': 86_400_000,
    '1w': 604_800_000,
    '1M': 2_592_000_000,
  },
  'the-graph': {
    '1m': 60_000,
    '5m': 300_000,
    '15m': 900_000,
    '30m': 1_800_000,
    '1h': 3_600_000,
    '2h': 7_200_000,
    '4h': 14_400_000,
    '6h': 21_600_000,
    '8h': 28_800_000,
    '12h': 43_200_000,
    '1d': 86_400_000,
    '2d': 172_800_000,
    '3d': 259_200_000,
    '1w': 604_800_000,
    '1M': 2_592_000_000,
  },
}

const DEFAULT_CHAIN = { hyperliquid: 999, derive: 1, paradex: 1, arcus: 4663, gmx: 42161, 'the-graph': 1 }

/** YAML key `uniswap-v4` is the same candle source as `the-graph`. */
const SOURCE_ID = { 'uniswap-v4': 'the-graph' }

function parseYaml(text) {
  const root = {}
  const stack = [{ indent: -1, value: root }]
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, '')
    if (!line.trim()) continue
    const indent = line.match(/^ */)[0].length
    const content = line.trim()
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop()
    const frame = stack[stack.length - 1]
    if (content.startsWith('- ')) {
      if (!Array.isArray(frame.value)) {
        if (!frame.parent || !frame.key) throw new Error(`List item is not under a key: ${content}`)
        const list = []
        frame.parent[frame.key] = list
        frame.value = list
      }
      const item = {}
      frame.value.push(item)
      const rest = content.slice(2).trim()
      if (rest) assignPair(item, rest)
      stack.push({ indent, value: item })
      continue
    }
    const colon = content.indexOf(':')
    if (colon <= 0) throw new Error(`Expected key: value in ohlcv-sources.yaml: ${content}`)
    const key = content.slice(0, colon).trim()
    const rest = content.slice(colon + 1).trim()
    if (Array.isArray(frame.value)) throw new Error(`Expected a list item under ${key}`)
    if (!rest) {
      const child = {}
      frame.value[key] = child
      stack.push({ indent, value: child, parent: frame.value, key })
      continue
    }
    frame.value[key] = parseScalar(rest)
  }
  return root
}

function assignPair(target, text) {
  const colon = text.indexOf(':')
  if (colon <= 0) throw new Error(`Expected key: value on a list item: ${text}`)
  target[text.slice(0, colon).trim()] = parseScalar(text.slice(colon + 1).trim())
}

function parseScalar(text) {
  if (text.startsWith('[') && text.endsWith(']')) {
    return text
      .slice(1, -1)
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
  }
  if (text === 'true') return true
  if (text === 'false') return false
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text)
  return text
}

function pauseSecondsOf(value, source) {
  if (value == null || value === '') return 0
  const seconds = Number(value)
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new Error(`${source} pauseSeconds must be a non-negative number of seconds`)
  }
  return seconds
}

function asList(value) {
  if (Array.isArray(value)) return value
  if (value && typeof value === 'object') return [value]
  return []
}

/**
 * Expand the skill YAML into one series per source, market, and interval.
 * `enabled: false` omits that source. A missing `enabled` stays on.
 * Limits are the YAML numbers. The sync clamps them to the venue hard cap.
 */
export function planOhlcvSources(text) {
  const doc = parseYaml(text)
  const sources = doc.sources
  if (!sources || typeof sources !== 'object' || Array.isArray(sources)) {
    throw new Error('ohlcv-sources.yaml needs a sources map')
  }
  const series = []
  const disabled = []
  for (const [rawSource, block] of Object.entries(sources)) {
    const source = SOURCE_ID[rawSource] ?? rawSource
    const intervalsForSource = INTERVAL_MS[source]
    if (!intervalsForSource) throw new Error(`Unknown OHLCV source: ${rawSource}`)
    if (block.enabled === false) {
      disabled.push(source)
      continue
    }
    const intervals = asList(block.intervals).map((item) => String(item).trim()).filter(Boolean)
    if (intervals.length === 0) throw new Error(`${rawSource} needs intervals`)
    const markets = asList(block.markets)
    if (markets.length === 0) throw new Error(`${rawSource} needs markets`)
    const chainDefault = block.chainId ?? DEFAULT_CHAIN[source]
    const pauseSeconds = pauseSecondsOf(block.pauseSeconds, rawSource)
    for (const market of markets) {
      const chainId = Number(market.chainId ?? chainDefault)
      if (!Number.isFinite(chainId)) throw new Error(`${rawSource} market is missing chainId`)
      const identity = marketIdentity(source, market)
      for (const interval of intervals) {
        const intervalMs = intervalsForSource[interval]
        if (!intervalMs) {
          throw new Error(`${rawSource} does not support interval ${interval}. Valid: ${Object.keys(intervalsForSource).join(', ')}`)
        }
        series.push({
          source,
          chainId,
          market: identity.market,
          interval,
          intervalMs,
          maxCandles: block.maxCandles ?? null,
          maxLookbackDays: block.maxLookbackDays ?? null,
          pauseSeconds,
          coin: identity.coin,
          dex: identity.dex,
          marketKind: identity.marketKind,
          venueMarket: identity.venueMarket,
        })
      }
    }
  }
  return { series, disabled }
}

export function expandOhlcvSources(text) {
  return planOhlcvSources(text).series
}

function marketIdentity(source, market) {
  if (source === 'hyperliquid') {
    const coin = String(market.coin ?? '').trim()
    if (!coin) throw new Error('A Hyperliquid market needs coin')
    const dex = market.dex != null && String(market.dex).trim() ? String(market.dex).trim() : undefined
    // A builder perp is the full coin, such as xyz:NVDA. Do not prefix that again.
    const full = coin.includes(':') ? coin : dex ? `${dex}:${coin}` : coin
    const venue = full.includes(':') ? full.slice(0, full.indexOf(':')) : dex
    return { market: full, coin: full, dex: venue, marketKind: 'perp', venueMarket: full }
  }
  if (source === 'derive') {
    const marketKind = String(market.marketKind ?? 'perp')
    const currency = String(market.currency ?? '').trim().toUpperCase()
    const named = String(market.instrumentName ?? '').trim().toUpperCase()
    const venueMarket = named || (marketKind === 'perp' && currency ? `${currency}-PERP` : currency)
    if (!venueMarket) throw new Error('A Derive market needs currency or instrumentName')
    if (!['option', 'index', 'perp'].includes(marketKind)) {
      throw new Error(`Derive marketKind must be option, index, or perp`)
    }
    return { market: `${marketKind}:${venueMarket}`, coin: currency || venueMarket, marketKind, venueMarket }
  }
  if (source === 'paradex') {
    const named = String(market.market ?? market.symbol ?? '').trim().toUpperCase()
    const coin = String(market.coin ?? '').trim().toUpperCase()
    const venueMarket = named || (coin ? (coin.includes('-') ? coin : `${coin}-USD-PERP`) : '')
    if (!venueMarket) throw new Error('A Paradex market needs coin or market')
    const marketKind = venueMarket.endsWith('-PERP') ? 'perp' : /-[CP]$/.test(venueMarket) ? 'option' : 'spot'
    return { market: `${marketKind}:${venueMarket}`, coin: coin || venueMarket, marketKind, venueMarket }
  }
  if (source === 'arcus') {
    const coin = String(market.coin ?? market.market ?? '').trim()
    if (!coin) throw new Error('An Arcus market needs coin')
    const venueMarket = coin.includes('-') ? coin : `${coin.toUpperCase()}-USD`
    return { market: `perp:${venueMarket}`, coin, marketKind: 'perp', venueMarket }
  }
  if (source === 'gmx') {
    const symbol = String(market.symbol ?? '').trim()
    if (!symbol) throw new Error('A GMX market needs symbol')
    return { market: symbol, coin: symbol, marketKind: 'perp', venueMarket: symbol }
  }
  if (source === 'the-graph') {
    const poolPreset = String(market.poolPreset ?? '').trim()
    if (!poolPreset) throw new Error('A The Graph market needs poolPreset')
    const quote = String(market.quoteToken ?? 'token0').trim() || 'token0'
    const marketKey = quote === 'token0' ? `preset:${poolPreset}` : `preset:${poolPreset}:${quote}`
    return { market: marketKey, coin: poolPreset, marketKind: 'spot', venueMarket: poolPreset }
  }
  throw new Error(`Unknown OHLCV source: ${source}`)
}
