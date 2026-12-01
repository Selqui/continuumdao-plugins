import { openOptionsDatabase } from '@continuumdao/quantlib'
import { fetchDeriveExpiries, fetchDeriveTickers } from './derivePublic.js'

const DAY = 24 * 60 * 60

function ymd(expiry) {
  const date = new Date(Number(expiry) * 1000)
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${year}${month}${day}`
}

/** Public tickers inside the expiry window. */
export async function fetchChain(currency, now, window = {}) {
  const start = (window.expiryStartDays ?? 1) * DAY
  const end = start + (window.expiryDurationDays ?? 179) * DAY
  const book = await fetchDeriveExpiries({ currency })
  const dates = new Set()
  for (const row of book.instruments) {
    const expiry = Number(row.expiry)
    if (!Number.isFinite(expiry)) continue
    const life = expiry - now
    if (life < start || life > end) continue
    dates.add(ymd(expiry))
  }
  const tickers = []
  for (const expiryDate of dates) {
    const page = await fetchDeriveTickers({ currency, expiryDate })
    tickers.push(...page.tickers)
  }
  return tickers
}

export function storedChain(userFolder, currency, mode) {
  const db = openOptionsDatabase(userFolder)
  try {
    if (mode === 'backtest') return { documents: db.history('derive', currency) }
    const document = db.latest('derive', currency)
    return { document }
  } finally {
    db.close()
  }
}
