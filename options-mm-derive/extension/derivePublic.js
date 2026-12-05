/*
 * Public Derive reads. The Derive library imports viem/accounts, and the plugin
 * host rejects that import before a tool can be registered. These calls use the
 * public API only. They do not sign.
 */

const PRIMARY = 'https://api.derive.xyz/v3'
const FALLBACK = 'https://api.lyra.finance'
const NAME_RE = /^([A-Z0-9]+)-(\d{8})-(\d+(?:\.\d+)?)-([CP])$/
const PAGE_SIZE = 200

function ymdToUnix(ymd) {
  const year = Number(ymd.slice(0, 4))
  const month = Number(ymd.slice(4, 6))
  const day = Number(ymd.slice(6, 8))
  return Date.UTC(year, month - 1, day, 8, 0, 0) / 1000
}

function scalar(row, keys) {
  if (!row || typeof row !== 'object') return null
  for (const key of keys) {
    const value = row[key]
    if (value != null && String(value).trim() !== '') return String(value)
  }
  return null
}

export function mapDeriveTicker(name, row) {
  const instrumentName = String(name || row?.instrument_name || row?.instrumentName || '').trim().toUpperCase()
  const parsed = instrumentName.match(NAME_RE)
  const details = row?.option_details && typeof row.option_details === 'object' ? row.option_details : {}
  const expiryRaw = Number(details.expiry)
  const expiry = Number.isFinite(expiryRaw) && expiryRaw > 1e8
    ? expiryRaw
    : (parsed ? ymdToUnix(parsed[2]) : null)
  const optionTypeRaw = String(details.option_type ?? parsed?.[4] ?? '').trim().toUpperCase()
  const greeks = row?.option_pricing && typeof row.option_pricing === 'object' ? row.option_pricing : null
  return {
    instrumentName,
    bidPx: scalar(row, ['b', 'best_bid_price', 'bid']),
    askPx: scalar(row, ['a', 'best_ask_price', 'ask']),
    markPx: scalar(row, ['M', 'mark_price', 'mark']) ?? scalar(greeks, ['m', 'mark_price']),
    indexPx: scalar(row, ['I', 'index_price', 'index']),
    strike: scalar(details, ['strike']) ?? parsed?.[3] ?? null,
    expiry,
    expiryYmd: parsed?.[2] ?? null,
    optionType: optionTypeRaw === 'C' || optionTypeRaw === 'P' ? optionTypeRaw : null,
    greeks,
    forward: scalar(row, ['f', 'forward']) ?? scalar(greeks, ['f', 'forward']),
    volume: scalar(statsOf(row), ['v', 'volume']),
    openInterest: scalar(statsOf(row), ['oi', 'open_interest']),
    contractCount: scalar(statsOf(row), ['c', 'contracts']),
    bidSize: scalar(row, ['B', 'best_bid_amount']),
    askSize: scalar(row, ['A', 'best_ask_amount']),
    tick: scalar(row, ['tick_size', 'tickSize', 'tick']),
  }
}

function statsOf(row) {
  return row?.stats && typeof row.stats === 'object' ? row.stats : {}
}

async function post(base, method, params) {
  const res = await fetch(`${base}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(params ?? {}),
    signal: AbortSignal.timeout(45_000),
  })
  const text = await res.text()
  if (!res.ok || !text.trim() || text.trim() === 'Not Found') {
    throw new Error(`Derive ${method} HTTP ${res.status}: ${text.slice(0, 180) || 'empty body'}`)
  }
  let json
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error(`Derive ${method} returned non-JSON`)
  }
  if (json?.error) {
    const message = json.error.message ?? JSON.stringify(json.error)
    throw new Error(`Derive ${method} failed: ${message}`)
  }
  return json.result ?? json
}

async function rpc(method, params) {
  try {
    return await post(PRIMARY, method, params)
  } catch (err) {
    try {
      return await post(FALLBACK, method, params)
    } catch (fallbackErr) {
      const first = err instanceof Error ? err.message : String(err)
      const second = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)
      throw new Error(`${first}; ${second}`)
    }
  }
}

export async function fetchDeriveInstrumentTick(instrumentName) {
  const name = String(instrumentName || '').trim().toUpperCase()
  if (!name) return null
  try {
    const result = await rpc('public/get_instrument', { instrument_name: name })
    const instrument = result?.instrument ?? result
    const tick = Number(instrument?.tick_size)
    return tick > 0 ? tick : null
  } catch {
    return null
  }
}

export async function fetchDeriveExpiries({ currency, expired = false } = {}) {
  const name = String(currency || '').trim().toUpperCase()
  if (!name) throw new Error('currency is required')
  const instruments = []
  for (let page = 1; page <= 40; page += 1) {
    const result = await rpc('public/get_all_instruments', {
      instrument_type: 'option',
      currency: name,
      expired: Boolean(expired),
      page,
      page_size: PAGE_SIZE,
    })
    const pageRows = Array.isArray(result?.instruments) ? result.instruments : []
    instruments.push(...pageRows)
    const pages = Number(result?.pagination?.num_pages)
    if (pageRows.length < PAGE_SIZE || (Number.isFinite(pages) && page >= pages)) break
  }
  return {
    currency: name,
    instruments: instruments.map((row) => ({
      instrumentName: String(row?.instrument_name || '').toUpperCase(),
      expiry: row?.option_details?.expiry ?? null,
      strike: row?.option_details?.strike ?? null,
      optionType: row?.option_details?.option_type ?? null,
      isActive: row?.is_active ?? true,
    })),
  }
}

export async function fetchDeriveTickers({ currency, expiryDate } = {}) {
  const name = String(currency || '').trim().toUpperCase()
  const ymd = String(expiryDate ?? '').replace(/-/g, '')
  if (!name) throw new Error('currency is required')
  if (!/^\d{8}$/.test(ymd)) throw new Error('expiryDate must be YYYYMMDD')
  const result = await rpc('public/get_tickers', {
    instrument_type: 'option',
    currency: name,
    expiry_date: ymd,
  })
  const raw = result?.tickers
  const rows = []
  if (Array.isArray(raw)) {
    for (const row of raw) rows.push(mapDeriveTicker(row?.instrument_name, row))
  } else if (raw && typeof raw === 'object') {
    for (const [instrument, row] of Object.entries(raw)) rows.push(mapDeriveTicker(instrument, row))
  }
  rows.sort((a, b) => Number(a.strike) - Number(b.strike) || a.instrumentName.localeCompare(b.instrumentName))
  return { currency: name, expiryDate: ymd, tickers: rows.filter((row) => row.instrumentName) }
}
