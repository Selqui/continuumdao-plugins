import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { buildSnapshot, buildSpreads } from '../../lib/quantlib/index.js'
import { captureLimits, parsePruneBefore, storeOptionsData } from '../extension/capture.js'
import { databaseFile, sqliteStore } from '../extension/sqliteStore.js'
import { userFolderFromEntrypoint } from '../extension/userFolder.js'

const YEAR = 365.25 * 24 * 60 * 60
const now = 1_700_000_000
const expiry = now + Math.floor(0.4 * YEAR)

function row(strike, iv) {
  return {
    instrumentName: `ETH-20261225-${strike}-C`,
    optionType: 'C',
    strike,
    expiry,
    indexPx: 100,
    forward: 100,
    bidPx: 2,
    askPx: 2.4,
    markPx: 2.2,
    greeks: { iv, delta: 0.45, gamma: 0.02, theta: -0.01, vega: 0.15, rho: 0.03, bid_iv: iv - 0.01, ask_iv: iv + 0.01 },
  }
}

test('open interest stays on the stored ticker', async () => {
  const root = await mkdtemp(join(tmpdir(), 'options-oi-'))
  try {
    const store = sqliteStore(root)
    try {
      const snapshot = buildSnapshot({
        ts: now,
        now,
        venue: 'derive',
        underlying: 'ETH',
        rows: [{ ...row(100, 0.2), openInterest: 144.55, volume: 10 }],
      })
      await store.append(snapshot)
      const saved = await store.load({ venue: 'derive', underlying: 'ETH' })
      assert.equal(saved[0].tickers[0].openInterest, 144.55)
      assert.equal(saved[0].tickers[0].iv, 0.2)
    } finally {
      store.close()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the database file is created under data/databases', async () => {
  const root = await mkdtemp(join(tmpdir(), 'options-db-'))
  try {
    const expected = databaseFile(root)
    const store = sqliteStore(root)
    try {
      const info = await stat(expected.file)
      assert.equal(info.isFile(), true)
      assert.equal(store.file, expected.file)
    } finally {
      store.close()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the user folder is the directory that contains plugins', () => {
  const url = pathToFileURL('/tmp/wallet/plugins/options-data-storage/extension/index.js')
  assert.equal(userFolderFromEntrypoint(url), '/tmp/wallet')
  assert.throws(
    () => userFolderFromEntrypoint(pathToFileURL('/tmp/wallet/other/options-data-storage/extension/index.js')),
    /plugins\/options-data-storage/,
  )
})

test('a Derive ladder, Greeks, and spread round-trip, and a Rysk quote is stored', async () => {
  const root = await mkdtemp(join(tmpdir(), 'options-db-'))
  const store = sqliteStore(root)
  const strikes = [80, 90, 100, 110, 120]
  let deriveQuery = null
  try {
    const result = await storeOptionsData({
      now,
      store,
      taker: '0xabc',
      buildSnapshot,
      buildSpreads,
      args: {
        derive: ['eth-20261225-100-c'],
        rysk: [{ underlying: 'ETH', strike: 100, expiry, isPut: true, quantity: '1' }],
        spreads: [{
          name: 'call vertical',
          venue: 'derive',
          underlying: 'ETH',
          legs: [
            { strike: 100, expiry, type: 'call', size: 1 },
            { strike: 110, expiry, type: 'call', size: -1 },
          ],
        }],
      },
      fetchDeriveTickers: async (query) => {
        deriveQuery = query
        return { tickers: strikes.map((strike) => row(strike, 0.5)) }
      },
      fetchRyskInventory: async () => ({
        inventory: { ETH: { strikes: { 100: [expiry] }, expiries: [expiry] } },
      }),
      fetchRyskAssets: async () => ({
        assets: [{ underlying: 'ETH', symbol: 'ETH', address: '0xasset', chainId: 1, price: '100', active: true }],
      }),
      requestRyskQuote: async () => ({
        quote: { price: '3500000', validUntil: now + 60, collateralAsset: '0xusdt' },
      }),
    })

    assert.equal(deriveQuery.ladder, 'all')
    assert.equal(deriveQuery.currency, 'ETH')
    assert.equal(deriveQuery.expiryDate, '20261225')
    assert.equal(result.errors.length, 0)
    assert.equal(result.documents[0].tickerCount, 5)
    assert.equal(result.documents[0].spreadCount, 1)
    assert.equal(result.documents[1].tickerCount, 1)

    const deriveDocs = await store.load({ venue: 'derive', underlying: 'eth', from: now, to: now })
    assert.equal(deriveDocs.length, 1)
    const ticker = deriveDocs[0].tickers.find((item) => item.strike === 100)
    assert.equal(ticker.iv, 0.5)
    assert.equal(ticker.delta, 0.45)
    assert.equal(ticker.gamma, 0.02)
    assert.equal(ticker.vega, 0.15)
    assert.ok(Math.abs(ticker.bidAskWidth - 0.4) < 1e-12)
    assert.deepEqual(deriveDocs[0].requested, ['ETH-20261225-100-C'])
    assert.equal(deriveDocs[0].spreads[0].name, 'call vertical')
    assert.equal(deriveDocs[0].spreads[0].missing.length, 0)
    assert.equal(deriveDocs[0].spreads[0].netMark, 0)

    const ryskDocs = await store.load({ venue: 'rysk', underlying: 'ETH' })
    assert.equal(ryskDocs.length, 1)
    assert.equal(ryskDocs[0].spot, 100)
    assert.equal(ryskDocs[0].tickers[0].type, 'put')
    assert.equal(ryskDocs[0].tickers[0].mark, 3.5)
    assert.equal(ryskDocs[0].tickers[0].iv, null)
    assert.equal(ryskDocs[0].inventory.ETH.expiries[0], expiry)
    assert.equal(await store.load({ venue: 'derive', underlying: 'BTC' }).then((rows) => rows.length), 0)

    const quiet = await storeOptionsData({
      now,
      store,
      taker: null,
      takerError: 'no preferred KeyGen is set',
      buildSnapshot,
      buildSpreads,
      args: { rysk: [{ underlying: 'ETH', strike: 100, expiry, isPut: false, quantity: '1' }] },
      fetchDeriveTickers: async () => ({ tickers: [] }),
      fetchRyskInventory: async () => ({ inventory: { ETH: { strikes: {}, expiries: [expiry] } } }),
      fetchRyskAssets: async () => ({ assets: [] }),
      requestRyskQuote: async () => { throw new Error('quote should not be requested') },
    })
    assert.equal(quiet.documents.length, 1)
    assert.equal(quiet.documents[0].tickerCount, 0)
    assert.match(quiet.errors[0], /no preferred KeyGen/)
    const saved = await store.load({ venue: 'rysk', underlying: 'ETH' })
    assert.equal(saved.length, 2)
    assert.equal(saved[1].tickers.length, 0)
    assert.equal(saved[1].inventory.ETH.expiries[0], expiry)
  } finally {
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('a currency keeps the open book inside the default limits, and a named contract outside them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'options-db-'))
  const store = sqliteStore(root)
  const day = 24 * 60 * 60
  const near = now + 12 * 60 * 60
  const mid = now + 30 * day
  const far = now + 400 * day
  const tickerCalls = []
  let quotes = 0
  try {
    const result = await storeOptionsData({
      now,
      store,
      taker: '0xabc',
      buildSnapshot,
      buildSpreads,
      args: {
        derive: ['ETH', 'ETH-20990101-50-C'],
        rysk: ['ETH', { underlying: 'ETH', strike: 80, expiry: far, isPut: false, quantity: '1' }],
      },
      fetchDeriveExpiries: async () => ({
        instruments: [
          { instrumentName: 'ETH-20240115-100-C', expiry: near },
          { instrumentName: 'ETH-20240215-100-C', expiry: mid },
          { instrumentName: 'ETH-20990101-50-C', expiry: far },
        ],
      }),
      fetchDeriveTickers: async (query) => {
        tickerCalls.push(query.expiryDate)
        if (query.expiryDate === '20240215') {
          return {
            tickers: [
              rowAt('ETH-20240215-80-C', 80, mid, 0.01),
              rowAt('ETH-20240215-100-C', 100, mid, 0.45),
              { ...rowAt('ETH-20240215-120-C', 120, mid, null), greeks: { iv: 0.5 } },
            ],
          }
        }
        return {
          tickers: [
            rowAt('ETH-20990101-50-C', 50, far, 0.01),
            rowAt('ETH-20990101-80-C', 80, far, 0.5),
          ],
        }
      },
      fetchRyskInventory: async () => ({
        inventory: {
          ETH: { strikes: { 100: [near, mid], 80: [far] }, expiries: [near, mid, far] },
        },
      }),
      fetchRyskAssets: async () => ({
        assets: [{ underlying: 'ETH', address: '0xasset', chainId: 1, price: '100', active: true }],
      }),
      requestRyskQuote: async () => {
        quotes += 1
        return { quote: { price: '2000000', validUntil: now + 60, collateralAsset: '0xusdt' } }
      },
    })

    assert.deepEqual(result.limits, { minDelta: 0.05, maxDelta: 0.95, minDays: 1, durationDays: 179, maxDays: 180 })
    assert.deepEqual(tickerCalls.sort(), ['20240215', '20990101'])
    assert.equal(quotes, 2)
    const deriveDocs = await store.load({ venue: 'derive', underlying: 'ETH' })
    const midDoc = deriveDocs.find((doc) => doc.tickers.some((item) => item.expiry === mid))
    const farDoc = deriveDocs.find((doc) => doc.tickers.some((item) => item.expiry === far))
    assert.deepEqual(midDoc.tickers.map((item) => item.strike).sort((a, b) => a - b), [100, 120])
    assert.deepEqual(farDoc.tickers.map((item) => item.instrumentName), ['ETH-20990101-50-C'])
    assert.deepEqual(midDoc.requested, ['ETH'])
    const ryskDocs = await store.load({ venue: 'rysk', underlying: 'ETH' })
    assert.deepEqual(ryskDocs[0].inventory.ETH.expiries, [mid, far])
    assert.deepEqual(ryskDocs[0].inventory.ETH.strikes['100'], [mid])
    assert.equal(ryskDocs[0].tickers.length, 2)
    assert.equal(ryskDocs[0].tickers[0].mark, 2)
    assert.deepEqual(ryskDocs[0].requested[0], 'ETH')
  } finally {
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('underlyings defaults to Derive and stores Rysk only when it is named', async () => {
  const root = await mkdtemp(join(tmpdir(), 'options-db-'))
  const store = sqliteStore(root)
  const day = 24 * 60 * 60
  const mid = now + 30 * day
  const deriveCurrencies = []
  const ryskNames = []
  const quoteCalls = []
  const deps = {
    fetchDeriveExpiries: async ({ currency }) => {
      deriveCurrencies.push(currency)
      return { instruments: [{ instrumentName: `${currency}-20240215-100-C`, expiry: mid }] }
    },
    fetchDeriveTickers: async (query) => ({
      tickers: [rowAt(`${query.currency}-20240215-100-C`, 100, mid, 0.45)],
    }),
    fetchRyskInventory: async (underlying) => {
      ryskNames.push(underlying)
      return {
        inventory: {
          [underlying]: {
            strikes: { 80: [mid], 90: [mid], 110: [mid], 120: [mid] },
            expiries: [mid],
          },
        },
      }
    },
    fetchRyskAssets: async () => ({
      assets: [
        { underlying: 'ETH', address: '0xeth', chainId: 1, price: '100', active: true },
        { underlying: 'BTC', address: '0xbtc', chainId: 1, price: '200', active: true },
        { underlying: 'SOL', address: '0xsol', chainId: 1, price: '50', active: true },
      ],
    }),
    requestRyskQuote: async (query) => {
      quoteCalls.push(query)
      return { quote: { price: '2000000', validUntil: now + 60, collateralAsset: '0xusdt' } }
    },
  }
  try {
    const result = await storeOptionsData({
      now,
      store,
      buildSnapshot,
      buildSpreads,
      args: { underlyings: 'ETH, BTC' },
      ...deps,
    })
    assert.deepEqual(deriveCurrencies.sort(), ['BTC', 'ETH'])
    assert.deepEqual(ryskNames, [])
    assert.equal(result.documents.length, 2)
    assert.equal((await store.load({ venue: 'derive', underlying: 'ETH' }))[0].tickers[0].instrumentName, 'ETH-20240215-100-C')
    assert.equal((await store.load({ venue: 'derive', underlying: 'BTC' })).length, 1)
    assert.equal((await store.load({ venue: 'rysk', underlying: 'ETH' })).length, 0)

    deriveCurrencies.length = 0
    ryskNames.length = 0
    quoteCalls.length = 0
    const both = await storeOptionsData({
      now: now + 1,
      store,
      taker: '0xabc',
      buildSnapshot,
      buildSpreads,
      args: { underlyings: ['ETH', 'BTC'], venues: 'derive, rysk' },
      ...deps,
    })
    assert.equal(both.documents.length, 4)
    assert.equal(both.errors.length, 0)
    assert.deepEqual(ryskNames.sort(), ['BTC', 'ETH'])
    assert.equal(quoteCalls.length, 6)
    assert.equal((await store.load({ venue: 'rysk', underlying: 'ETH' }))[0].tickers.length, 4)
    assert.equal((await store.load({ venue: 'rysk', underlying: 'ETH' }))[0].spot, 100)
    assert.equal((await store.load({ venue: 'rysk', underlying: 'BTC' }))[0].spot, 200)

    deriveCurrencies.length = 0
    ryskNames.length = 0
    quoteCalls.length = 0
    await storeOptionsData({
      now: now + 2,
      store,
      taker: '0xabc',
      buildSnapshot,
      buildSpreads,
      args: { underlyings: ['SOL'], venues: 'rysk' },
      ...deps,
    })
    assert.deepEqual(deriveCurrencies, [])
    assert.deepEqual(ryskNames, ['SOL'])
    assert.equal((await store.load({ venue: 'derive', underlying: 'SOL' })).length, 0)
    assert.equal((await store.load({ venue: 'rysk', underlying: 'SOL' }))[0].spot, 50)
  } finally {
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('a Rysk token quotes the two puts below the money and the two calls above it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'options-db-'))
  const store = sqliteStore(root)
  const day = 24 * 60 * 60
  const mid = now + 30 * day
  const quotes = []
  const combo = (strike, isPut, delta) => ({
    strike,
    isPut,
    delta,
    index: 1655.1,
    expiration_timestamp: mid,
    bid: 0,
  })
  try {
    const result = await storeOptionsData({
      now,
      store,
      taker: '0xabc',
      buildSnapshot,
      buildSpreads,
      args: { rysk: ['ETH'] },
      fetchRyskInventory: async () => ({
        inventory: {
          ETH: {
            expiries: [mid],
            strikes: { [String(mid)]: [1400, 1550, 1600, 1620, 1700, 1750, 1850] },
            combinations: {
              a: combo(1400, true, -0.06),
              b: combo(1550, true, -0.21),
              c: combo(1600, true, -0.32),
              d: combo(1620, true, -0.38),
              e: combo(1700, false, 0.37),
              f: combo(1750, false, 0.24),
              g: combo(1850, false, 0.08),
            },
          },
        },
      }),
      fetchRyskAssets: async () => ({
        assets: [{ underlying: 'ETH', address: '0xeth', chainId: 1, price: '1600', active: true }],
      }),
      requestRyskQuote: async (query) => {
        quotes.push(query)
        return { quote: { price: '1000000', validUntil: now + 60, collateralAsset: '0xusdt' } }
      },
    })
    assert.equal(result.errors.length, 0)
    assert.equal(quotes.length, 4)
    assert.deepEqual(quotes.map((query) => [query.strikeUsd, query.isPut]), [
      ['1620', true],
      ['1600', true],
      ['1700', false],
      ['1750', false],
    ])
    const saved = await store.load({ venue: 'rysk', underlying: 'ETH' })
    assert.deepEqual(saved[0].inventory.ETH.strikes['1620'], [mid])
    assert.equal(saved[0].tickers.length, 4)
    assert.equal(saved[0].spot, 1600)
    assert.deepEqual(
      saved[0].tickers.map((ticker) => [ticker.strike, ticker.type, ticker.delta]),
      [
        [1620, 'put', -0.38],
        [1600, 'put', -0.32],
        [1700, 'call', 0.37],
        [1750, 'call', 0.24],
      ],
    )
  } finally {
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('the expiry window is a start plus a duration, and maxDelta is an argument', () => {
  const day = 24 * 60 * 60
  const limits = captureLimits({ expiryStartDays: 7, expiryDurationDays: 30, maxDelta: 0.4 }, now)
  assert.equal(limits.minDays, 7)
  assert.equal(limits.durationDays, 30)
  assert.equal(limits.maxDays, 37)
  assert.equal(limits.maxDelta, 0.4)
  assert.equal(limits.fromSec, now + 7 * day)
  assert.equal(limits.toSec, now + 37 * day)
  const legacy = captureLimits({ minDays: 2, maxDays: 40 }, now)
  assert.equal(legacy.minDays, 2)
  assert.equal(legacy.durationDays, 38)
  assert.equal(legacy.maxDays, 40)
})

test('pruneBefore removes older snapshots and keeps the cutoff and this run', async () => {
  const root = await mkdtemp(join(tmpdir(), 'options-db-'))
  const store = sqliteStore(root)
  const cutoff = Date.UTC(2023, 10, 14) / 1000
  const day = 24 * 60 * 60
  const mid = now + 30 * day
  try {
    await store.append({ ts: cutoff - 1, venue: 'derive', underlying: 'ETH', tickers: [{ strike: 1 }] })
    await store.append({ ts: cutoff, venue: 'rysk', underlying: 'BTC', tickers: [] })
    const pruned = await storeOptionsData({
      now,
      store,
      buildSnapshot,
      buildSpreads,
      args: { pruneBefore: '2023-11-14' },
    })
    assert.equal(parsePruneBefore('2023-11-14'), cutoff)
    assert.equal(parsePruneBefore(String(cutoff)), cutoff)
    assert.equal(parsePruneBefore('2023-11-14T00:00:00Z'), cutoff)
    assert.equal(pruned.pruned, 1)
    assert.equal(pruned.pruneBefore, cutoff)
    assert.equal(pruned.documents.length, 0)
    assert.equal((await store.load({ venue: 'derive', underlying: 'ETH' })).length, 0)
    assert.equal((await store.load({ venue: 'rysk', underlying: 'BTC' })).length, 1)

    const stored = await storeOptionsData({
      now,
      store,
      buildSnapshot,
      buildSpreads,
      args: { pruneBefore: now + 10, underlyings: ['ETH'] },
      fetchDeriveExpiries: async () => ({ instruments: [{ instrumentName: 'ETH-20240215-100-C', expiry: mid }] }),
      fetchDeriveTickers: async () => ({ tickers: [rowAt('ETH-20240215-100-C', 100, mid, 0.45)] }),
      fetchRyskInventory: async () => { throw new Error('Derive only') },
      fetchRyskAssets: async () => ({ assets: [] }),
      requestRyskQuote: async () => { throw new Error('no quote') },
    })
    assert.equal(stored.pruned, 1)
    assert.equal(stored.documents.length, 1)
    assert.equal((await store.load({ venue: 'rysk', underlying: 'BTC' })).length, 0)
    assert.equal((await store.load({ venue: 'derive', underlying: 'ETH' })).length, 1)

    await assert.rejects(() => storeOptionsData({
      now,
      store,
      buildSnapshot,
      buildSpreads,
      args: { pruneBefore: 'yesterday' },
    }), /pruneBefore/)
    assert.equal((await store.load({ venue: 'derive', underlying: 'ETH' })).length, 1)
  } finally {
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('Paradex BTC and ETH keep the open book, and a named contract outside the window stays', async () => {
  const root = await mkdtemp(join(tmpdir(), 'options-paradex-'))
  const store = sqliteStore(root)
  const day = 24 * 60 * 60
  const mid = now + 30 * day
  const far = now + 400 * day
  const near = now + 12 * 60 * 60
  try {
    const result = await storeOptionsData({
      now,
      store,
      buildSnapshot,
      buildSpreads,
      args: { venues: 'paradex', paradex: ['BTC', 'ETH', 'BTC-USD-1JAN28-20000-C'] },
      fetchParadexTickers: async ({ currency }) => {
        if (currency === 'BTC') {
          return {
            tickers: [
              paradexRow('BTC-USD-15JAN27-40000-C', 40000, near, 0.4),
              paradexRow('BTC-USD-15FEB27-40000-C', 40000, mid, 0.42),
              paradexRow('BTC-USD-15FEB27-20000-C', 20000, mid, 0.99),
              paradexRow('BTC-USD-1JAN28-20000-C', 20000, far, 0.01),
            ],
          }
        }
        return {
          tickers: [
            paradexRow('ETH-USD-15FEB27-3000-P', 3000, mid, -0.38, 'P'),
          ],
        }
      },
    })
    assert.equal(result.errors.length, 0)
    assert.equal(result.documents.length, 2)
    const btc = (await store.load({ venue: 'paradex', underlying: 'BTC' }))[0]
    assert.deepEqual(btc.tickers.map((item) => item.instrumentName).sort(), [
      'BTC-USD-15FEB27-40000-C',
      'BTC-USD-1JAN28-20000-C',
    ])
    assert.equal(btc.tickers.find((item) => item.instrumentName === 'BTC-USD-15FEB27-40000-C').iv, 0.55)
    assert.equal(btc.tickers.find((item) => item.instrumentName === 'BTC-USD-15FEB27-40000-C').delta, 0.42)
    const eth = (await store.load({ venue: 'paradex', underlying: 'ETH' }))[0]
    assert.equal(eth.tickers[0].type, 'put')
    assert.equal((await store.load({ venue: 'derive', underlying: 'BTC' })).length, 0)
  } finally {
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})

function paradexRow(name, strike, expirySec, delta, optionType = 'C') {
  return {
    instrumentName: name,
    optionType,
    strike,
    expiry: expirySec,
    indexPx: 100,
    forward: 100,
    bidPx: 2,
    askPx: 2.4,
    markPx: 2.2,
    greeks: { iv: 0.55, delta, gamma: 0.01, vega: 0.2, theta: -0.01, rho: 0.02 },
    openInterest: 4,
    volume: 1,
  }
}

function rowAt(name, strike, expirySec, delta) {
  return {
    instrumentName: name,
    optionType: 'C',
    strike,
    expiry: expirySec,
    indexPx: 100,
    bidPx: 2,
    askPx: 2.4,
    markPx: 2.2,
    greeks: delta == null ? null : { iv: 0.5, delta },
  }
}
