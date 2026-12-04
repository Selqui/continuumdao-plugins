import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { messageRequested, passNote, publishPassNote } from '../extension/notify.js'

test('message is off unless the word or a true value is passed', () => {
  assert.equal(messageRequested(undefined), false)
  assert.equal(messageRequested(false), false)
  assert.equal(messageRequested(''), false)
  assert.equal(messageRequested('message'), true)
  assert.equal(messageRequested(true), true)
  assert.equal(messageRequested('yes'), true)
})

test('a quiet pass names the coin and posts no orders', () => {
  const text = passNote('dry-run', 1000, [{
    currency: 'ETH',
    model: 'svi',
    actions: [],
    hedge: { message: 'No hedge. Net delta 0 is within one step of target 0.' },
  }])
  assert.match(text, /^options-mm-derive\ndry-run\nCollateral 1000\.00 USDC\nETH svi\nNo new quotes\./)
  assert.match(text, /No hedge/)
  assert.doesNotMatch(text, /buy /)
})

test('a quote pass lists both sides and the hedge', () => {
  const text = passNote('live', 10000, [{
    currency: 'BTC',
    model: 'sabr',
    actions: [
      { kind: 'place', side: 'buy', amount: 0.51, instrumentName: 'BTC-20261203-57000-P', limitPrice: 96.38 },
      { kind: 'place', side: 'sell', amount: 0.51, instrumentName: 'BTC-20261203-57000-P', limitPrice: 98.92 },
    ],
    hedge: { message: 'No hedge. Net delta 0 is within one step of target 0.' },
  }])
  assert.match(text, /Collateral 10000\.00 USDC/)
  assert.match(text, /buy 0\.51 BTC-20261203-57000-P @ 96\.38/)
  assert.match(text, /sell 0\.51 BTC-20261203-57000-P @ 98\.92/)
})

test('a skipped quote names the collateral limit', () => {
  const text = passNote('live', 20, [{
    currency: 'ETH',
    model: 'svi',
    quoteSkipped: 'Free collateral cannot cover the short option margin, so no option orders are placed.',
    actions: [{ kind: 'hedge', side: 'buy', amount: 0.1, instrumentName: 'ETH-PERP' }],
  }])
  assert.match(text, /no option orders are placed/)
  assert.match(text, /Hedge buy 0\.1 ETH-PERP/)
  assert.doesNotMatch(text, /No new quotes/)
})

test('the note is posted to KeyGen and Telegram once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mm-note-'))
  const file = join(dir, '.position-state.json')
  const posts = []
  const telegrams = []
  const pi = {
    async sendKeyGenMessage(message) {
      posts.push(message)
      return { id: message.replyTo ? 'msg-2' : 'msg-1' }
    },
    async sendTelegram(body) {
      telegrams.push(body)
    },
  }
  const body = 'options-mm-derive\ndry-run'
  const first = await publishPassNote(pi, file, '0xabc', 'KeyGen1', body)
  assert.equal(posts[0].title, 'options-mm-derive')
  assert.equal(posts[0].keyGenId, 'KeyGen1')
  assert.equal(first.telegramSent, true)
  assert.equal(telegrams.length, 1)
  const saved = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(saved.keyGenThreads['0xabc'], 'msg-1')
  const second = await publishPassNote(pi, file, '0xabc', 'KeyGen1', body)
  assert.equal(posts[1].replyTo, 'msg-1')
  assert.equal(posts[1].title, undefined)
  assert.equal(second.keyGenThreadId, 'msg-1')
})
