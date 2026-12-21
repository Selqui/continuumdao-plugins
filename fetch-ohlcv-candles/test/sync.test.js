import assert from 'node:assert/strict'
import test from 'node:test'
import { runOhlcvSync } from '../extension/sync.js'

function fakeHl() {
  const calls = []
  return {
    calls,
    async ensureOhlcvCandleDatabase() {},
    async syncOhlcvSeries(args) {
      calls.push(args.series.source + ' ' + args.series.market + ' ' + args.series.interval)
      await args.liveFetch({ startTimeMs: 1, endTimeMs: 2 })
      return { pages: 1, gaps: [] }
    },
    async hyperliquidFetchOhlcvCandlesFromVenue() {
      return [{ timestampMs: 1, open: '1', high: '1', low: '1', close: '1', volume: '0' }]
    },
  }
}

const yaml = `
sources:
  the-graph:
    intervals: [1h, 4h]
    markets:
      - poolPreset: eth-usdc-0-3
  hyperliquid:
    intervals: [1h]
    markets:
      - coin: ETH
`

test('a source-wide failure is reported once and the other sources still sync', async () => {
  const hl = fakeHl()
  let graphCalls = 0
  const result = await runOhlcvSync({
    hl,
    derive: {},
    paradex: {},
    arcus: {},
    gmx: {},
    uniswap: {
      async uniswapV4FetchOhlcvCandlesFromVenue() {
        graphCalls += 1
        throw new Error('The Graph rate limit or auth issue — Set THE_GRAPH_API_KEY')
      },
    },
    yamlText: yaml,
  })
  assert.equal(graphCalls, 1)
  assert.equal(result.failures.length, 1)
  assert.equal(result.failures[0].source, 'the-graph')
  assert.equal(result.failures[0].series.length, 2)
  assert.ok(result.failures[0].reason.includes('THE_GRAPH_API_KEY'))
  assert.equal(
    result.results.some((row) => row.series.startsWith('hyperliquid') && row.ok),
    true,
  )
  assert.ok(hl.calls.some((row) => row.startsWith('hyperliquid')))
})

test('one market failure does not skip the next market on that source', async () => {
  const hl = fakeHl()
  const result = await runOhlcvSync({
    hl,
    derive: {},
    paradex: {},
    arcus: {},
    gmx: {
      async gmxFetchOhlcvCandlesFromVenue(args) {
        if (args.symbol.includes('ETH')) throw new Error('Unknown GMX market symbol')
        return []
      },
    },
    uniswap: {},
    yamlText: `
sources:
  gmx:
    intervals: [1h]
    markets:
      - symbol: ETH/USD [ETH-USDC]
      - symbol: BTC/USD [WBTC.b-USDC]
`,
  })
  assert.equal(result.failures.length, 1)
  assert.equal(result.failures[0].series.length, 1)
  assert.equal(
    result.results.filter((row) => row.ok).length,
    1,
  )
  assert.ok(hl.calls.some((row) => row.includes('BTC/USD')))
})

test('YAML limits are passed on the sync call, which the host can await', async () => {
  const hl = fakeHl()
  const seen = []
  hl.syncOhlcvSeries = async (args) => {
    seen.push({ maxCandles: args.maxCandles, maxLookbackDays: args.maxLookbackDays })
    return { pages: 0, gaps: [] }
  }
  const result = await runOhlcvSync({
    hl,
    derive: {},
    paradex: {},
    arcus: {},
    gmx: {},
    uniswap: {},
    yamlText: `
sources:
  hyperliquid:
    maxCandles: 50
    maxLookbackDays: 3
    intervals: [1h]
    markets:
      - coin: ETH
`,
  })
  assert.equal(result.failures.length, 0)
  assert.deepEqual(seen, [{ maxCandles: 50, maxLookbackDays: 3 }])
})

test('pauseSeconds waits between venue requests and leaves other sources immediate', async () => {
  const hl = fakeHl()
  hl.syncOhlcvSeries = async (args) => {
    await args.liveFetch({ startTimeMs: 1, endTimeMs: 2 })
    await args.liveFetch({ startTimeMs: 2, endTimeMs: 3 })
    return { pages: 2, gaps: [] }
  }
  const waits = []
  await runOhlcvSync({
    hl,
    derive: {},
    paradex: {},
    arcus: {
      async arcusFetchOhlcvCandlesFromVenue() {
        return []
      },
    },
    gmx: {},
    uniswap: {},
    sleep: async (ms) => {
      waits.push(ms)
    },
    yamlText: `
sources:
  arcus:
    pauseSeconds: 1
    intervals: [1h, 4h]
    markets:
      - coin: ETH
  hyperliquid:
    intervals: [1h]
    markets:
      - coin: ETH
`,
  })
  assert.deepEqual(waits, [1000, 1000, 1000])
})

test('a long gap list is summarized so the tool result stays small', async () => {
  const hl = fakeHl()
  const gaps = Array.from({ length: 500 }, (_, i) => ({
    startTimeMs: i,
    endTimeMs: i + 1,
    missingBars: i === 10 ? 900 : 1,
    fillable: true,
    nextFetch: null,
  }))
  hl.syncOhlcvSeries = async () => ({ pages: 1, gaps })
  const result = await runOhlcvSync({
    hl,
    derive: {},
    paradex: {},
    arcus: {},
    gmx: {},
    uniswap: {},
    yamlText: `
sources:
  hyperliquid:
    intervals: [1h, 4h]
    markets:
      - coin: ETH
      - coin: BTC
`,
  })
  assert.equal(result.gaps.length, 4)
  assert.equal(result.gapsOmitted, 0)
  assert.equal(result.results[0].gaps.count, 500)
  assert.equal(result.results[0].gaps.largest.missingBars, 900)
  assert.ok(JSON.stringify(result).length < 8000)
})
