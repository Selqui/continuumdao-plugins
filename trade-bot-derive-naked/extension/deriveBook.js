/*
 * Public Derive option book for a dry-run or a live pass.
 * The Derive library imports viem/accounts, and the plugin host rejects that
 * import before a tool can be registered. These calls do not sign.
 * Backtest keeps the stored snapshots.
 */

import { readDeriveTicker } from '@continuumdao/quantlib'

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

function statsOf(row) {
  return row?.stats && typeof row.stats === 'object' ? row.stats : {}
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
    optionType: optionTypeRaw === 'C' || optionTypeRaw === 'P' ? optionTypeRaw : null,
    greeks,
    forward: scalar(row, ['f', 'forward']) ?? scalar(greeks, ['f', 'forward']),
  }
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

function ymdOf(instrument) {
  const name = String(instrument?.instrument_name || instrument?.instrumentName || '')
  const parsed = name.match(NAME_RE)
  if (parsed) return parsed[2]
  const expiry = Number(instrument?.option_details?.expiry ?? instrument?.expiry)
  if (Number.isFinite(expiry) && expiry > 1e8) return new Date(expiry * 1000).toISOString().slice(0, 10).replace(/-/g, '')
  return null
}

function feeFields(row) {
  const rate = num(row?.taker_fee_rate ?? row?.takerFeeRate)
  if (rate == null || rate < 0) return {}
  const base = num(row?.base_fee ?? row?.baseFee)
  const cap = num(row?.mark_price_fee_rate_cap ?? row?.markPriceFeeRateCap)
  return {
    takerFeeRate: rate,
    baseFee: base > 0 ? base : 0,
    markPriceFeeRateCap: cap > 0 ? cap : 0,
  }
}

/** amount_step and minimum_amount from public/get_all_instruments, keyed by instrument name. */
export function instrumentAmounts(rows) {
  const amounts = new Map()
  for (const row of rows || []) {
    if (row?.is_active === false) continue
    const name = String(row?.instrument_name || row?.instrumentName || '').trim().toUpperCase()
    const step = num(row?.amount_step ?? row?.amountStep)
    const min = num(row?.minimum_amount ?? row?.minimumAmount)
    if (!name || !(step > 0) || !(min > 0)) continue
    amounts.set(name, { amountStep: step, minimumAmount: min, ...feeFields(row) })
  }
  return amounts
}

async function fetchListed(currency) {
  const ymds = new Set()
  const amounts = new Map()
  for (let page = 1; page <= 40; page += 1) {
    const result = await rpc('public/get_all_instruments', {
      instrument_type: 'option',
      currency,
      expired: false,
      page,
      page_size: PAGE_SIZE,
    })
    const pageRows = Array.isArray(result?.instruments) ? result.instruments : []
    for (const row of pageRows) {
      if (row?.is_active === false) continue
      const ymd = ymdOf(row)
      if (ymd) ymds.add(ymd)
    }
    for (const [name, amount] of instrumentAmounts(pageRows)) amounts.set(name, amount)
    const pages = Number(result?.pagination?.num_pages)
    if (pageRows.length < PAGE_SIZE || (Number.isFinite(pages) && page >= pages)) break
  }
  return { ymds: [...ymds].sort(), amounts }
}

async function fetchExpiryTickers(currency, ymd) {
  const result = await rpc('public/get_tickers', {
    instrument_type: 'option',
    currency,
    expiry_date: ymd,
  })
  const raw = result?.tickers
  const rows = []
  if (Array.isArray(raw)) {
    for (const row of raw) rows.push(mapDeriveTicker(row?.instrument_name, row))
  } else if (raw && typeof raw === 'object') {
    for (const [instrument, row] of Object.entries(raw)) rows.push(mapDeriveTicker(instrument, row))
  }
  return rows.filter((row) => row.instrumentName)
}

/** The published settlement index for one expiry. Null until Derive prints it. */
export function settlementPriceFrom(result, expirySec) {
  const rows = Array.isArray(result && result.expiries) ? result.expiries : []
  const target = Number(expirySec)
  const row = rows.find((item) => Number(item && item.utc_expiry_sec) === target)
  const price = Number(row && row.price)
  return price > 0 ? price : null
}

/** Public settlement index for one currency and expiry. */
export async function fetchDeriveSettlementPrice(underlying, expirySec) {
  const currency = String(underlying || '').trim().toUpperCase()
  if (!currency) throw new Error('A Derive underlying is required.')
  const result = await rpc('public/get_option_settlement_prices', { currency })
  return settlementPriceFrom(result, expirySec)
}

/** Public perpetual bid and ask. A sell hedges at the bid. A buy hedges at the ask. */
export async function fetchDerivePerp(underlying) {
  const currency = String(underlying || '').trim().toUpperCase()
  if (!currency) throw new Error('A Derive underlying is required.')
  const instrumentName = `${currency}-PERP`
  const [result, instrument] = await Promise.all([
    rpc('public/get_ticker', { instrument_name: instrumentName }),
    rpc('public/get_instrument', { instrument_name: instrumentName }).catch(() => null),
  ])
  const row = mapDeriveTicker(instrumentName, result)
  const read = readDeriveTicker(row, Date.now() / 1000)
  const bid = num(read.bid)
  const ask = num(read.ask)
  if (!(bid > 0) || !(ask > 0)) throw new Error(`Derive returned no ${instrumentName} quote.`)
  return { instrumentName, bid, ask, mark: num(read.mark), index: num(read.index), ...feeFields(instrument) }
}

function num(value) {
  const n = typeof value === 'string' ? Number.parseFloat(value) : Number(value)
  return Number.isFinite(n) ? n : null
}

/** One snapshot of every listed expiry. The caller prices it with the selected model. */
export async function fetchDeriveOptionBook(underlying) {
  const currency = String(underlying || '').trim().toUpperCase()
  if (!currency) throw new Error('A Derive underlying is required.')
  const listed = await fetchListed(currency)
  if (!listed.ymds.length) throw new Error(`Derive listed no ${currency} option expiries.`)
  const now = Date.now() / 1000
  const pages = await Promise.all(listed.ymds.map((ymd) => fetchExpiryTickers(currency, ymd)))
  const tickers = pages.flat()
    .map((row) => {
      const read = readDeriveTicker(row, now)
      const amount = listed.amounts.get(String(read.instrumentName || '').trim().toUpperCase())
      return amount ? { ...read, ...amount } : read
    })
    .filter((row) => row.instrumentName && row.strike != null && row.type)
  if (!tickers.length) throw new Error(`Derive returned no ${currency} option quotes.`)
  return {
    ts: now,
    venue: 'derive',
    underlying: currency,
    source: 'live',
    tickers,
  }
}
