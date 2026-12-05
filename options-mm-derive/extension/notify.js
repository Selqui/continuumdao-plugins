/*
 * One KeyGen note and the same Telegram text, only when message is set.
 * Backtest does not post. One thread per address, titled with the plugin name.
 */

import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PLUGIN_NAME = 'options-mm-derive'

const threadIds = new Map()

export function messageRequested(value) {
  if (value === true) return true
  if (typeof value !== 'string') return false
  const word = value.trim().toLowerCase()
  return word === 'true' || word === 'yes' || word === '1' || word === 'on' || word === 'message'
}

export function threadStatePath() {
  return join(dirname(dirname(fileURLToPath(import.meta.url))), '.position-state.json')
}

export function threadKey(address) {
  const key = String(address || '').trim().toLowerCase()
  return key || 'preferred'
}

function formatUsdc(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 'unavailable'
  return n.toFixed(2)
}

function amountText(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return ''
  return String(Math.round(n * 1e6) / 1e6)
}

function actionLine(action) {
  if (!action) return ''
  const name = action.instrumentName || ''
  const side = action.side || ''
  const amount = amountText(action.amount)
  const limit = amountText(action.limitPrice)
  if (action.kind === 'cancel') return `Cancel ${side} ${name}`.replace(/\s+/g, ' ').trim()
  if (action.kind === 'hedge') {
    const price = limit ? ` @ ${limit}` : ''
    return `Hedge ${side} ${amount} ${name}${price}`.replace(/\s+/g, ' ').trim()
  }
  const verb = action.kind === 'replace' ? `Replace ${side}` : side
  const price = limit ? ` @ ${limit}` : ''
  return `${verb} ${amount} ${name}${price}`.replace(/\s+/g, ' ').trim()
}

export function passNote(mode, collateral, results, subaccountId) {
  const lines = [PLUGIN_NAME, String(mode || 'dry-run'), `Collateral ${formatUsdc(collateral)} USDC`]
  if (subaccountId != null && Number(subaccountId) > 0) lines.push(`Subaccount ${subaccountId}`)
  for (const row of results || []) {
    const name = row && row.currency ? row.currency : 'market'
    const model = row && row.model ? ` ${row.model}` : ''
    lines.push(`${name}${model}`)
    const actions = Array.isArray(row && row.actions) ? row.actions : []
    const notes = Array.isArray(row && row.notes) ? row.notes.filter(Boolean) : []
    const quotes = actions.filter((action) => action && action.kind !== 'hedge')
    if (row && row.quoteSkipped) lines.push(row.quoteSkipped)
    else if (!quotes.length && !notes.length) lines.push('No new quotes.')
    for (const note of notes) lines.push(note)
    for (const action of actions) {
      const line = actionLine(action)
      if (!line) continue
      const score = action.tradeScore ? ` ${action.tradeScore}` : ''
      if ((action.kind === 'replace' || action.kind === 'cancel') && action.reason) lines.push(`${line}. ${action.reason}${score}`)
      else lines.push(score ? `${line}. ${action.tradeScore}` : line)
    }
    if (row && row.deferred > 0) lines.push(`Deferred ${row.deferred}.`)
    if (row && row.hedge && row.hedge.message) lines.push(row.hedge.message)
  }
  return lines.join('\n')
}

export function keyGenPostForThread(threadId, body, keyGenId) {
  const replyTo = String(threadId || '').trim()
  const id = String(keyGenId || '').trim()
  const selected = id ? { keyGenId: id } : {}
  if (replyTo) return { replyTo, body, ...selected }
  return { title: PLUGIN_NAME, body, ...selected }
}

export function replyTargetMissing(err) {
  const text = String(err && err.message ? err.message : err).toLowerCase()
  return text.includes('replyto') && text.includes('not found')
}

export function telegramIsUnconfigured(err) {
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

export async function readKeyGenThreadId(file, address) {
  const key = threadKey(address)
  if (threadIds.has(key)) return threadIds.get(key)
  let raw = ''
  try {
    raw = await readFile(file, 'utf8')
  } catch {
    return ''
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return ''
  }
  const threads = parsed && parsed.keyGenThreads
  const id = threads && typeof threads[key] === 'string' ? threads[key].trim() : ''
  if (id) threadIds.set(key, id)
  return id
}

export async function writeKeyGenThreadId(file, address, threadId) {
  const key = threadKey(address)
  const id = String(threadId || '').trim()
  if (!id) return { ok: false, error: 'A KeyGen thread id is missing.' }
  threadIds.set(key, id)
  let parsed = {}
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) parsed = {}
  } catch {
    parsed = {}
  }
  const threads = parsed.keyGenThreads && typeof parsed.keyGenThreads === 'object' ? parsed.keyGenThreads : {}
  threads[key] = id
  parsed.keyGenThreads = threads
  try {
    await writeFile(file, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8')
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

async function sendTelegramNote(pi, body) {
  if (!pi || typeof pi.sendTelegram !== 'function') return { sent: false }
  try {
    await pi.sendTelegram(body)
    return { sent: true }
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err)
    if (telegramIsUnconfigured(text)) return { sent: false }
    return { sent: false, error: text }
  }
}

async function sendKeyGenNote(pi, file, address, body, keyGenId) {
  if (!pi || typeof pi.sendKeyGenMessage !== 'function') {
    return { error: 'This node cannot post a KeyGen message.' }
  }
  const rootId = await readKeyGenThreadId(file, address)
  let posted
  let savedRoot = rootId
  try {
    posted = await pi.sendKeyGenMessage(keyGenPostForThread(rootId, body, keyGenId))
  } catch (err) {
    if (!rootId || !replyTargetMissing(err)) {
      return { error: err instanceof Error ? err.message : String(err) }
    }
    try {
      posted = await pi.sendKeyGenMessage(keyGenPostForThread('', body, keyGenId))
    } catch (err2) {
      return { error: err2 instanceof Error ? err2.message : String(err2) }
    }
    savedRoot = ''
  }
  const threadId = savedRoot || (posted && posted.id) || ''
  let threadError = ''
  if (threadId && threadId !== rootId) {
    const wrote = await writeKeyGenThreadId(file, address, threadId)
    if (!wrote.ok) threadError = wrote.error || 'The KeyGen thread id was not saved.'
  }
  return { posted, threadId, ...(threadError ? { threadError } : {}) }
}

export async function publishPassNote(pi, file, address, keyGenId, body) {
  const sent = await sendKeyGenNote(pi, file, address, body, keyGenId)
  if (sent.error) return { keyGenError: sent.error }
  const telegram = await sendTelegramNote(pi, body)
  return {
    messages: [{
      body,
      ...(sent.posted && sent.posted.id ? { keyGenMessageId: sent.posted.id } : {}),
    }],
    telegramSent: telegram.sent === true,
    ...(sent.threadId ? { keyGenThreadId: sent.threadId } : {}),
    ...(telegram.error ? { telegramError: telegram.error } : {}),
    ...(sent.threadError ? { threadError: sent.threadError } : {}),
  }
}
