/*
 * Public Paradex reads. The Paradex library imports starknet, and the plugin
 * host has no starknet grant. These calls use the public API only. They do not sign.
 */

const API = 'https://api.prod.paradex.trade/v1'
const OPTION_NAME = /^([A-Z0-9]+)-USD-(\d{1,2}[A-Z]{3}\d{2})-(\d+(?:\.\d+)?)-([CP])$/

function scalar(row, keys) {
  if (!row || typeof row !== 'object') return null
  for (const key of keys) {
    const value = row[key]
    if (value != null && String(value).trim() !== '') return String(value)
  }
  return null
}

export function parseParadexName(value) {
  const name = String(value ?? '').trim().toUpperCase()
  const match = name.match(OPTION_NAME)
  if (!match) return null
  return {
    instrumentName: name,
    currency: match[1],
    expiryToken: match[2],
    strike: match[3],
    optionType: match[4],
  }
}

function expirySeconds(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return null
  return n > 1e12 ? n / 1000 : n
}

function optionTypeOf(market, parsed) {
  const raw = String(market?.option_type ?? parsed?.optionType ?? '').trim().toUpperCase()
  if (raw === 'CALL' || raw === 'C') return 'C'
  if (raw === 'PUT' || raw === 'P') return 'P'
  return parsed?.optionType ?? null
}

/** One Paradex option in the ticker shape the store already keeps. */
export function mapParadexTicker(market, summary) {
  const instrumentName = String(market?.symbol || summary?.symbol || '').trim().toUpperCase()
  const parsed = parseParadexName(instrumentName)
  const greeks = summary?.greeks && typeof summary.greeks === 'object' ? { ...summary.greeks } : {}
  const markIv = scalar(summary, ['mark_iv', 'markIv'])
  if (markIv != null) {
    greeks.iv = markIv
    greeks.mark_iv = markIv
  }
  const delta = scalar(summary, ['delta']) ?? scalar(greeks, ['delta', 'd'])
  if (delta != null && greeks.delta == null) greeks.delta = delta
  const indexPx = scalar(summary, ['underlying_price', 'index'])
  return {
    instrumentName,
    bidPx: scalar(summary, ['bid', 'best_bid_price']),
    askPx: scalar(summary, ['ask', 'best_ask_price']),
    markPx: scalar(summary, ['mark_price', 'mark']),
    indexPx,
    strike: scalar(market, ['strike_price', 'strike']) ?? parsed?.strike ?? null,
    expiry: expirySeconds(market?.expiry_at ?? market?.expiryAt),
    optionType: optionTypeOf(market, parsed),
    greeks: Object.keys(greeks).length ? greeks : null,
    forward: indexPx,
    volume: scalar(summary, ['volume_24h', 'volume']),
    openInterest: scalar(summary, ['open_interest', 'oi']),
    bidSize: scalar(summary, ['bid_size']),
    askSize: scalar(summary, ['ask_size']),
  }
}

async function get(path, query) {
  const url = new URL(`${API}${path}`)
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value == null || value === '') continue
      url.searchParams.set(key, String(value))
    }
  }
  const res = await fetch(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(45_000),
  })
  const text = await res.text()
  if (!res.ok || !text.trim()) {
    throw new Error(`Paradex ${path} HTTP ${res.status}: ${text.slice(0, 180) || 'empty body'}`)
  }
  let json
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error(`Paradex ${path} returned non-JSON`)
  }
  return Array.isArray(json?.results) ? json.results : []
}

/** Listed option markets and the ALL summary, fetched once for a capture. */
export async function fetchParadexOptionBook() {
  const [markets, summaries] = await Promise.all([
    get('/markets', { asset_kind: 'OPTION' }),
    get('/markets/summary', { market: 'ALL' }),
  ])
  return { markets, summaries }
}

export function paradexTickersFor(book, currency) {
  const name = String(currency || '').trim().toUpperCase()
  if (!name) throw new Error('currency is required')
  const summaries = new Map()
  for (const row of book?.summaries ?? []) {
    const symbol = String(row?.symbol || '').trim().toUpperCase()
    if (symbol) summaries.set(symbol, row)
  }
  const tickers = []
  for (const market of book?.markets ?? []) {
    const symbol = String(market?.symbol || '').trim().toUpperCase()
    const parsed = parseParadexName(symbol)
    const base = String(market?.base_currency || parsed?.currency || '').trim().toUpperCase()
    if (!symbol || base !== name) continue
    tickers.push(mapParadexTicker(market, summaries.get(symbol)))
  }
  tickers.sort((a, b) => Number(a.expiry) - Number(b.expiry) || Number(a.strike) - Number(b.strike) || a.instrumentName.localeCompare(b.instrumentName))
  return { currency: name, tickers: tickers.filter((row) => row.instrumentName) }
}

export async function fetchParadexTickers({ currency } = {}) {
  return paradexTickersFor(await fetchParadexOptionBook(), currency)
}
