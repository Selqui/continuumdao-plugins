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
  if (!Number.isFinite(n) || n <= 0) return ''
  return String(Math.round(n * 100) / 100)
}

function levelText(row) {
  const entry = formatPrice(row && row.entry)
  const invalidation = formatPrice(row && row.invalidation)
  const target = formatPrice(row && row.target)
  const parts = []
  if (entry) parts.push(`entry ${entry}`)
  if (invalidation) parts.push(`invalidation ${invalidation}`)
  if (target) parts.push(`target ${target}`)
  return parts.join(' · ')
}

function subaccountLabel(subaccountId) {
  return subaccountId != null && String(subaccountId).trim() !== '' ? String(subaccountId).trim() : 'unknown'
}

/** An open, a close, or a moved target. A skipped idea is not a change. */
export function isShownChange(action) {
  if (!action) return false
  if (action.decision === 'open' || action.decision === 'close') return true
  if (action.reason === 'The option is not on the account.') return true
  if (action.reason === 'The open option stays. Its bid is outside the stop allowance.') return true
  return action.reason === 'The open option stays. The target moves to the new idea.'
}

export function changeLine(market, action) {
  if (action.reason === 'The open option stays. The target moves to the new idea.') {
    const levels = levelText(action)
    const side = action.slot === 'put' ? 'put' : action.slot === 'call' ? 'call' : 'option'
    const kept = `Keeping the existing ${market || 'Market'} ${side}`
    return levels ? `${kept} · ${levels}` : kept
  }
  if (action.reason === 'The open option stays. Its bid is outside the stop allowance.') {
    const side = action.slot === 'put' ? 'put' : action.slot === 'call' ? 'call' : 'option'
    return `Keeping the existing ${market || 'Market'} ${side}. Its bid is outside the stop allowance.`
  }
  if (action.reason === 'The option is not on the account.') {
    const name = action.instrumentName || market || 'Market'
    return `${name} is not on the account. The book entry was cleared.`
  }
  const verb = action.decision === 'open' ? 'Open' : 'Close'
  const name = action.instrumentName || [market, action.structure || action.slot].filter(Boolean).join(' ')
  const parts = [`${verb} ${name}`]
  if (action.qty) parts.push(`qty ${action.qty}`)
  if (action.amount) parts.push(`size ${action.amount}`)
  if (action.direction) parts.push(action.direction)
  if (Number(action.price) > 0) parts.push(`at ${formatPrice(action.price)}`)
  if (action.pattern) parts.push(String(action.pattern))
  if (action.reason && action.reason !== 'A new analysis candle is clear.') parts.push(String(action.reason))
  return parts.join(' ')
}

/**
 * Opening note for a cron run. The plugin name, start price, option value, and total
 * are only in this note. A later change note does not repeat them.
 */
export function startMessage(results, account) {
  const balance = account && account.balance
  const lines = [
    BOT_NAME,
    `Subaccount ${subaccountLabel(account && account.subaccountId)} collateral ${formatUsdc(balance)} USDC`,
  ]
  let options = 0
  for (const row of results || []) {
    const market = row && row.market ? row.market : 'Market'
    const spotText = Number(row && row.spot) > 0 ? formatPrice(row.spot) : 'unavailable'
    const smoothText = formatPrice(row && row.smoothed) || 'unavailable'
    lines.push(`${market} ${spotText} · smoothed ${smoothText}`)
    for (const position of (row && row.live) || []) {
      const levels = levelText(position)
      if (!levels) continue
      const name = position.slot === 'put' ? 'Put' : 'Call'
      lines.push(`${name} ${levels}`)
    }
    const value = Number(row && row.optionValue)
    if (Number.isFinite(value)) options += value
  }
  const unmarked = (results || []).filter((row) => row && row.error && !Number.isFinite(Number(row.optionValue)))
  const optionsKnown = unmarked.length === 0
  lines.push(`Options ${optionsKnown ? formatUsdc(options) : 'unavailable'} USDC`)
  const totalKnown = optionsKnown && Number.isFinite(Number(balance))
  lines.push(`Total ${totalKnown ? formatUsdc(Number(balance) + options) : 'unavailable'} USDC`)
  if (!changeMessage(results)) lines.push('No trade')
  return lines.join('\n')
}

/** Opens, closes, and moved levels. Empty when the book did not change. */
export function changeMessage(results) {
  const changes = []
  for (const row of results || []) {
    const market = row && row.market ? row.market : 'Market'
    if (row && row.error) changes.push(`${market} ${row.error}`)
    for (const action of (row && row.actions) || []) {
      if (isShownChange(action)) changes.push(changeLine(market, action))
    }
  }
  return changes.join('\n')
}

export function tradeNotices(results, account) {
  const notices = [{ kind: 'start', body: startMessage(results, account) }]
  const changes = changeMessage(results)
  if (changes) notices.push({ kind: 'change', body: changes })
  return notices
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
