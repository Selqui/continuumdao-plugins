import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  assembleMarkets,
  bookAfterRun,
  deskWideStop,
  farEdgeFromLevels,
  lastCandleCloseMs,
  parseTopWallets,
  rankWalletsByDayVolume,
  refreshOrderbook,
  sinceLastCandleRequested,
} from '../extension/book.js'
import { reportDeskIdle } from '../extension/index.js'

function wallet(address, vlm) {
  return {
    ethAddress: address,
    windowPerformances: [['day', { pnl: '1', roi: '0.1', vlm: String(vlm) }]],
  }
}

test('day volume keeps the highest hundred', () => {
  const rows = []
  for (let i = 0; i < 120; i += 1) {
    const address = `0x${i.toString(16).padStart(40, '0')}`
    rows.push(wallet(address, 1000 - i))
  }
  rows.push(wallet('0xnot-an-address', 99999))
  const ranked = rankWalletsByDayVolume(rows, 100)
  assert.equal(ranked.length, 100)
  assert.equal(ranked[0].vlm, 1000)
  assert.equal(ranked[99].vlm, 901)
  assert.equal(rankWalletsByDayVolume(rows).length, 50)
  assert.equal(parseTopWallets({}), 50)
  assert.equal(parseTopWallets({ 'top-wallets-to-check': 40 }), 40)
  assert.equal(parseTopWallets({ topWalletsToCheck: 0 }), null)
})

test('the far edge clears 80 percent of short notional from the nearest target down', () => {
  const edge = farEdgeFromLevels('short', [
    { px: 100, notionalUsd: 10 },
    { px: 90, notionalUsd: 70 },
    { px: 50, notionalUsd: 20 },
  ])
  assert.equal(edge.notionalUsd, 100)
  assert.equal(edge.farEdge, 90)
})

test('a long far edge walks up from the nearest target', () => {
  const edge = farEdgeFromLevels('long', [
    { px: 110, notionalUsd: 80 },
    { px: 140, notionalUsd: 20 },
  ])
  assert.equal(edge.farEdge, 110)
})

test('the trade desk ATR percent must be above 5', () => {
  assert.equal(deskWideStop({ invalidationOffsetMode: 'atr', invalidationOffsetPct: 5 }).skipped, true)
  assert.equal(deskWideStop({ invalidationOffsetMode: 'price', invalidationOffsetPct: 50 }).skipped, true)
  assert.equal(deskWideStop({}).skipped, true)
  assert.equal(deskWideStop({ invalidationOffsetMode: 'atr', invalidationOffsetPct: 50 }).startAtrPct, 50)
  assert.match(deskWideStop({ invalidationOffsetMode: 'atr', invalidationOffsetPct: 5 }).note, /not refreshed/)
})

test('fewer than 50 answers does not replace the previous book', () => {
  const previous = { fetchedAtMs: 1, startAtrPct: 50, answered: 80, markets: {} }
  const next = bookAfterRun(previous, { answered: 49, startAtrPct: 40, fetchedAtMs: 2, markets: {} })
  assert.equal(next.write, false)
  assert.equal(next.book, previous)
})

test('no take-profit orders still writes a fresh book', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orderbook-'))
  const bookFile = join(dir, '.counterparty-book.json')
  const wallets = []
  for (let i = 0; i < 60; i += 1) wallets.push(wallet(`0x${(i + 1).toString(16).padStart(40, 'a')}`, 1000 - i))
  const result = await refreshOrderbook({
    invalidationOffsetMode: 'atr',
    invalidationOffsetPct: 50,
    recentOrderFactor: 2,
    bookFile,
    now: () => 1_700_000_000_000,
    deadlineMs: 1_700_000_000_000 + 10_000,
    takeWeight: async () => {},
    getLeaderboard: async () => ({ leaderboardRows: wallets }),
    postInfo: async (body) => {
      if (body.type === 'clearinghouseState') return { assetPositions: [] }
      if (body.type === 'subAccounts') return null
      return []
    },
  })
  assert.equal(result.ok, true)
  assert.equal(result.wrote, true)
  const saved = JSON.parse(await readFile(bookFile, 'utf8'))
  assert.equal(saved.startAtrPct, 50)
  assert.equal(saved.answered, 50)
  assert.equal(saved.topWalletsToCheck, 50)
  assert.deepEqual(saved.markets, {})
})

test('a desk stop of 5 percent does not refresh', async () => {
  let called = false
  const result = await refreshOrderbook({
    invalidationOffsetMode: 'atr',
    invalidationOffsetPct: 5,
    bookFile: '/tmp/orderbook-should-not-write.json',
    getLeaderboard: async () => {
      called = true
      return { leaderboardRows: [] }
    },
    postInfo: async () => {
      called = true
      return null
    },
  })
  assert.equal(called, false)
  assert.equal(result.ok, true)
  assert.equal(result.wrote, false)
  assert.equal(result.skipped, true)
  assert.match(result.note, /5% of one ATR/)
  assert.match(result.note, /not refreshed/)
})

test('an idle desk note goes to Keygen and Telegram', async () => {
  const sent = []
  const reported = await reportDeskIdle({
    sendKeyGenMessage: async (message) => {
      sent.push(message)
      return { id: 'kg-1' }
    },
    sendTelegram: async (message) => {
      sent.push(message)
      return { sent: true }
    },
  }, 'The trade desk invalidation is 5% of one ATR. The order book was not refreshed.')
  assert.equal(reported.keyGenMessageId, 'kg-1')
  assert.equal(reported.telegramSent, true)
  assert.equal(sent[0].title, 'Hyperliquid order book')
  assert.match(sent[0].body, /hyperliquid-orderbook/)
  assert.equal(sent[1].text.startsWith('hyperliquid-orderbook'), true)
})

test('more than 100 positioned accounts still writes the largest take-profits', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orderbook-'))
  const bookFile = join(dir, '.counterparty-book.json')
  const wallets = []
  for (let i = 1; i <= 60; i += 1) wallets.push(wallet(`0x${i.toString(16).padStart(40, '0')}`, 1000 - i))
  const orderCalls = []
  const result = await refreshOrderbook({
    invalidationOffsetMode: 'atr',
    invalidationOffsetPct: 30,
    recentOrderFactor: 10,
    topWalletsToCheck: 60,
    bookFile,
    now: () => 1_700_000_000_000,
    deadlineMs: 1_700_000_000_000 + 10_000,
    takeWeight: async () => {},
    getLeaderboard: async () => ({ leaderboardRows: wallets }),
    postInfo: async (body) => {
      if (body.type === 'clearinghouseState') return { assetPositions: [] }
      if (body.type === 'subAccounts') {
        const master = parseInt(body.user.slice(2), 16)
        return [0, 1, 2].map((slot) => {
          const notional = master * 10 + slot
          return {
            subAccountUser: `0x${(master * 10 + slot).toString(16).padStart(40, '0')}`,
            clearinghouseState: {
              assetPositions: [{ position: { coin: 'BTC', szi: '1', entryPx: '100', positionValue: String(notional) } }],
            },
          }
        })
      }
      if (body.type === 'candleSnapshot') {
        const closeMs = lastCandleCloseMs(1_700_000_000_000, 1_800_000)
        const bars = []
        for (let i = 16; i >= 1; i -= 1) {
          bars.push({ t: closeMs - i * 1_800_000, o: '100', h: '110', l: '100', c: '100', v: '1' })
        }
        return bars
      }
      orderCalls.push(body.user)
      const id = parseInt(body.user.slice(2), 16)
      const closeMs = lastCandleCloseMs(1_700_000_000_000, 1_800_000)
      if (id !== 602) return []
      return [{ coin: 'BTC', isPositionTpsl: true, orderType: 'Take Profit Market', triggerPx: '120', sz: '1', timestamp: closeMs }]
    },
  })
  assert.equal(result.ok, true)
  assert.equal(result.wrote, true)
  assert.equal(result.orderReads, 100)
  assert.equal(result.orderReadsSkipped, 80)
  assert.equal(orderCalls.length, 100)
  assert.equal(orderCalls.includes(`0x${(602).toString(16).padStart(40, '0')}`), true)
  assert.equal(orderCalls.includes(`0x${(10).toString(16).padStart(40, '0')}`), false)
  const saved = JSON.parse(await readFile(bookFile, 'utf8'))
  assert.equal(saved.markets.BTC.longTargets.farEdge, 120)
})

test('a take profit is kept only after the candle close and within the recent-order factor', () => {
  const since = 1_700_000_000_000
  const account = (timestamp, px) => ({
    positions: [{ coin: 'BTC', side: 'long', entry: 100 }],
    orders: [{
      coin: 'BTC',
      isPositionTpsl: true,
      orderType: 'Take Profit Market',
      triggerPx: String(px),
      sz: '1',
      timestamp,
    }],
  })
  const gate = {
    sinceLastCandle: true,
    sinceMs: since,
    recentOrderFactor: 2,
    atrPct: 50,
    atrByCoin: { BTC: 10 },
    closeByCoin: { BTC: 100 },
  }
  assert.equal(assembleMarkets([account(since, 109)], gate).BTC.longTargets.farEdge, 109)
  assert.equal(assembleMarkets([account(since - 1, 109)], gate).BTC, undefined)
  assert.equal(assembleMarkets([account(since, 120)], gate).BTC, undefined)
})

test('since-last-candle is off unless the argument is set', () => {
  assert.equal(sinceLastCandleRequested(undefined), false)
  assert.equal(sinceLastCandleRequested(false), false)
  assert.equal(sinceLastCandleRequested('since-last-candle'), true)
  assert.equal(sinceLastCandleRequested('on'), true)
  assert.equal(sinceLastCandleRequested(true), true)
})

test('since-last-candle drops an older order and keeps a later one', () => {
  const since = 1_700_000_000_000
  const account = (timestamp, px) => ({
    positions: [{ coin: 'BTC', side: 'long', entry: 100 }],
    orders: [{
      coin: 'BTC',
      isPositionTpsl: true,
      orderType: 'Take Profit Market',
      triggerPx: String(px),
      sz: '1',
      timestamp,
    }],
  })
  const markets = assembleMarkets([
    account(since - 1, 109),
    account(since, 500),
  ], { sinceLastCandle: true, sinceMs: since })
  assert.equal(markets.BTC.longTargets.farEdge, 500)
  assert.equal(markets.BTC.longTargets.levels.length, 1)
})

test('an omitted recent-order-factor keeps every take-profit', () => {
  const since = 1_700_000_000_000
  const account = (timestamp, px) => ({
    positions: [{ coin: 'BTC', side: 'long', entry: 100 }],
    orders: [{
      coin: 'BTC',
      isPositionTpsl: true,
      orderType: 'Take Profit Market',
      triggerPx: String(px),
      sz: '1',
      timestamp,
    }],
  })
  const markets = assembleMarkets([
    account(since - 1, 109),
    account(since, 500),
  ], {
    sinceMs: since,
    atrPct: 30,
    atrByCoin: { BTC: 10 },
    closeByCoin: { BTC: 100 },
  })
  assert.equal(markets.BTC.longTargets.notionalUsd, 609)
  assert.equal(markets.BTC.longTargets.levels.length, 2)
})

test('a take profit on a short sub-account lands in shortTargets', () => {
  const markets = assembleMarkets([{
    positions: [{ coin: 'BTC', side: 'short', entry: 100 }],
    orders: [{
      coin: 'BTC',
      isPositionTpsl: true,
      orderType: 'Take Profit Market',
      triggerPx: '90',
      sz: '2',
      timestamp: 1,
    }],
  }], {
    sinceMs: 0,
    recentOrderFactor: 2,
    atrPct: 50,
    atrByCoin: { BTC: 10 },
    closeByCoin: { BTC: 100 },
  })
  assert.equal(markets.BTC.shortTargets.farEdge, 90)
  assert.equal(markets.BTC.shortTargets.notionalUsd, 180)
  assert.equal(markets.BTC.longTargets.farEdge, null)
})
