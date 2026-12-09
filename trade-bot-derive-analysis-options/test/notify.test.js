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

test('a note states the target and invalidation, and the live options when a position is open', () => {
  const notes = tradeNotices([{
    market: 'ETH',
    target: 1400,
    invalidation: 1280.5,
    live: [{
      entry: 1346,
      legs: [
        { action: 'buy', instrumentName: 'ETH-20261211-1350-C' },
        { action: 'sell', instrumentName: 'ETH-20261211-1400-C' },
      ],
    }],
  }], account)
  assert.equal(notes.length, 1)
  assert.equal(notes[0].kind, 'open')
  assert.equal(notes[0].body, [
    BOT_NAME,
    'Subaccount 42 balance 1000.00 USDC',
    'Entry 1346 · target 1400 · invalidation 1280.5',
    'buy ETH-20261211-1350-C, sell ETH-20261211-1400-C.',
  ].join('\n'))
})

test('an open pair states its mark value and the unrealised pnl', () => {
  const notes = tradeNotices([{
    market: 'ETH',
    target: 1554.29,
    invalidation: 1431.34,
    live: [{
      entry: 1432.77,
      qty: 3,
      legs: [
        { action: 'buy', instrumentName: 'ETH-20261211-1450-C', mark: 56.1, fill: 60.1 },
        { action: 'sell', instrumentName: 'ETH-20261211-1550-C', mark: 20.7, fill: 21.2 },
      ],
    }],
  }], account)
  assert.match(notes[0].body, /Options 106\.20\. Unrealised PnL: -10\.50\./)
  assert.match(notes[0].body, /Entry 1432\.77 · target 1554\.29 · invalidation 1431\.34/)
  const moved = tradeNotices([{
    market: 'ETH',
    live: [{
      entry: 1432.77,
      qty: 3,
      legs: [
        { action: 'buy', instrumentName: 'ETH-20261211-1450-C', mark: 56.1, fill: 60.1 },
        { action: 'sell', instrumentName: 'ETH-20261211-1550-C', mark: 20.7, fill: 21.2 },
      ],
    }],
    actions: [{
      decision: 'nothing',
      reason: 'The open options stay in this direction. The stop and target move to the new idea.',
      entry: 1432.77,
      target: 1600,
      invalidation: 1420,
    }],
  }], account)
  assert.match(moved[0].body, /Keeping the existing options · entry 1432\.77 · target 1600 · invalidation 1420/)
  const profit = tradeNotices([{
    market: 'ETH',
    live: [{
      qty: 1,
      legs: [
        { action: 'buy', instrumentName: 'ETH-20261211-1450-C', mark: 70, fill: 60 },
        { action: 'sell', instrumentName: 'ETH-20261211-1550-C', mark: 15, fill: 20 },
      ],
    }],
  }], account)
  assert.match(profit[0].body, /Options 55\.00\. Unrealised PnL: \+15\.00\./)
  const longOnly = tradeNotices([{
    market: 'ETH',
    live: [{
      qty: 3,
      legs: [{ action: 'buy', instrumentName: 'ETH-20261211-1450-C', mark: 56.1, fill: 60.1 }],
    }],
  }], account)
  assert.match(longOnly[0].body, /Options 168\.30\. Unrealised PnL: -12\.00\./)
  const unpriced = tradeNotices([{
    market: 'ETH',
    live: [{
      qty: 1,
      legs: [{ action: 'buy', instrumentName: 'ETH-20261211-1450-C', fill: 60 }],
    }],
  }], account)
  assert.doesNotMatch(unpriced[0].body, /Options/)
  assert.doesNotMatch(unpriced[0].body, /PnL/)
})

test('a leftover option is named when the book has no planned position', () => {
  const notes = tradeNotices([{
    market: 'ETH',
    spot: 1438,
    target: 1554,
    live: [],
    actions: [{
      decision: 'close',
      reason: 'The short option has no covering long.',
      instrumentName: 'ETH-20261211-1550-C',
      payload: { legs: [{ instrumentName: 'ETH-20261211-1550-C', direction: 'buy' }] },
    }],
  }], account)
  assert.match(notes[0].body, /Closing ETH-20261211-1550-C\./)
  assert.doesNotMatch(notes[0].body, /No trade/)
})

test('a close that leaves no position says there is no trade and uses the balance after the close', () => {
  const notes = tradeNotices([{
    market: 'ETH',
    target: 1400,
    invalidation: 1280,
    live: [],
    actions: [{ decision: 'close', market: 'ETH', reason: 'breakout' }],
  }], account)
  assert.equal(notes[0].kind, 'none')
  assert.match(notes[0].body, new RegExp(`^${BOT_NAME}\\nSubaccount 42 balance after 1040.00 USDC\\n`))
  assert.match(notes[0].body, /No trade\.$/)
  assert.doesNotMatch(notes[0].body, /Target/)
})

test('no open position says there is no trade and names the asset price', () => {
  const notes = tradeNotices([
    { market: 'ETH', spot: 1346.2, target: 1509.42, invalidation: null },
    { market: 'BTC', spot: 98000, target: 90000, invalidation: 80000, error: 'Derive returned 0 candles.' },
  ], account)
  assert.deepEqual(notes.map((note) => note.kind), ['none', 'none'])
  assert.match(notes[0].body, /No trade\. ETH price 1346\.2\.$/)
  assert.match(notes[1].body, /No trade\. BTC price 98000\.$/)
  assert.doesNotMatch(notes[0].body, /Target/)
  assert.doesNotMatch(notes[1].body, /Target 90000/)
})

test('a breakout that opens a new position names the options still live', () => {
  const notes = tradeNotices([
    {
      market: 'ETH',
      target: 1400,
      invalidation: 1280,
      live: [{ legs: [{ action: 'buy', type: 'call', strike: 1350 }, { action: 'sell', type: 'call', strike: 1400 }] }],
      actions: [
        { decision: 'close', market: 'ETH', reason: 'breakout' },
        { decision: 'open', market: 'ETH' },
      ],
    },
    { market: 'BTC', target: null, invalidation: null, actions: [{ decision: 'nothing', reason: 'no setup' }] },
  ], account)
  assert.deepEqual(notes.map((note) => note.kind), ['open', 'none'])
  assert.match(notes[0].body, /balance after 1040\.00 USDC/)
  assert.match(notes[0].body, /buy call 1350, sell call 1400\./)
  assert.match(notes[1].body, /No trade\.$/)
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

test('a KeyGen failure still posts Telegram, and a Telegram failure still posts KeyGen', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'derive-notes-'))
  const file = join(dir, '.position-state.json')
  const keygenBodies = []
  const telegramBodies = []
  const failedKeyGen = {
    async sendKeyGenMessage() {
      throw new Error('keygen down')
    },
    async sendTelegram(body) {
      telegramBodies.push(body)
    },
  }
  const failedTelegram = {
    async sendKeyGenMessage(message) {
      keygenBodies.push(message.body)
      return { id: 'msg-1' }
    },
    async sendTelegram() {
      throw new Error('telegram down')
    },
  }
  const address = '0xabc0000000000000000000000000000000000002'
  const first = await publishTradeNotes(failedKeyGen, file, address, 'kg-9', [
    { kind: 'open', body: 'Options 106.20. Unrealised PnL: -10.50.' },
  ])
  const second = await publishTradeNotes(failedTelegram, file, address, 'kg-9', [
    { kind: 'open', body: 'Options 106.20. Unrealised PnL: -10.50.' },
  ])
  assert.deepEqual(telegramBodies, ['Options 106.20. Unrealised PnL: -10.50.'])
  assert.equal(first.telegramSent, true)
  assert.match(first.keyGenError, /keygen down/)
  assert.deepEqual(keygenBodies, ['Options 106.20. Unrealised PnL: -10.50.'])
  assert.equal(second.telegramSent, false)
  assert.match(second.telegramError, /telegram down/)
  assert.equal(second.messages[0].keyGenMessageId, 'msg-1')
  await rm(dir, { recursive: true })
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
