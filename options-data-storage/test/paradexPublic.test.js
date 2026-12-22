import assert from 'node:assert/strict'
import test from 'node:test'
import { readDeriveTicker } from '@continuumdao/quantlib'
import { mapParadexTicker, paradexTickersFor, parseParadexName } from '../extension/paradexPublic.js'

test('a Paradex name keeps currency, strike, and type', () => {
  assert.deepEqual(parseParadexName('btc-usd-1jan27-30000-c'), {
    instrumentName: 'BTC-USD-1JAN27-30000-C',
    currency: 'BTC',
    expiryToken: '1JAN27',
    strike: '30000',
    optionType: 'C',
  })
  assert.equal(parseParadexName('ETH-20261225-3000-C'), null)
})

test('a Paradex summary maps mark, implied vol, delta, and open interest', () => {
  const row = mapParadexTicker(
    {
      symbol: 'ETH-USD-15JAN27-3000-P',
      base_currency: 'ETH',
      option_type: 'PUT',
      strike_price: '3000',
      expiry_at: 1_800_000_000_000,
    },
    {
      symbol: 'ETH-USD-15JAN27-3000-P',
      bid: '12.5',
      ask: '13.1',
      mark_price: '12.8',
      mark_iv: '0.62',
      delta: '-0.41',
      underlying_price: '3450.2',
      open_interest: '18.4',
      volume_24h: '3.2',
      bid_size: '1.5',
      ask_size: '2',
      greeks: { delta: '-0.41', gamma: '0.001', vega: '1.2', theta: '-0.8', rho: '-0.3' },
    },
  )
  assert.equal(row.instrumentName, 'ETH-USD-15JAN27-3000-P')
  assert.equal(row.optionType, 'P')
  assert.equal(row.strike, '3000')
  assert.equal(row.expiry, 1_800_000_000)
  assert.equal(row.markPx, '12.8')
  assert.equal(row.indexPx, '3450.2')
  assert.equal(row.forward, '3450.2')
  assert.equal(row.greeks.iv, '0.62')
  assert.equal(row.greeks.delta, '-0.41')
  assert.equal(row.openInterest, '18.4')
  assert.equal(row.volume, '3.2')
  const stored = readDeriveTicker(row, row.expiry - 86400)
  assert.equal(stored.type, 'put')
  assert.equal(stored.iv, 0.62)
  assert.equal(stored.delta, -0.41)
  assert.equal(stored.openInterest, 18.4)
})

test('an empty Paradex bid stays empty and the book keeps only the named currency', () => {
  const row = mapParadexTicker(
    { symbol: 'BTC-USD-1JAN27-30000-C', base_currency: 'BTC', option_type: 'CALL', strike_price: '30000', expiry_at: 1_800_000_000_000 },
    { symbol: 'BTC-USD-1JAN27-30000-C', bid: '', ask: '', mark_price: '15218.7', mark_iv: '1.17', underlying_price: '45166.6' },
  )
  assert.equal(row.bidPx, null)
  assert.equal(row.askPx, null)
  assert.equal(row.markPx, '15218.7')
  const book = paradexTickersFor({
    markets: [
      { symbol: 'BTC-USD-1JAN27-30000-C', base_currency: 'BTC', option_type: 'CALL', strike_price: '30000', expiry_at: 1_800_000_000_000 },
      { symbol: 'ETH-USD-1JAN27-3000-C', base_currency: 'ETH', option_type: 'CALL', strike_price: '3000', expiry_at: 1_800_000_000_000 },
    ],
    summaries: [
      { symbol: 'BTC-USD-1JAN27-30000-C', mark_price: '1', mark_iv: '0.5', underlying_price: '45000', delta: '0.4' },
      { symbol: 'ETH-USD-1JAN27-3000-C', mark_price: '2', mark_iv: '0.6', underlying_price: '3400', delta: '0.5' },
    ],
  }, 'BTC')
  assert.equal(book.tickers.length, 1)
  assert.equal(book.tickers[0].instrumentName, 'BTC-USD-1JAN27-30000-C')
})
