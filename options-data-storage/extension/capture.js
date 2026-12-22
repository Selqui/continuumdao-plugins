const INSTRUMENT_NAME_RE = /^([A-Z0-9]+)-(\d{8})-(\d+(?:\.\d+)?)-([CP])$/
const PARADEX_NAME_RE = /^([A-Z0-9]+)-USD-(\d{1,2}[A-Z]{3}\d{2})-(\d+(?:\.\d+)?)-([CP])$/
const CURRENCY_RE = /^[A-Z0-9]{2,12}$/
const STRIKE_DECIMALS = 6
const DAY_SECONDS = 24 * 60 * 60

export const DEFAULT_MIN_DELTA = 0.05
export const DEFAULT_MAX_DELTA = 0.95
export const DEFAULT_MIN_DAYS = 1
export const DEFAULT_MAX_DAYS = 180

function asList(value) {
  if (value == null || value === '') return []
  if (Array.isArray(value)) return value
  return [value]
}

function splitTokens(value) {
  const out = []
  for (const item of asList(value)) {
    if (typeof item === 'string') {
      for (const part of item.split(/[\s,]+/)) {
        if (part.trim()) out.push(part.trim())
      }
    } else if (item != null) {
      out.push(item)
    }
  }
  return out
}

function selectedVenues(value) {
  if (value == null || value === '') return ['derive']
  const names = []
  for (const item of splitTokens(value)) {
    const name = String(item).trim().toLowerCase()
    if (name === 'derive' || name === 'rysk' || name === 'paradex') names.push(name)
    else throw new Error(`unknown venue ${name}`)
  }
  if (!names.length) return ['derive']
  return [...new Set(names)]
}

function numberArg(value, fallback, name) {
  if (value == null || value === '') return fallback
  const n = Number(value)
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number`)
  return n
}

/** Unix seconds. A YYYY-MM-DD date is UTC midnight at the start of that day. */
export function parsePruneBefore(value) {
  if (typeof value === 'number' || (typeof value === 'string' && /^-?\d+$/.test(value.trim()))) {
    const n = Number(typeof value === 'string' ? value.trim() : value)
    if (!Number.isInteger(n) || n < 0) {
      throw new Error('pruneBefore must be a unix time in seconds or a YYYY-MM-DD date')
    }
    return n
  }
  const text = String(value ?? '').trim()
  const date = text.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (date) {
    const year = Number(date[1])
    const month = Number(date[2])
    const day = Number(date[3])
    const sec = Date.UTC(year, month - 1, day) / 1000
    const check = new Date(sec * 1000)
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
      throw new Error('pruneBefore must be a unix time in seconds or a YYYY-MM-DD date')
    }
    return sec
  }
  const instant = text.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?Z$/)
  if (instant) {
    const ms = Date.parse(text)
    if (Number.isFinite(ms) && ms >= 0) return Math.floor(ms / 1000)
  }
  throw new Error('pruneBefore must be a unix time in seconds or a YYYY-MM-DD date')
}

function given(value) {
  return value != null && value !== ''
}

/** Delta band and expiry window. Omitted arguments use the defaults. */
export function captureLimits(args = {}, now) {
  const minDelta = numberArg(args.minDelta, DEFAULT_MIN_DELTA, 'minDelta')
  const maxDelta = numberArg(args.maxDelta, DEFAULT_MAX_DELTA, 'maxDelta')
  const minDays = numberArg(
    given(args.expiryStartDays) ? args.expiryStartDays : args.minDays,
    DEFAULT_MIN_DAYS,
    'expiryStartDays',
  )
  const durationGiven = given(args.expiryDurationDays)
  const durationDays = durationGiven
    ? numberArg(args.expiryDurationDays, DEFAULT_MAX_DAYS - DEFAULT_MIN_DAYS, 'expiryDurationDays')
    : null
  const maxDays = durationGiven
    ? minDays + durationDays
    : numberArg(args.maxDays, DEFAULT_MAX_DAYS, 'maxDays')
  if (minDelta < 0 || maxDelta > 1 || minDelta > maxDelta) {
    throw new Error('minDelta and maxDelta must satisfy 0 <= minDelta <= maxDelta <= 1')
  }
  if (minDays < 0 || (durationGiven && durationDays < 0) || maxDays < minDays) {
    throw new Error('expiryStartDays and expiryDurationDays must be >= 0')
  }
  return {
    minDelta,
    maxDelta,
    minDays,
    durationDays: maxDays - minDays,
    maxDays,
    fromSec: now + minDays * DAY_SECONDS,
    toSec: now + maxDays * DAY_SECONDS,
  }
}

function inWindow(expirySec, limits) {
  return Number.isFinite(expirySec) && expirySec >= limits.fromSec && expirySec <= limits.toSec
}

function ymdToUnix(ymd) {
  const year = Number(ymd.slice(0, 4))
  const month = Number(ymd.slice(4, 6))
  const day = Number(ymd.slice(6, 8))
  return Date.UTC(year, month - 1, day, 8, 0, 0) / 1000
}

export function parseDeriveName(value) {
  const name = String(value ?? '').trim().toUpperCase()
  const match = name.match(INSTRUMENT_NAME_RE)
  if (!match) return null
  return {
    instrumentName: name,
    currency: match[1],
    expiryYmd: match[2],
    strike: match[3],
    optionType: match[4],
  }
}

export function parseParadexName(value) {
  const name = String(value ?? '').trim().toUpperCase()
  const match = name.match(PARADEX_NAME_RE)
  if (!match) return null
  return {
    instrumentName: name,
    currency: match[1],
    expiryToken: match[2],
    strike: match[3],
    optionType: match[4],
  }
}

function humanAmount(value, decimals) {
  if (typeof value === 'bigint') return Number(value) / 10 ** decimals
  if (value == null || value === '') return null
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    if (!Number.isInteger(value)) return value
    return value / 10 ** decimals
  }
  const text = String(value).trim()
  if (!text) return null
  if (text.includes('.') || text.includes('e') || text.includes('E')) {
    const n = Number(text)
    return Number.isFinite(n) ? n : null
  }
  if (!/^\d+$/.test(text)) {
    const n = Number(text)
    return Number.isFinite(n) ? n : null
  }
  const n = Number(text)
  if (!Number.isFinite(n)) return null
  return n / 10 ** decimals
}

/** Highest maker premium in a Rysk RFQ result. Integer prices are strike-asset units. */
export function ryskPremium(result, decimals = STRIKE_DECIMALS) {
  const rows = []
  const seen = new Set()
  const visit = (value) => {
    if (!value || typeof value !== 'object' || seen.has(value)) return
    seen.add(value)
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    if (value.price != null) rows.push(value)
    if (value.quote) visit(value.quote)
    if (value.quotes) visit(value.quotes)
  }
  visit(result)
  let best = null
  for (const row of rows) {
    const price = humanAmount(row.price, decimals)
    if (price == null) continue
    if (!best || price > best.price) {
      best = {
        price,
        validUntil: row.validUntil ?? null,
        collateral: row.collateralAsset ?? row.collateral ?? null,
      }
    }
  }
  return best
}

function spreadsFor(definitions, venue, underlying) {
  return asList(definitions).filter((definition) => {
    if (!definition || typeof definition !== 'object') return false
    if (definition.venue && String(definition.venue).trim().toLowerCase() !== venue) return false
    if (definition.underlying && String(definition.underlying).trim().toUpperCase() !== underlying) return false
    return true
  })
}

function unwrapInventory(summary) {
  if (summary && typeof summary === 'object' && summary.inventory && typeof summary.inventory === 'object') {
    return summary.inventory
  }
  return summary ?? null
}

function inventoryFor(inventory, underlying) {
  if (!inventory || typeof inventory !== 'object' || Array.isArray(inventory)) return inventory ?? null
  const key = Object.keys(inventory).find((name) => name.toLowerCase() === underlying.toLowerCase())
  if (!key) return {}
  return { [key]: inventory[key] }
}

function unwrapAssets(summary) {
  if (Array.isArray(summary)) return summary
  if (summary && Array.isArray(summary.assets)) return summary.assets
  return []
}

function findAsset(assets, underlying, chainId) {
  const matches = assets.filter((row) => {
    const name = String(row?.underlying || row?.symbol || '').trim().toUpperCase()
    return name === underlying && Number(row?.chainId) === Number(chainId)
  })
  return matches.find((row) => row.active !== false) ?? matches[0] ?? null
}

function spotOf(asset) {
  const n = Number(asset?.price)
  return Number.isFinite(n) && n > 0 ? n : null
}

function ryskUnderlying(raw) {
  if (typeof raw === 'string') return raw.trim().toUpperCase()
  return String(raw?.underlying ?? raw?.currency ?? '').trim().toUpperCase()
}

/** A string or an object with only an underlying stores the book. A strike or expiry asks for a quote. */
export function ryskQuoteRequested(value) {
  return asList(value).some((item) => {
    if (item == null || typeof item === 'string' || typeof item !== 'object') return false
    return item.strike != null || item.strikeUsd != null || item.expiry != null || item.isPut != null || item.type != null
  })
}

function normalizeRysk(raw) {
  const quote = ryskQuoteRequested([raw])
  const underlying = ryskUnderlying(raw)
  const chainId = raw == null || typeof raw === 'string' || raw.chainId == null ? 1 : Number(raw.chainId)
  if (!CURRENCY_RE.test(underlying) || !Number.isFinite(chainId)) {
    return { error: `unrecognized Rysk underlying ${JSON.stringify(raw)}` }
  }
  if (!quote) return { book: true, underlying, chainId }
  const strike = raw?.strike ?? raw?.strikeUsd
  const expiry = Number(raw?.expiry)
  const quantity = String(raw?.quantity ?? raw?.quantityHuman ?? '1').trim()
  const type = String(raw?.type ?? '').trim().toLowerCase()
  const isPut = raw?.isPut === true || type === 'put' || type === 'p'
  if (strike == null || strike === '' || !Number.isFinite(expiry)) {
    return { error: 'a Rysk quote needs underlying, strike, expiry, and isPut' }
  }
  if (!quantity || Number(quantity) <= 0) return { error: `Rysk size for ${underlying} must be greater than zero` }
  return {
    book: false,
    underlying,
    strike: String(strike),
    expiry,
    isPut,
    quantity,
    chainId,
  }
}

function parseDeriveInput(item) {
  const raw = typeof item === 'string' ? item : item?.instrumentName ?? item?.currency ?? item?.underlying
  const text = String(raw ?? '').trim().toUpperCase()
  const named = parseDeriveName(text)
  if (named) return { kind: 'name', ...named }
  if (CURRENCY_RE.test(text)) return { kind: 'currency', currency: text }
  return null
}

function parseParadexInput(item) {
  const raw = typeof item === 'string' ? item : item?.instrumentName ?? item?.currency ?? item?.underlying
  const text = String(raw ?? '').trim().toUpperCase()
  const named = parseParadexName(text)
  if (named) return { kind: 'name', ...named }
  if (CURRENCY_RE.test(text)) return { kind: 'currency', currency: text }
  return null
}

function expiryRecords(summary) {
  const instruments = summary?.instruments ?? (Array.isArray(summary) ? summary : [])
  const byYmd = new Map()
  for (const instrument of instruments) {
    const name = String(instrument?.instrumentName ?? instrument?.instrument_name ?? '')
    const parsed = parseDeriveName(name)
    const ymd = parsed?.expiryYmd ?? String(instrument?.expiryYmd ?? '')
    if (!/^\d{8}$/.test(ymd)) continue
    const rawSec = Number(instrument?.expiry ?? instrument?.option_details?.expiry)
    const expirySec = Number.isFinite(rawSec) && rawSec > 1e8 ? rawSec : ymdToUnix(ymd)
    const prev = byYmd.get(ymd)
    if (!prev || expirySec < prev.expirySec) byYmd.set(ymd, { expiryYmd: ymd, expirySec })
  }
  return [...byYmd.values()]
}

function rowAbsDelta(row) {
  const greeks = row?.greeks
  if (!greeks || typeof greeks !== 'object') return null
  for (const key of ['delta', 'd', 'option_delta']) {
    const n = Number(greeks[key])
    if (Number.isFinite(n)) return Math.abs(n)
  }
  return null
}

function rowExpirySec(row) {
  const n = Number(row?.expiry)
  return Number.isFinite(n) && n > 1e8 ? n : null
}

function keepDeriveRow(row, limits, named) {
  const name = String(row?.instrumentName ?? '').toUpperCase()
  if (named.has(name)) return true
  const expiry = rowExpirySec(row)
  if (expiry != null && !inWindow(expiry, limits)) return false
  const delta = rowAbsDelta(row)
  if (delta == null) return true
  return delta >= limits.minDelta && delta <= limits.maxDelta
}

function strikeExpiryMap(strikes) {
  const entries = Object.entries(strikes ?? {})
  if (!entries.length) return {}
  const keyedByExpiry = entries.every(([key, levels]) => {
    const keyNum = Number(key)
    if (!Number.isFinite(keyNum) || keyNum < 1e8) return false
    return (Array.isArray(levels) ? levels : []).every((item) => {
      const n = Number(item)
      return Number.isFinite(n) && n < 1e8
    })
  })
  if (!keyedByExpiry) return strikes
  const out = {}
  for (const [expiry, levels] of entries) {
    for (const strike of levels) {
      const name = String(strike)
      if (!out[name]) out[name] = []
      out[name].push(Number(expiry))
    }
  }
  return out
}

function filterInventory(inventory, underlying, limits, forced) {
  const book = inventoryFor(inventory, underlying)
  const key = Object.keys(book)[0]
  if (!key) return book
  const entry = book[key] ?? {}
  const expiries = (entry.expiries ?? []).map(Number).filter((expiry) => forced.has(expiry) || inWindow(expiry, limits))
  for (const expiry of forced) {
    if (!expiries.includes(expiry)) expiries.push(expiry)
  }
  expiries.sort((a, b) => a - b)
  const strikes = {}
  for (const [strike, dates] of Object.entries(strikeExpiryMap(entry.strikes))) {
    const kept = (Array.isArray(dates) ? dates : []).map(Number).filter((expiry) => forced.has(expiry) || inWindow(expiry, limits))
    if (kept.length) strikes[strike] = kept
  }
  return { [key]: { strikes, expiries } }
}

function finiteNumber(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function comboRows(entry) {
  const combinations = entry?.combinations
  if (!combinations || typeof combinations !== 'object') return []
  return Object.values(combinations).filter((row) => row && typeof row === 'object')
}

function quoteContract(underlying, chainId, strike, expiry, isPut, delta) {
  return {
    underlying,
    chainId,
    strike: String(strike),
    expiry: Number(expiry),
    isPut,
    quantity: '1',
    delta: delta == null ? null : delta,
  }
}

/**
 * Two puts on the strikes just below the at-the-money price, and two calls on
 * the strikes just above it. The book delta is kept with the quote.
 */
function adjacentBookQuotes(entry, filtered, spot, underlying, chainId) {
  const key = Object.keys(filtered ?? {})[0]
  const kept = key ? filtered[key] : null
  const expiries = (kept?.expiries ?? []).map(Number).filter((expiry) => Number.isFinite(expiry))
  const combos = comboRows(entry)
  const out = []
  for (const expiry of expiries) {
    const rows = combos.filter((row) => finiteNumber(row.expiration_timestamp ?? row.expiry) === expiry)
    const index = rows.map((row) => finiteNumber(row.index)).find((n) => n != null && n > 0) ?? spot
    if (index == null) continue
    if (rows.length) {
      const puts = rows
        .filter((row) => row.isPut === true && finiteNumber(row.strike) != null && finiteNumber(row.strike) < index)
        .sort((a, b) => finiteNumber(b.strike) - finiteNumber(a.strike))
        .slice(0, 2)
      const calls = rows
        .filter((row) => row.isPut !== true && finiteNumber(row.strike) != null && finiteNumber(row.strike) > index)
        .sort((a, b) => finiteNumber(a.strike) - finiteNumber(b.strike))
        .slice(0, 2)
      for (const row of puts) out.push(quoteContract(underlying, chainId, row.strike, expiry, true, finiteNumber(row.delta)))
      for (const row of calls) out.push(quoteContract(underlying, chainId, row.strike, expiry, false, finiteNumber(row.delta)))
      continue
    }
    const strikes = Object.entries(kept?.strikes ?? {})
      .filter(([, dates]) => (Array.isArray(dates) ? dates : []).map(Number).includes(expiry))
      .map(([strike]) => finiteNumber(strike))
      .filter((strike) => strike != null)
    const puts = strikes.filter((strike) => strike < index).sort((a, b) => b - a).slice(0, 2)
    const calls = strikes.filter((strike) => strike > index).sort((a, b) => a - b).slice(0, 2)
    for (const strike of puts) out.push(quoteContract(underlying, chainId, strike, expiry, true, null))
    for (const strike of calls) out.push(quoteContract(underlying, chainId, strike, expiry, false, null))
  }
  return out
}

function summaryOf(document) {
  return {
    venue: document.venue,
    underlying: document.underlying,
    ts: document.ts,
    tickerCount: document.tickers.length,
    spreadCount: document.spreads.length,
    requested: document.requested ?? null,
  }
}

/**
 * Fetch Derive ladders, Paradex books, and Rysk inventory plus quotes, then
 * append one document per venue and underlying. Callers inject the venue
 * functions and the store.
 */
export async function storeOptionsData(input) {
  const args = input.args ?? {}
  const now = input.now ?? Math.floor(Date.now() / 1000)
  const ts = args.ts == null ? now : Number(args.ts)
  const errors = []
  const documents = []
  const limits = captureLimits(args, now)
  let pruneBefore = null
  let pruned = 0
  if (args.pruneBefore != null && args.pruneBefore !== '') {
    pruneBefore = parsePruneBefore(args.pruneBefore)
    if (typeof input.store.prune !== 'function') throw new Error('store cannot prune')
    pruned = await input.store.prune(pruneBefore)
  }
  const limitFields = {
    minDelta: limits.minDelta,
    maxDelta: limits.maxDelta,
    minDays: limits.minDays,
    durationDays: limits.durationDays,
    maxDays: limits.maxDays,
  }

  const venues = selectedVenues(args.venues)
  const shared = []
  for (const token of splitTokens(args.underlyings ?? args.underlying)) {
    const currency = String(token).trim().toUpperCase()
    if (!CURRENCY_RE.test(currency)) {
      errors.push(`unrecognized underlying ${JSON.stringify(token)}`)
      continue
    }
    if (!shared.includes(currency)) shared.push(currency)
  }
  const deriveInput = [
    ...(venues.includes('derive') ? shared : []),
    ...splitTokens(args.derive),
  ]
  const ryskInput = [
    ...(venues.includes('rysk') ? shared : []),
    ...splitTokens(args.rysk),
  ]
  const paradexInput = [
    ...(venues.includes('paradex') ? shared : []),
    ...splitTokens(args.paradex),
  ]

  const groups = new Map()
  const named = []
  const currencies = new Set()
  const addGroup = (currency, expiryYmd, instrumentName) => {
    const key = `${currency}:${expiryYmd}`
    if (!groups.has(key)) groups.set(key, { currency, expiryYmd, requested: [] })
    const group = groups.get(key)
    if (instrumentName && !group.requested.includes(instrumentName)) group.requested.push(instrumentName)
    return group
  }
  for (const item of deriveInput) {
    const parsed = parseDeriveInput(item)
    if (!parsed) {
      errors.push(`unrecognized Derive instrument ${JSON.stringify(item)}`)
      continue
    }
    if (parsed.kind === 'currency') currencies.add(parsed.currency)
    else {
      named.push(parsed)
      addGroup(parsed.currency, parsed.expiryYmd, parsed.instrumentName)
    }
  }
  for (const currency of currencies) {
    let listed
    try {
      listed = expiryRecords(await input.fetchDeriveExpiries({ currency, expired: false }))
    } catch (err) {
      errors.push(`Derive ${currency}: ${err instanceof Error ? err.message : String(err)}`)
      continue
    }
    const open = listed.filter((row) => inWindow(row.expirySec, limits))
    if (!open.length && !named.some((item) => item.currency === currency)) {
      errors.push(`Derive ${currency}: no open expiries inside ${limits.minDays}-${limits.maxDays} days`)
    }
    for (const row of open) addGroup(currency, row.expiryYmd, null)
  }

  for (const group of groups.values()) {
    let summary
    try {
      summary = await input.fetchDeriveTickers({
        currency: group.currency,
        expiryDate: group.expiryYmd,
        ladder: 'all',
      })
    } catch (err) {
      errors.push(`Derive ${group.currency} ${group.expiryYmd}: ${err instanceof Error ? err.message : String(err)}`)
      continue
    }
    const rows = summary?.tickers ?? []
    const found = new Set(rows.map((row) => String(row.instrumentName ?? '').toUpperCase()))
    for (const name of group.requested) {
      if (!found.has(name)) errors.push(`Derive ladder did not include ${name}`)
    }
    const namedRows = new Set(group.requested)
    const kept = rows.filter((row) => keepDeriveRow(row, limits, namedRows))
    if (!kept.length) continue
    const snapshot = input.buildSnapshot({
      ts,
      now,
      venue: 'derive',
      underlying: group.currency,
      rows: kept,
    })
    snapshot.requested = group.requested.length ? group.requested : [group.currency]
    snapshot.limits = limitFields
    snapshot.spreads = input.buildSpreads(snapshot, spreadsFor(args.spreads, 'derive', group.currency))
    await input.store.append(snapshot)
    documents.push(snapshot)
  }

  const contracts = []
  for (const item of ryskInput) {
    const contract = normalizeRysk(item)
    if (contract.error) errors.push(contract.error)
    else contracts.push(contract)
  }
  const ryskGroups = new Map()
  for (const contract of contracts) {
    const key = `${contract.underlying}:${contract.chainId}`
    if (!ryskGroups.has(key)) {
      ryskGroups.set(key, { underlying: contract.underlying, chainId: contract.chainId, book: false, contracts: [] })
    }
    const group = ryskGroups.get(key)
    if (contract.book) group.book = true
    else group.contracts.push(contract)
  }

  for (const group of ryskGroups.values()) {
    let inventory
    let assets
    try {
      inventory = unwrapInventory(await input.fetchRyskInventory(group.underlying))
      assets = unwrapAssets(await input.fetchRyskAssets(group.chainId))
    } catch (err) {
      errors.push(`Rysk ${group.underlying}: ${err instanceof Error ? err.message : String(err)}`)
      continue
    }
    const asset = findAsset(assets, group.underlying, group.chainId)
    const quotes = []
    const forced = new Set(group.contracts.map((contract) => contract.expiry))
    const filtered = filterInventory(inventory, group.underlying, limits, forced)
    const rawKey = Object.keys(inventoryFor(inventory, group.underlying))[0]
    const rawEntry = rawKey ? inventoryFor(inventory, group.underlying)[rawKey] : null
    const wanted = []
    const seen = new Set()
    const addQuote = (contract) => {
      const key = `${contract.strike}|${contract.expiry}|${contract.isPut === true}`
      if (seen.has(key)) return
      seen.add(key)
      wanted.push(contract)
    }
    for (const contract of group.contracts) addQuote(contract)
    if (group.book) {
      for (const contract of adjacentBookQuotes(rawEntry, filtered, spotOf(asset), group.underlying, group.chainId)) {
        addQuote(contract)
      }
    }
    if (group.book && !wanted.length) {
      const listed = (Object.values(filtered)[0]?.expiries ?? []).length > 0
      const priced = spotOf(asset) != null || comboRows(rawEntry).some((row) => finiteNumber(row.index) > 0)
      const why = !listed
        ? `no listed strikes inside ${limits.minDays}-${limits.maxDays} days`
        : !priced
          ? 'no at-the-money price, inventory stored without quotes'
          : `no strikes adjacent to the at-the-money price inside ${limits.minDays}-${limits.maxDays} days`
      errors.push(`Rysk ${group.underlying}: ${why}`)
    } else if (!wanted.length) {
      // Inventory only. A named contract is what fills wanted when the book was not asked for.
    } else if (!input.taker) {
      const why = input.takerError ? `: ${input.takerError}` : ''
      errors.push(`Rysk ${group.underlying}: no taker address, inventory stored without quotes${why}`)
    } else if (!asset?.address) {
      errors.push(`Rysk ${group.underlying}: no listed asset on chain ${group.chainId}, inventory stored without quotes`)
    } else {
      for (const contract of wanted) {
        try {
          const result = await input.requestRyskQuote({
            chainId: contract.chainId,
            taker: input.taker,
            asset: asset.address,
            isPut: contract.isPut,
            expiry: contract.expiry,
            strikeUsd: contract.strike,
            quantityHuman: contract.quantity,
          })
          const premium = ryskPremium(result)
          const side = contract.isPut ? 'put' : 'call'
          if (!premium) {
            errors.push(`Rysk ${group.underlying} ${contract.strike} ${side}: quote had no price`)
            continue
          }
          quotes.push({
            strike: Number(contract.strike),
            expiry: contract.expiry,
            isPut: contract.isPut,
            price: premium.price,
            delta: contract.delta ?? null,
            size: contract.quantity,
            validUntil: premium.validUntil,
            collateral: premium.collateral,
          })
        } catch (err) {
          const side = contract.isPut ? 'put' : 'call'
          errors.push(`Rysk ${group.underlying} ${contract.strike} ${side}: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
    }
    const snapshot = input.buildSnapshot({
      ts,
      venue: 'rysk',
      underlying: group.underlying,
      spot: spotOf(asset),
      inventory: filtered,
      quotes,
    })
    snapshot.limits = limitFields
    snapshot.requested = [
      ...(group.book ? [group.underlying] : []),
      ...group.contracts.map((contract) => ({
        strike: contract.strike,
        expiry: contract.expiry,
        isPut: contract.isPut,
        quantity: contract.quantity,
      })),
    ]
    snapshot.spreads = input.buildSpreads(snapshot, spreadsFor(args.spreads, 'rysk', group.underlying))
    await input.store.append(snapshot)
    documents.push(snapshot)
  }

  const paradexNamed = new Map()
  const paradexCurrencies = new Set()
  const paradexBooks = new Set()
  for (const item of paradexInput) {
    const parsed = parseParadexInput(item)
    if (!parsed) {
      errors.push(`unrecognized Paradex instrument ${JSON.stringify(item)}`)
      continue
    }
    paradexCurrencies.add(parsed.currency)
    if (parsed.kind === 'currency') paradexBooks.add(parsed.currency)
    else {
      if (!paradexNamed.has(parsed.currency)) paradexNamed.set(parsed.currency, [])
      const names = paradexNamed.get(parsed.currency)
      if (!names.includes(parsed.instrumentName)) names.push(parsed.instrumentName)
    }
  }
  for (const currency of paradexCurrencies) {
    if (typeof input.fetchParadexTickers !== 'function') {
      errors.push(`Paradex ${currency}: Paradex book reader is missing`)
      continue
    }
    let summary
    try {
      summary = await input.fetchParadexTickers({ currency })
    } catch (err) {
      errors.push(`Paradex ${currency}: ${err instanceof Error ? err.message : String(err)}`)
      continue
    }
    const rows = summary?.tickers ?? []
    const requested = paradexNamed.get(currency) ?? []
    const found = new Set(rows.map((row) => String(row.instrumentName ?? '').toUpperCase()))
    for (const name of requested) {
      if (!found.has(name)) errors.push(`Paradex book did not include ${name}`)
    }
    const namedRows = new Set(requested)
    const kept = rows.filter((row) => {
      if (!paradexBooks.has(currency)) {
        const expiry = rowExpirySec(row)
        const namedExpiry = requested.some((name) => {
          const match = rows.find((item) => String(item.instrumentName ?? '').toUpperCase() === name)
          return match && rowExpirySec(match) === expiry
        })
        if (!namedExpiry && !namedRows.has(String(row.instrumentName ?? '').toUpperCase())) return false
      }
      return keepDeriveRow(row, limits, namedRows)
    })
    if (!kept.length) {
      if (paradexBooks.has(currency) || requested.length) {
        errors.push(`Paradex ${currency}: no open expiries inside ${limits.minDays}-${limits.maxDays} days`)
      }
      continue
    }
    const snapshot = input.buildSnapshot({
      ts,
      now,
      venue: 'paradex',
      underlying: currency,
      rows: kept,
    })
    snapshot.requested = requested.length && !paradexBooks.has(currency) ? requested : [currency, ...requested]
    snapshot.limits = limitFields
    snapshot.spreads = input.buildSpreads(snapshot, spreadsFor(args.spreads, 'paradex', currency))
    await input.store.append(snapshot)
    documents.push(snapshot)
  }

  if (!documents.length && pruneBefore == null) {
    const detail = errors.length ? errors.join('; ') : 'pass at least one Derive instrument name, one Paradex name, or one Rysk contract'
    throw new Error(detail)
  }
  return {
    file: input.store.file ?? null,
    limits: limitFields,
    pruned,
    pruneBefore,
    documents: documents.map(summaryOf),
    errors,
  }
}
