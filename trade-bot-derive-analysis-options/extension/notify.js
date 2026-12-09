/*
 * Telegram and KeyGen notes for a finished dry-run or live decision.
 * Posted only when message is on. Backtest does not post.
 * One KeyGen thread per address, titled with the plugin name.
 */

import { readFile, writeFile } from 'node:fs/promises'

export const BOT_NAME = 'trade-bot-derive-analysis-options'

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

export function formatUsdc(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 'unavailable'
  return n.toFixed(2)
}

export function formatSignedUsdc(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 'unavailable'
  const text = Math.abs(n).toFixed(2)
  if (n > 0) return `+${text}`
  if (n < 0) return `-${text}`
  return text
}

/** Mark value of the open legs, and that value less the premium paid or received. */
export function optionsResult(live) {
  let value = 0
  let paid = 0
  let any = false
  for (const position of live || []) {
    const qty = Number(position && position.qty)
    const legs = position && position.legs
    if (!(qty > 0) || !Array.isArray(legs) || !legs.length) continue
    for (const leg of legs) {
      const mark = Number(leg && leg.mark)
      const fill = Number(leg && leg.fill)
      if (!Number.isFinite(mark) || !Number.isFinite(fill)) return null
      const sign = leg.action === 'sell' ? -1 : 1
      value += sign * mark * qty
      paid += sign * fill * qty
      any = true
    }
  }
  if (!any) return null
  return { value, pnl: value - paid }
}

export function balanceLine(subaccountId, balance, after) {
  const id = subaccountId != null && String(subaccountId).trim() !== '' ? String(subaccountId).trim() : 'unknown'
  const word = after ? 'balance after' : 'balance'
  return `Subaccount ${id} ${word} ${formatUsdc(balance)} USDC`
}

export function statusMessage(subaccountId, balance, detail, after) {
  return `${BOT_NAME}\n${balanceLine(subaccountId, balance, after)}\n${detail}`
}

function sentence(parts) {
  const text = parts.filter(Boolean).join('. ').replace(/\s+/g, ' ').trim()
  if (!text) return ''
  return text.endsWith('.') ? text : `${text}.`
}

function premiumText(netPremium) {
  const n = Number(netPremium)
  if (!Number.isFinite(n)) return ''
  const amount = Math.abs(n).toFixed(2)
  return n < 0 ? `debit ${amount}` : `credit ${amount}`
}

function legText(action) {
  if (Array.isArray(action && action.legs) && action.legs.length) {
    return action.legs.map((leg) => `${leg.action} ${leg.type} ${leg.strike}`).join(', ')
  }
  const bought = ((action && action.bought) || []).map((leg) => `buy ${leg.type} ${leg.strike}`)
  const sold = ((action && action.sold) || []).map((leg) => `sell ${leg.type} ${leg.strike}`)
  return [...bought, ...sold].join(', ')
}

function formatPrice(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 'none'
  return n.toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1')
}

function priceBit(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return ''
  const text = formatPrice(n)
  return text === 'none' ? '' : text
}

function joinedLevels(row) {
  const entry = priceBit(row && row.entry)
  const target = priceBit(row && row.target)
  const invalidation = priceBit(row && row.invalidation)
  const parts = []
  if (entry) parts.push(`entry ${entry}`)
  if (target) parts.push(`target ${target}`)
  if (invalidation) parts.push(`invalidation ${invalidation}`)
  const low = priceBit(row && row.rangeLow)
  const high = priceBit(row && row.rangeHigh)
  if (low && high) parts.push(`range ${low}-${high}`)
  return parts.join(' · ')
}

function heldLevelLines(row) {
  const lines = []
  const positions = (row && row.live) || []
  positions.forEach((position, index) => {
    const levels = joinedLevels({
      entry: position && position.entry,
      target: position && position.target != null ? position.target : (index === 0 ? row.target : null),
      invalidation: position && position.invalidation != null ? position.invalidation : (index === 0 ? row.invalidation : null),
      rangeLow: position && position.rangeLow,
      rangeHigh: position && position.rangeHigh,
    })
    if (levels) lines.push(levels.charAt(0).toUpperCase() + levels.slice(1))
  })
  return lines
}

function liveSentence(live) {
  const parts = []
  for (const position of live || []) {
    const legs = (position.legs || []).map((leg) => {
      const name = leg.instrumentName || [leg.type, leg.strike].filter((part) => part != null && part !== '').join(' ')
      return [leg.action, name].filter(Boolean).join(' ')
    }).filter(Boolean)
    if (!legs.length) continue
    parts.push(legs.join(', '))
  }
  return parts.join('. ')
}

function leftoverClose(row) {
  const names = []
  for (const action of (row && row.actions) || []) {
    if (!action || action.decision !== 'close') continue
    const reason = String(action.reason || '')
    if (reason !== 'The short option has no covering long.' && reason !== 'The option is not part of the open structure.') continue
    const leg = action.payload && action.payload.legs && action.payload.legs[0]
    const name = action.instrumentName || (leg && leg.instrumentName)
    if (name && !names.includes(name)) names.push(name)
  }
  return names.length ? `Closing ${names.join(', ')}.` : ''
}

function hedgeSentence(row) {
  const lines = []
  for (const action of (row && row.actions) || []) {
    if (!action || action.structure !== 'perpetual') continue
    if (action.hedge === 'open' && action.reason === 'hedge') lines.push(`Hedge opened, qty ${action.qty}.`)
    if (action.hedge === 'flatten') lines.push(`Hedge flattened, ${action.reason}.`)
    if (action.hedge === 'reopen') lines.push(`Hedge reopened, qty ${action.qty}.`)
  }
  return lines.join(' ')
}

/** Open options name their target and invalidation when those prices exist. An empty book says there is no trade. */
export function passDetail(row) {
  const live = liveSentence(row && row.live)
  const closing = leftoverClose(row)
  const hedge = hedgeSentence(row)
  if (!live) {
    if (closing || hedge) return [closing, hedge].filter(Boolean).join('\n')
    const name = row && row.market ? String(row.market).trim() : ''
    const price = row && Number(row.spot) > 0 ? formatPrice(row.spot) : ''
    return name && price ? `No trade. ${name} price ${price}.` : 'No trade.'
  }
  const worth = optionsResult(row && row.live)
  const valueLine = worth
    ? `Options ${formatUsdc(worth.value)}. Unrealised PnL: ${formatSignedUsdc(worth.pnl)}.`
    : ''
  const head = [valueLine, ...heldLevelLines(row)].filter(Boolean).join('\n')
  const body = head ? `${head}\n${live}.` : `${live}.`
  const moved = movedLevels(row)
  return [body, moved, closing, hedge].filter(Boolean).join('\n')
}

function movedLevels(row) {
  for (const action of (row && row.actions) || []) {
    if (!action || action.reason !== 'The open options stay in this direction. The stop and target move to the new idea.') continue
    const levels = joinedLevels(action)
    return levels ? `Keeping the existing options · ${levels}` : 'Keeping the existing options.'
  }
  return ''
}

function levelText(action) {
  const parts = []
  if (action && action.target != null) parts.push(`target ${action.target}`)
  if (action && action.invalidation != null) parts.push(`invalidation ${action.invalidation}`)
  if (action && action.rangeLow != null && action.rangeHigh != null) parts.push(`range ${action.rangeLow}-${action.rangeHigh}`)
  return parts.join(', ')
}

export function openDetail(action) {
  const pattern = action && action.pattern ? `, ${action.pattern}` : ''
  const qty = action && action.qty != null ? `, qty ${action.qty}` : ''
  const premium = premiumText(action && action.netPremium)
  const cash = premium ? `, ${premium}` : ''
  return sentence([
    `Opened ${action.market} ${action.structure}${pattern}${qty}${cash}`,
    legText(action),
    levelText(action),
  ])
}

export function closeDetail(action) {
  const pattern = action && action.pattern ? `, ${action.pattern}` : ''
  const qty = action && action.qty != null ? `, qty ${action.qty}` : ''
  const reason = action && action.reason ? `, ${action.reason}` : ''
  return sentence([
    `Closed ${action.market} ${action.structure}${pattern}${qty}${reason}`,
    legText(action),
  ])
}

export function tradeNotices(results, account) {
  const subaccountId = account && account.subaccountId
  const balance = account && account.balance
  const balanceAfter = account && account.balanceAfter != null ? account.balanceAfter : balance
  const notices = []
  for (const row of results || []) {
    const actions = row && Array.isArray(row.actions) ? row.actions : []
    const closed = actions.some((action) => action && action.decision === 'close')
    const live = row && Array.isArray(row.live) && row.live.length > 0
    notices.push({
      kind: live ? 'open' : 'none',
      body: statusMessage(subaccountId, closed ? balanceAfter : balance, passDetail(row), closed),
    })
  }
  return notices
}

export function keyGenPostForThread(threadId, body, keyGenId) {
  const replyTo = String(threadId || '').trim()
  const id = String(keyGenId || '').trim()
  const selected = id ? { keyGenId: id } : {}
  if (replyTo) return { replyTo, body, ...selected }
  return { title: BOT_NAME, body, ...selected }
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

export async function sendTelegramNote(pi, body) {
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

export async function sendKeyGenNote(pi, file, address, body, keyGenId) {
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
    messages.push({
      kind: notice.kind,
      body: notice.body,
      ...(sent.posted && sent.posted.id ? { keyGenMessageId: sent.posted.id } : {}),
    })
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
