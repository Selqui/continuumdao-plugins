import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  INFO_URL,
  LEADERBOARD_URL,
  createWeightPacer,
  deskWideStop,
  refreshOrderbook,
} from './book.js'

export function bookFilePath(entrypointUrl = import.meta.url) {
  return join(dirname(dirname(fileURLToPath(entrypointUrl))), '.counterparty-book.json')
}

async function postInfo(body) {
  const response = await fetch(INFO_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`Hyperliquid info ${response.status}`)
  return response.json()
}

async function getLeaderboard() {
  const response = await fetch(LEADERBOARD_URL)
  if (!response.ok) throw new Error(`Hyperliquid leaderboard ${response.status}`)
  return response.json()
}

const PLUGIN_NOTE = 'hyperliquid-orderbook'

function telegramUnconfigured(err) {
  const text = String(err && err.message ? err.message : err).toLowerCase()
  return (
    text.includes('not available') ||
    text.includes('hooks disabled') ||
    text.includes('environment variable') ||
    text.includes('environment store') ||
    text.includes('bot token') ||
    text.includes('chat id') ||
    (text.includes('webhook') && text.includes('not found'))
  )
}

export async function reportDeskIdle(pi, note) {
  const body = `${PLUGIN_NOTE}\n${note}`
  const out = {}
  if (pi && typeof pi.sendKeyGenMessage === 'function') {
    try {
      const posted = await pi.sendKeyGenMessage({ title: 'Hyperliquid order book', body })
      if (posted && posted.id) out.keyGenMessageId = posted.id
    } catch (err) {
      out.keyGenError = err instanceof Error ? err.message : String(err)
    }
  }
  if (pi && typeof pi.sendTelegram === 'function') {
    try {
      await pi.sendTelegram({ text: body })
      out.telegramSent = true
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err)
      if (!telegramUnconfigured(text)) out.telegramError = text
      else out.telegramSent = false
    }
  }
  return out
}

export default async function plugin(pi) {
  pi.registerTool({
    name: 'refresh_orderbook',
    description: 'Refresh the Hyperliquid counterparty book for the top 100 wallets by day volume. The wide stop is the trade desk invalidationOffsetPct when invalidationOffsetMode is atr. At 5 percent of one ATR or less, or when the desk stop is not ATR, the tool does not refresh and posts that note to the preferred KeyGen and to Telegram. Otherwise it stores that percent on the book. The tool reads each master and its sub-accounts. Take-profit orders are read for accounts that hold a perp. When more than 100 of those accounts hold a perp, it reads the 100 with the largest position notional and still writes the book. No take-profit orders is still a success. Fewer than 50 answers does not replace the previous book. Does not sign.',
    parameters: {
      invalidationOffsetMode: { type: 'string', description: 'Trade desk universal.invalidationOffsetMode. Pass price or atr from trade-desk.yaml. Do not invent it.' },
      invalidationOffsetPct: { type: 'number', description: 'Trade desk universal.invalidationOffsetPct. Pass the number from trade-desk.yaml. Do not invent it. ATR mode above 5 refreshes the book. 5 or less does not.' },
    },
    async execute(args) {
      const desk = deskWideStop(args || {})
      if (desk.skipped) {
        const reported = await reportDeskIdle(pi, desk.note)
        return { ok: true, wrote: false, skipped: true, note: desk.note, ...reported }
      }
      const now = Date.now()
      return refreshOrderbook({
        invalidationOffsetMode: 'atr',
        invalidationOffsetPct: desk.startAtrPct,
        bookFile: bookFilePath(),
        postInfo,
        getLeaderboard,
        takeWeight: createWeightPacer(),
        now: () => Date.now(),
        deadlineMs: now + 200_000,
      })
    },
  })
}
