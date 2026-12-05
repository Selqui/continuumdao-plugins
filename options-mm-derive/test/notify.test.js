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

test('a pass explains a skipped strike and a replaced bid', () => {
  const text = passNote('live', 320.06, [{
    currency: 'ETH',
    model: 'svi',
    notes: [
      'Skipped ETH-20261207-1600-C. The bid would rest behind the venue bid 2.7.',
      'Quoted ETH-20261207-1450-C. Absolute delta 0.21 is the closest to 0.25 that can bid and offer. Trade score 0.15 USDC after the 0.20 USDC batch.',
      'Left the resting offer of ETH-20261207-1450-C at 13.8. It is still at the touch and inside the half-spread.',
    ],
    actions: [
      { kind: 'replace', side: 'buy', amount: 0.18, instrumentName: 'ETH-20261207-1450-C', limitPrice: 11.3, reason: 'The resting bid at 11 is behind the venue bid 11.1.', tradeScore: 'Trade score 0.15 USDC after the 0.20 USDC batch.' },
      { kind: 'place', side: 'sell', amount: 0.18, instrumentName: 'ETH-20261207-1450-C', limitPrice: 13.8, tradeScore: 'Trade score 0.15 USDC after the 0.20 USDC batch.' },
    ],
    hedge: { message: 'No hedge. Net delta 0 is within one step of target 0.' },
  }], 124298)
  assert.match(text, /Subaccount 124298/)
  assert.match(text, /Skipped ETH-20261207-1600-C\. The bid would rest behind the venue bid 2\.7/)
  assert.match(text, /Quoted ETH-20261207-1450-C\. Absolute delta 0\.21/)
  assert.match(text, /sell 0\.18 ETH-20261207-1450-C @ 13\.8\. Trade score 0\.15 USDC/)
  assert.match(text, /Replace buy 0\.18 ETH-20261207-1450-C @ 11\.3\. The resting bid at 11 is behind the venue bid 11\.1/)
  assert.match(text, /Left the resting offer/)
  assert.doesNotMatch(text, /No new quotes/)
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
