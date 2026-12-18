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
    description: 'Refresh the Hyperliquid counterparty book for the highest day-volume wallets. topWalletsToCheck defaults to 50. The wide stop is the trade desk invalidationOffsetPct when invalidationOffsetMode is atr. At 5 percent of one ATR or less, or when the desk stop is not ATR, the tool does not refresh and posts that note to the preferred KeyGen and to Telegram. Otherwise it stores that percent on the book. The tool reads each master and its sub-accounts. Take-profit orders are read for accounts that hold a perp. When more than 100 of those accounts hold a perp, it reads the 100 with the largest position notional and still writes the book. Omit sinceLastCandle and there is no time limit. Set sinceLastCandle and only take-profits placed since the last 30-minute candle closed are kept. Omit recentOrderFactor and there is no distance limit. Set it and a target must be within that many times the trade desk ATR stop of the last closed candle. No qualifying take-profit is still a success. Fewer than 50 answers, or fewer than the wallets requested when that number is under 50, does not replace the previous book. Does not sign.',
    parameters: {
      invalidationOffsetMode: { type: 'string', description: 'Trade desk universal.invalidationOffsetMode. Pass price or atr from trade-desk.yaml. Do not invent it.' },
      invalidationOffsetPct: { type: 'number', description: 'Trade desk universal.invalidationOffsetPct. Pass the number from trade-desk.yaml. Do not invent it. ATR mode above 5 refreshes the book. 5 or less does not.' },
      topWalletsToCheck: { type: 'number', description: 'top-wallets-to-check. Optional. How many of the highest day-volume wallets to read. Omit it and the tool checks 50. Do not invent another number.' },
      sinceLastCandle: { type: 'boolean', description: 'since-last-candle. Optional. Omit it and orders of any age are kept. Pass true, on, or since-last-candle to keep only take-profits placed since the last closed candle.' },
      recentOrderFactor: { type: 'number', description: 'recent-order-factor. Optional. Omit it and there is no distance limit. When set, a take-profit is kept only when its distance from the last closed candle is at most this many times the trade desk ATR stop. Do not invent it.' },
      interval: { type: 'string', description: 'Optional candle interval. Defaults to 30m, the chart the pattern cron uses. Pass it only when that chart uses another interval.' },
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
        topWalletsToCheck: args.topWalletsToCheck != null ? args.topWalletsToCheck : args['top-wallets-to-check'],
        sinceLastCandle: args.sinceLastCandle != null ? args.sinceLastCandle : args['since-last-candle'],
        recentOrderFactor: args.recentOrderFactor != null ? args.recentOrderFactor : args['recent-order-factor'],
        interval: args.interval,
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
