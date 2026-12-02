import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  BOT_NAME,
  keyGenPostForThread,
  messageRequested,
  publishTradeNotes,
  replyTargetMissing,
  tradeNotices,
} from '../extension/notify.js'

const account = { subaccountId: 42, balance: 1000, balanceAfter: 1040 }

test('message is on only when the argument is present', () => {
  assert.equal(messageRequested(undefined), false)
  assert.equal(messageRequested(false), false)
  assert.equal(messageRequested(''), false)
  assert.equal(messageRequested(true), true)
  assert.equal(messageRequested('message'), true)
  assert.equal(messageRequested('on'), true)
})

test('an open note names the bot, the subaccount balance, the pattern, and the size', () => {
  const notes = tradeNotices([{
    market: 'ETH',
    actions: [{
      decision: 'open',
      market: 'ETH',
      structure: 'bull-call',
      pattern: 'channel up',
      qty: 2,
      netPremium: -1.25,
      bought: [{ type: 'call', strike: 105 }],
      sold: [{ type: 'call', strike: 110 }],
      target: 110,
      invalidation: 90,
    }],
  }], account)
  assert.equal(notes.length, 1)
  assert.equal(notes[0].kind, 'open')
  assert.equal(notes[0].body, [
    BOT_NAME,
    'Subaccount 42 balance 1000.00 USDC',
    'Opened ETH bull-call, channel up, qty 2, debit 1.25. buy call 105, sell call 110. target 110, invalidation 90.',
  ].join('\n'))
})

test('a close note uses the balance after the close', () => {
  const notes = tradeNotices([{
    market: 'ETH',
    actions: [{
      decision: 'close',
      market: 'ETH',
      structure: 'iron-condor',
      pattern: 'channel up',
      qty: 1,
      reason: 'breakout',
      legs: [
        { action: 'buy', type: 'put', strike: 90 },
        { action: 'sell', type: 'put', strike: 95 },
      ],
    }],
  }], account)
  assert.equal(notes[0].kind, 'close')
  assert.match(notes[0].body, new RegExp(`^${BOT_NAME}\\nSubaccount 42 balance after 1040.00 USDC\\n`))
  assert.match(notes[0].body, /Closed ETH iron-condor, channel up, qty 1, breakout/)
  assert.match(notes[0].body, /buy put 90, sell put 95/)
})

test('no open or close says there was no trade', () => {
  const notes = tradeNotices([
    { market: 'ETH', actions: [{ decision: 'nothing', reason: 'This chart pattern already has an entry.' }] },
    { market: 'BTC', error: 'Derive returned 0 candles.' },
  ], account)
  assert.equal(notes.length, 1)
  assert.equal(notes[0].kind, 'none')
  assert.match(notes[0].body, /^trade-bot-derive-analysis-options\nSubaccount 42 balance 1000.00 USDC\nNo trade\. ETH: This chart pattern already has an entry\. BTC: Derive returned 0 candles\./)
})

test('a breakout close is posted before the new open, and an idle market is still named', () => {
  const notes = tradeNotices([
    {
      market: 'ETH',
      actions: [
        { decision: 'close', market: 'ETH', structure: 'iron-condor', pattern: 'channel up', qty: 1, reason: 'breakout' },
        { decision: 'open', market: 'ETH', structure: 'bull-call', pattern: 'channel up', qty: 1, netPremium: -2, side: 'long' },
      ],
    },
    { market: 'BTC', actions: [{ decision: 'nothing', reason: 'no setup' }] },
  ], account)
  assert.deepEqual(notes.map((note) => note.kind), ['close', 'open', 'none'])
  assert.match(notes[2].body, /No trade\. BTC: no setup/)
})

test('a new KeyGen post opens the bot thread and a later post replies', () => {
  assert.deepEqual(keyGenPostForThread('', 'body', 'kg-1'), {
    title: BOT_NAME,
    body: 'body',
    keyGenId: 'kg-1',
  })
  assert.deepEqual(keyGenPostForThread('msg-1', 'body', ''), {
    replyTo: 'msg-1',
    body: 'body',
  })
  assert.equal(replyTargetMissing(new Error('replyTo message not found')), true)
  assert.equal(replyTargetMissing(new Error('network down')), false)
})

test('the first KeyGen post opens the thread and the next one replies', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'derive-notes-'))
  const file = join(dir, '.position-state.json')
  await writeFile(file, `${JSON.stringify({ ETH: { entries: {} } }, null, 2)}\n`)
  const posts = []
  const pi = {
    async sendKeyGenMessage(message) {
      posts.push(message)
      return { id: message.replyTo ? 'msg-2' : 'msg-1' }
    },
    async sendTelegram() {},
  }
  const address = '0xabc0000000000000000000000000000000000001'
  const first = await publishTradeNotes(pi, file, address, 'kg-9', [{ kind: 'none', body: 'one' }])
  const second = await publishTradeNotes(pi, file, address, 'kg-9', [{ kind: 'open', body: 'two' }])
  assert.equal(posts[0].title, BOT_NAME)
  assert.equal(posts[0].replyTo, undefined)
  assert.equal(posts[1].replyTo, 'msg-1')
  assert.equal(posts[1].title, undefined)
  assert.equal(first.threadId, 'msg-1')
  assert.equal(second.threadId, 'msg-1')
  assert.equal(first.telegramSent, true)
  const saved = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(saved.keyGenThreads[address], 'msg-1')
  assert.deepEqual(saved.ETH, { entries: {} })
  await rm(dir, { recursive: true })
})
