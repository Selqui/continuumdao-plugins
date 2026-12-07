/**
 * Telegram and KeyGen notes. Posted only when message is on. Backtest does not post.
 */

import { readFile, writeFile } from 'node:fs/promises'

export const BOT_NAME = 'trade-bot-derive-naked'

export function messageRequested(value) {
  if (value === true || value === 'true' || value === 1 || value === '1') return true
  if (typeof value !== 'string') return false
  const word = value.trim().toLowerCase()
  return word === 'on' || word === 'message'
}

const threadIds = new Map()

export function threadKey(address) {
  const key = String(address || '').trim().toLowerCase()
  return key || 'preferred'
}

function formatUsdc(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 'unavailable'
  return n.toFixed(2)
}

function formatPrice(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return ''
  return String(n)
}

export function passDetail(row) {
  const actions = row && Array.isArray(row.actions) ? row.actions : []
  if (!actions.length) {
    const price = row && row.spot > 0 ? ` Price ${formatPrice(row.spot)}.` : ''
    return `No trade.${price}`
  }
  return actions.map((action) => {
    const parts = [action.decision, action.reason, action.structure, action.instrumentName].filter(Boolean)
    if (action.qty) parts.push(`qty ${action.qty}`)
    if (action.amount) parts.push(`perp ${action.amount}`)
    return parts.join(' ')
  }).join('. ')
}

export function statusMessage(subaccountId, balance, detail) {
  const id = subaccountId != null && String(subaccountId).trim() !== '' ? String(subaccountId).trim() : 'unknown'
  return `${BOT_NAME}\nSubaccount ${id} balance ${formatUsdc(balance)} USDC\n${detail}`
}

export function tradeNotices(results, account) {
  const subaccountId = account && account.subaccountId
  const balance = account && account.balance
  return (results || []).map((row) => ({
    kind: 'note',
    body: statusMessage(subaccountId, balance, passDetail(row)),
  }))
}

export function keyGenPostForThread(threadId, body, keyGenId) {
  const replyTo = String(threadId || '').trim()
  const id = String(keyGenId || '').trim()
  const selected = id ? { keyGenId: id } : {}
  if (replyTo) return { replyTo, body, ...selected }
  return { title: BOT_NAME, body, ...selected }
}

function replyTargetMissing(err) {
  const text = String(err && err.message ? err.message : err).toLowerCase()
  return text.includes('replyto') && text.includes('not found')
}

function telegramIsUnconfigured(err) {
  const text = String(err && err.message ? err.message : err).toLowerCase()
  return text.includes('not available') || text.includes('hooks disabled') || text.includes('environment variable')
    || text.includes('bot token') || text.includes('chat id') || (text.includes('webhook') && text.includes('not found'))
}

async function readKeyGenThreadId(file, address) {
  const key = threadKey(address)
  if (threadIds.has(key)) return threadIds.get(key)
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    const id = parsed && parsed.keyGenThreads && typeof parsed.keyGenThreads[key] === 'string'
      ? parsed.keyGenThreads[key].trim()
      : ''
    if (id) threadIds.set(key, id)
    return id
  } catch {
    return ''
  }
}

async function writeKeyGenThreadId(file, address, threadId) {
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
  if (!pi || typeof pi.sendKeyGenMessage !== 'function') return { error: 'This node cannot post a KeyGen message.' }
  const rootId = await readKeyGenThreadId(file, address)
  let posted
  let savedRoot = rootId
  try {
    posted = await pi.sendKeyGenMessage(keyGenPostForThread(rootId, body, keyGenId))
  } catch (err) {
    if (!rootId || !replyTargetMissing(err)) return { error: err instanceof Error ? err.message : String(err) }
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

export async function publishTradeNotes(pi, file, address, keyGenId, notices) {
  const messages = []
  let telegramSent = notices.length > 0
  let telegramError = ''
  let keyGenError = ''
  let threadError = ''
  let threadId = ''
  for (const notice of notices || []) {
    const sent = await sendKeyGenNote(pi, file, address, notice.body, keyGenId)
    if (sent.error) keyGenError = sent.error
    else {
      threadId = sent.threadId || threadId
      if (sent.threadError) threadError = sent.threadError
    }
    const telegram = await sendTelegramNote(pi, notice.body)
    if (!telegram.sent) telegramSent = false
    if (telegram.error) telegramError = telegram.error
    messages.push({ kind: notice.kind, body: notice.body })
  }
  return {
    messages,
    telegramSent: messages.length > 0 && telegramSent,
    ...(threadId ? { threadId } : {}),
    ...(telegramError ? { telegramError } : {}),
    ...(keyGenError ? { keyGenError } : {}),
    ...(threadError ? { threadError } : {}),
  }
}
