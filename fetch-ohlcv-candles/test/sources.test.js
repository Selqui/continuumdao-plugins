import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { expandOhlcvSources, planOhlcvSources } from '../extension/sources.js'

const yamlPath = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'skills',
  'fetch-ohlcv-candles',
  'ohlcv-sources.yaml',
)

test('two Hyperliquid markets expand to one series per interval', () => {
  const series = expandOhlcvSources(`
sources:
  hyperliquid:
    maxCandles: 3000
    maxLookbackDays: 3001
    intervals: [15m, 1h]
    markets:
      - coin: ETH
      - coin: BTC
`)
  assert.equal(series.length, 4)
  assert.deepEqual(
    series.map((row) => `${row.market} ${row.interval}`),
    ['ETH 15m', 'ETH 1h', 'BTC 15m', 'BTC 1h'],
  )
  assert.equal(series[0].coin, 'ETH')
  assert.equal(series[0].chainId, 999)
  assert.equal(series[0].intervalMs, 900_000)
})

test('the shipped YAML expands Derive perps and Arcus markets', () => {
  const series = expandOhlcvSources(readFileSync(yamlPath, 'utf8'))
  const hyperliquid = series.filter((row) => row.source === 'hyperliquid')
  const derive = series.filter((row) => row.source === 'derive')
  const paradex = series.filter((row) => row.source === 'paradex')
  const arcus = series.filter((row) => row.source === 'arcus')
  const gmx = series.filter((row) => row.source === 'gmx')
  const theGraph = series.filter((row) => row.source === 'the-graph')
  assert.equal(hyperliquid.length, 2 * 8)
  assert.equal(derive.length, 2 * 6)
  assert.equal(paradex.length, 2 * 6)
  assert.equal(arcus.length, 2 * 7)
  assert.equal(gmx.length, 2 * 5)
  assert.equal(theGraph.length, 2 * 8)
  assert.deepEqual(planOhlcvSources(readFileSync(yamlPath, 'utf8')).disabled, [])
  assert.equal(derive[0].market, 'perp:ETH-PERP')
  assert.equal(derive[0].venueMarket, 'ETH-PERP')
  assert.equal(derive[0].maxLookbackDays, 3001)
  assert.equal(derive[0].maxCandles, 3000)
  assert.equal(hyperliquid[0].maxCandles, 3000)
  assert.equal(hyperliquid[0].maxLookbackDays, 3001)
  assert.equal(derive.some((row) => row.market === 'perp:BTC-PERP'), true)
  assert.equal(paradex[0].market, 'perp:ETH-USD-PERP')
  assert.equal(paradex[0].venueMarket, 'ETH-USD-PERP')
  assert.equal(paradex[0].chainId, 1)
  assert.equal(paradex.some((row) => row.market === 'perp:BTC-USD-PERP'), true)
  assert.equal(arcus[0].market, 'perp:ETH-USD')
  assert.equal(arcus.some((row) => row.market === 'perp:BTC-USD'), true)
  assert.equal(arcus[0].maxLookbackDays, null)
  assert.equal(arcus[0].maxCandles, 1500)
  assert.equal(arcus[0].pauseSeconds, 1)
  assert.equal(hyperliquid[0].pauseSeconds, 0)
  assert.equal(gmx[0].market, 'ETH/USD [ETH-USDC]')
  assert.equal(gmx.some((row) => row.market === 'BTC/USD [WBTC.b-USDC]'), true)
  assert.equal(gmx[0].chainId, 42161)
  assert.equal(gmx[0].maxCandles, 500)
  assert.equal(gmx[0].maxLookbackDays, 5)
  assert.equal(theGraph[0].market, 'preset:eth-usdc-0-3')
  assert.equal(theGraph[0].venueMarket, 'eth-usdc-0-3')
  assert.equal(theGraph[0].chainId, 1)
  assert.equal(theGraph[0].maxLookbackDays, 3001)
  assert.equal(theGraph[0].maxCandles, 3000)
  assert.equal(theGraph.some((row) => row.market === 'preset:eth-wbtc-0-3'), true)
})

test('a Hyperliquid builder coin is stored and fetched as the full name', () => {
  const series = expandOhlcvSources(`
sources:
  hyperliquid:
    intervals: [1h]
    markets:
      - coin: xyz:NVDA
      - coin: NVDA
        dex: xyz
`)
  assert.deepEqual(
    series.map((row) => row.coin),
    ['xyz:NVDA', 'xyz:NVDA'],
  )
  assert.deepEqual(
    series.map((row) => row.market),
    ['xyz:NVDA', 'xyz:NVDA'],
  )
})

test('pauseSeconds must be a non-negative number', () => {
  assert.throws(
    () =>
      expandOhlcvSources(`
sources:
  arcus:
    pauseSeconds: -1
    intervals: [1h]
    markets:
      - coin: ETH
`),
    /pauseSeconds/,
  )
})

test('enabled false skips that source', () => {
  const plan = planOhlcvSources(`
sources:
  gmx:
    enabled: false
    intervals: [1h]
    markets:
      - symbol: ETH/USD [ETH-USDC]
  the-graph:
    enabled: true
    intervals: [1h]
    markets:
      - poolPreset: eth-usdc-0-3
`)
  assert.deepEqual(plan.disabled, ['gmx'])
  assert.equal(plan.series.length, 1)
  assert.equal(plan.series[0].source, 'the-graph')
  assert.equal(plan.series[0].market, 'preset:eth-usdc-0-3')
})
