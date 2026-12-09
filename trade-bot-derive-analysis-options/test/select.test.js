import assert from 'node:assert/strict'
import test from 'node:test'
import { blackScholesMerton, yearFraction } from '@continuumdao/quantlib'
import { walkBacktest } from '../extension/backtest.js'
import { packageCoverageFees } from '../extension/price.js'
import {
  bookEntries,
  calendarExit,
  exitPrice,
  hedgeAttach,
  hedgeBar,
  hedgeFromQty,
  flatThroughOpen,
  perpStop,
  stoppedHedge,
  managementBars,
  hedgeCoinSize,
  takerFeePerUnit,
  intrinsicValue,
  entrySlot,
  episodeKey,
  parseUnderlyings,
  accountBook,
  accountExposureBlock,
  unexplainedOptions,
  legsToClose,
  legsToOpen,
  positionConflict,
  sameDirectionLevels,
  legsArePriced,
  spreadIsPriced,
  snapshotAt,
  optionTargetPrice,
  parseModel,
  underlyingExit,
  parseTargetRangePercent,
  registrationStep,
  routeStructure,
  selectLegs,
  sizeContracts,
  spanCoversBuyWindow,
  snapshotSpan,
} from '../extension/select.js'
import { tryOpen } from '../extension/backtest.js'

const expiry = Date.UTC(2026, 0, 20, 8) / 1000
const now = Date.UTC(2026, 0, 10, 12) / 1000

function contract(type, strike, extra) {
  return {
    instrumentName: `ETH-20260120-${strike}-${type === 'call' ? 'C' : 'P'}`,
    type,
    strike,
    expiry,
    bid: 1,
    ask: 1,
    modelPrice: 1,
    side: 'inside',
    delta: type === 'call' ? 0.4 : -0.4,
    ...extra,
  }
}

function chain() {
  return [
    contract('call', 105, { ask: 2, modelPrice: 3, side: 'cheap', delta: 0.45 }),
    contract('call', 110, { bid: 1, ask: 1.2, modelPrice: 1, side: 'inside', delta: 0.3 }),
    contract('call', 120, { bid: 0.4, ask: 0.5, modelPrice: 0.4, side: 'inside', delta: 0.15 }),
    contract('put', 95, { ask: 2, modelPrice: 3, side: 'cheap', delta: -0.45 }),
    contract('put', 90, { bid: 1, ask: 1.2, modelPrice: 1, side: 'inside', delta: -0.3 }),
    contract('put', 80, { bid: 0.4, ask: 0.5, modelPrice: 0.4, side: 'inside', delta: -0.12 }),
    contract('call', 100, { ask: 4, modelPrice: 5, side: 'cheap', delta: 0.5 }),
    contract('put', 100, { ask: 4, modelPrice: 5, side: 'cheap', delta: -0.5 }),
  ]
}

test('target-range-percent defaults to the full target and accepts a percent sign', () => {
  assert.equal(parseTargetRangePercent().percent, 100)
  assert.equal(parseTargetRangePercent('50%').percent, 50)
  assert.equal(parseTargetRangePercent('50').percent, 50)
  assert.ok(parseTargetRangePercent('-5').error)
  assert.equal(optionTargetPrice(100, 120, 100), 120)
  assert.equal(optionTargetPrice(100, 120, 50), 110)
  assert.equal(optionTargetPrice(100, 80, 50), 90)
})

test('the spread closes at the target-range price before the analysis target', () => {
  const bar = { open: 100, high: 116, low: 99, close: 115 }
  const reached = underlyingExit({ side: 'long', target: 120, optionTarget: 116, invalidation: 90 }, bar)
  assert.equal(reached, 'target')
  const short = underlyingExit({ side: 'long', target: 120, optionTarget: 116, invalidation: 90 }, { open: 100, high: 115, low: 99, close: 114 })
  assert.equal(short, null)
})

test('parseModel defaults to Black-Scholes', () => {
  assert.equal(parseModel().model, 'black-scholes')
  assert.equal(parseModel('Heston').model, 'heston')
  assert.equal(parseModel('Binomial').model, 'binomial')
  assert.ok(parseModel('svi').error)
})

test('bull call steps to the next strike when the target maps onto the long strike', () => {
  const picked = selectLegs({ structure: 'bull-call', expiry, target: 105 }, chain(), 100)
  assert.deepEqual(picked.legs.map((leg) => leg.strike), [105, 110])
  assert.equal(picked.legs[0].action, 'buy')
  assert.equal(picked.legs[1].action, 'sell')
})

test('bear put sells a lower strike than the long put', () => {
  const picked = selectLegs({ structure: 'bear-put', expiry, target: 88 }, chain(), 100)
  assert.deepEqual(picked.legs.map((leg) => leg.strike), [95, 90])
})

test('a missing target is a long call and a non-chart type never builds a condor', () => {
  const missing = routeStructure({
    analysisType: 'candlestick_patterns',
    analysis: {},
    idea: { status: 'clear', side: 'long', entry: { price: 100 }, invalidation: { price: 90 } },
    spot: 100,
  })
  assert.equal(missing.structure, 'long-call')
  assert.equal(missing.entry, 100)
  assert.equal(missing.invalidation, 90)
  assert.equal(missing.target, null)
  const trend = routeStructure({
    analysisType: 'supertrend',
    analysis: { patternName: 'channel' },
    idea: { status: 'clear', side: 'long', entry: { price: 100 }, target: { price: 120 }, invalidation: { price: 90 } },
    spot: 108,
  })
  assert.equal(trend.structure, 'bull-call')
  assert.equal(trend.entry, 100)
})

test('the long strike uses the idea entry and a target on the wrong side is left off', () => {
  const route = routeStructure({
    analysisType: 'chart_patterns',
    analysis: {},
    idea: { status: 'clear', side: 'long', entry: { price: 99 }, target: { price: 80 }, invalidation: { price: 90 } },
    spot: 110,
  })
  assert.equal(route.structure, 'long-call')
  assert.equal(route.target, null)
  assert.equal(route.invalidation, 90)
  const picked = selectLegs({ structure: 'long-call', expiry, entry: 99 }, chain(), 99)
  assert.deepEqual(picked.legs.map((leg) => [leg.action, leg.type, leg.strike]), [['buy', 'call', 100]])
  const opened = tryOpen({
    route: { structure: 'bull-call', side: 'long', entry: 99, target: 120, invalidation: 90 },
    snapshot: { ts: now, tickers: chain() },
    pricedRows: chain(),
    spot: 110,
    nowSec: now,
    model: 'black-scholes',
    percent: 50,
    collateral: 1000,
    underlying: 'ETH',
    buyDeltaDays: 10,
  })
  assert.deepEqual(opened.legs.map((leg) => leg.strike), [100, 120])
  assert.equal(opened.optionTarget, 120)
  assert.equal(opened.entry, 99)
})

test('chart channel and symmetrical triangle route to condor and straddle', () => {
  const condor = routeStructure({
    analysisType: 'chart_patterns',
    analysis: {
      patternName: 'channel up',
      keyLevels: [{ price: 90 }, { price: 110 }],
    },
    idea: {},
    spot: 100,
  })
  assert.equal(condor.structure, 'iron-condor')
  assert.equal(condor.phase, 'inside')
  const broken = routeStructure({
    analysisType: 'chart_patterns',
    analysis: {
      patternName: 'channel up',
      keyLevels: [{ price: 90 }, { price: 110 }],
    },
    idea: { status: 'clear', side: 'long', target: { price: 130 }, invalidation: { price: 108 } },
    spot: 115,
  })
  assert.equal(broken.structure, 'bull-call')
  assert.equal(broken.phase, 'breakout')
  const triangle = routeStructure({
    analysisType: 'chart_patterns',
    analysis: { chartPatternTradeSetup: { patternId: 'symmetrical_triangle', patternName: 'Symmetrical triangle' } },
    idea: {},
    spot: 100,
  })
  assert.equal(triangle.structure, 'straddle')
  assert.equal(triangle.phase, 'inside')
  const brokenTriangle = routeStructure({
    analysisType: 'chart_patterns',
    analysis: {
      chartPatternTradeSetup: {
        patternId: 'symmetrical_triangle',
        patternName: 'Symmetrical triangle',
        entryPhase: 'post_breakout_immediate',
        status: 'clear',
        side: 'short',
        targetPrice: 80,
        invalidationPrice: 105,
      },
    },
    idea: {},
    spot: 95,
  })
  assert.equal(brokenTriangle.structure, 'bear-put')
  assert.equal(brokenTriangle.phase, 'breakout')
})

test('a rich call refuses the pair', () => {
  const legs = [
    contract('call', 105, { action: 'buy', ask: 4, modelPrice: 3, side: 'rich' }),
    contract('call', 110, { action: 'sell', bid: 1, modelPrice: 1, side: 'inside' }),
  ]
  const result = legsArePriced(legs)
  assert.equal(result.ok, false)
  assert.match(result.reason, /rich/)
})

test('a spread may pay the ask when the package is not rich', () => {
  const allowed = spreadIsPriced([
    contract('call', 1350, { action: 'buy', bid: 65.3, ask: 68.4, modelPrice: 64.96 }),
    contract('call', 1400, { action: 'sell', bid: 43.6, ask: 46.4, modelPrice: 43.87 }),
  ])
  assert.equal(allowed.ok, true)
  const rich = spreadIsPriced([
    contract('call', 1350, { action: 'buy', bid: 70, ask: 72, modelPrice: 65 }),
    contract('call', 1400, { action: 'sell', bid: 40, ask: 42, modelPrice: 50 }),
  ])
  assert.equal(rich.ok, false)
  assert.match(rich.reason, /rich/)
})

test('snapshots that share a timestamp are one book', () => {
  const book = snapshotAt([
    { ts: 20, tickers: [{ instrumentName: 'ETH-20261211-1400-C', expiry: 20 }] },
    { ts: 20, tickers: [{ instrumentName: 'ETH-20261207-1400-C', expiry: 10 }] },
    { ts: 30, tickers: [{ instrumentName: 'ETH-LATER', expiry: 30 }] },
  ], 20)
  assert.deepEqual(book.tickers.map((row) => row.instrumentName), ['ETH-20261211-1400-C', 'ETH-20261207-1400-C'])
})

test('competition drops a leg outside absolute delta 0.10 to 0.60', () => {
  const rows = chain().map((row) => (row.strike === 120 ? { ...row, delta: 0.05 } : row))
  const snapshot = { ts: now, tickers: rows }
  const route = {
    structure: 'bull-call',
    side: 'long',
    target: 120,
    invalidation: 90,
    pattern: null,
  }
  const opened = tryOpen({
    route,
    snapshot,
    pricedRows: rows,
    spot: 100,
    nowSec: now,
    model: 'black-scholes',
    competition: true,
    percent: 50,
    collateral: 1000,
    underlying: 'ETH',
    buyDeltaDays: 10,
  })
  assert.deepEqual(opened.legs.map((leg) => leg.strike), [105, 110])
})

test('collateral that cannot buy one contract does not trade', () => {
  const sized = sizeContracts({
    structure: 'bull-call',
    legs: [
      { action: 'buy', type: 'call', strike: 105, ask: 10, bid: 9 },
      { action: 'sell', type: 'call', strike: 110, ask: 2, bid: 1 },
    ],
    percent: 50,
    collateral: 10,
  })
  assert.equal(sized.qty, 0)
})

test('straddle shares a strike and a refused straddle becomes a strangle', () => {
  const straddle = selectLegs({ structure: 'straddle', expiry }, chain(), 100)
  assert.equal(straddle.legs[0].strike, straddle.legs[1].strike)
  assert.notEqual(straddle.legs[0].type, straddle.legs[1].type)
  const richAtm = chain().map((row) => (row.strike === 100 ? { ...row, side: 'rich', bid: 6, ask: 9, modelPrice: 4 } : row))
  const opened = tryOpen({
    route: { structure: 'straddle', side: 'neutral', allowStrangle: true, pattern: 'symmetrical triangle' },
    snapshot: { ts: now, tickers: richAtm },
    pricedRows: richAtm,
    spot: 100,
    nowSec: now,
    model: 'black-scholes',
    competition: false,
    percent: 50,
    collateral: 1000,
    underlying: 'ETH',
    buyDeltaDays: 10,
  })
  assert.equal(opened.structure, 'strangle')
  assert.notEqual(opened.legs[0].strike, opened.legs[1].strike)
})

test('sell day waits for a favourable quote and does not force the next day', () => {
  const openedAtSec = Date.UTC(2026, 0, 10) / 1000
  const position = { openedAtSec, sellDeltaDays: 2 }
  assert.equal(calendarExit(position, openedAtSec + 2 * 86400, false), null)
  assert.equal(calendarExit(position, openedAtSec + 2 * 86400, true), 'sell-delta')
  assert.equal(calendarExit(position, openedAtSec + 3 * 86400, false), null)
})

test('a package can be a fraction of an ETH contract', () => {
  const sized = sizeContracts({
    structure: 'long-call',
    legs: [{ action: 'buy', type: 'call', strike: 105, ask: 10, bid: 9 }],
    percent: 50,
    collateral: 30,
    currency: 'ETH',
  })
  assert.equal(sized.qty, 1.5)
})

test('the directional hedge covers option and perpetual taker fees', () => {
  const long = { action: 'buy', type: 'call', strike: 105, ask: 8, bid: 7, takerFeeRate: 0.001, baseFee: 0, markPriceFeeRateCap: 0 }
  const short = { action: 'sell', type: 'call', strike: 110, ask: 4, bid: 3, takerFeeRate: 0.001, baseFee: 0, markPriceFeeRateCap: 0 }
  const perp = { takerFeeRate: 0.0005, baseFee: 0, markPriceFeeRateCap: 0 }
  const openFees = packageCoverageFees({
    legs: [long, short],
    perp,
    spot: 100,
    invalidation: 90,
    nowSec: now,
    includeOpen: true,
  })
  const reopenFees = packageCoverageFees({
    legs: [long, short],
    perp,
    spot: 100,
    invalidation: 90,
    nowSec: now,
    includeOpen: false,
  })
  assert.ok(openFees.optionFeePerContract > reopenFees.optionFeePerContract)
  assert.equal(Number(openFees.perpFeePerCoin.toFixed(6)), 0.095)
  const attach = hedgeAttach({
    structure: 'bull-call',
    side: 'long',
    legs: [long],
    spot: 100,
    invalidation: 90,
    lossPerContract: 4,
    currency: 'ETH',
    ...openFees,
  })
  const hedge = hedgeFromQty(attach, 1, 'ETH', 100)
  const covered = hedge.size * attach.distance - hedge.size * openFees.perpFeePerCoin
  assert.ok(covered + 1e-8 >= 4 + openFees.optionFeePerContract)
  const capped = takerFeePerUnit(
    { takerFeeRate: 0.0003, baseFee: 0.5, markPriceFeeRateCap: 0.125 },
    1700,
    1,
  )
  assert.equal(capped, 0.625)
  const blocked = hedgeAttach({
    structure: 'long-call',
    side: 'long',
    legs: [long],
    spot: 100,
    invalidation: 99,
    lossPerContract: 4,
    currency: 'ETH',
    perpFeePerCoin: 2,
  })
  assert.equal(blocked.reason, 'The perpetual fees are larger than the move to the invalidation.')
  assert.equal(hedgeCoinSize({ lossPerContract: 4, contracts: 2, distance: 10 }), 0.8)
})

test('the directional hedge flattens through the long strike and reopens through the entry', () => {
  const open = {
    structure: 'bull-call',
    side: 'long',
    entry: 100,
    legs: [{ action: 'buy', type: 'call', strike: 105 }],
    hedge: { size: 1, suspended: false },
  }
  assert.equal(hedgeBar(open, { close: 104 }), null)
  assert.equal(hedgeBar(open, { close: 106 }).action, 'suspend')
  open.hedge.suspended = true
  open.hedge.size = 0
  assert.equal(hedgeBar(open, { close: 106 }), null)
  assert.equal(hedgeBar(open, { close: 99 }).action, 'reopen')
})

test('a forming 30-minute candle is read again after it closes', () => {
  const period = 30 * 60
  const closed = { timestampMs: 1_000 * 1000, high: 10, low: 9, close: 9.5 }
  const forming = { timestampMs: 2_800 * 1000, high: 12, low: 9, close: 11 }
  const during = 2_800 + 600
  const first = managementBars([closed, forming], null, period, during)
  assert.deepEqual(first.map((bar) => bar.timestampMs), [closed.timestampMs])
  const cursor = closed.timestampMs / 1000
  assert.deepEqual(managementBars([closed, forming], cursor, period, during), [])
  const after = managementBars([closed, forming], cursor, period, 2_800 + period)
  assert.deepEqual(after.map((bar) => bar.timestampMs), [forming.timestampMs])
})

test('a put already through the strike leaves the hedge off', () => {
  const attach = hedgeAttach({
    structure: 'long-put',
    side: 'short',
    legs: [{ action: 'buy', type: 'put', strike: 1450 }],
    spot: 1437,
    invalidation: 1459,
    lossPerContract: 20,
    currency: 'ETH',
    optionFeePerContract: 1,
    perpFeePerCoin: 0.5,
  })
  assert.equal(attach.suspended, true)
  const hedge = hedgeFromQty(attach, 2.11, 'ETH', 1437)
  assert.equal(hedge.size, 0)
  assert.equal(hedge.suspended, true)
  const open = {
    structure: 'long-put',
    side: 'short',
    entry: 1457,
    legs: [{ action: 'buy', type: 'put', strike: 1450 }],
    hedge: { side: 'long', size: 1, suspended: false },
  }
  assert.equal(hedgeBar(open, { close: 1440 }).action, 'suspend')
  assert.equal(flatThroughOpen({ ...open, hedge: { side: 'long', size: 0, suspended: true } }, 1437), false)
  assert.equal(perpStop('buy', 1460, 1450), 1450)
  assert.equal(perpStop('buy', 1440, 1450), null)
  assert.equal(stoppedHedge(open, 0, 1437), true)
  assert.equal(stoppedHedge(open, 1, 1437), false)
})

test('a long leg with no bid is held when the last bid is below intrinsic', () => {
  const held = exitPrice({ action: 'buy', type: 'call', strike: 100, bid: 0, lastBid: 1 }, 120)
  assert.equal(held.held, true)
  const sold = exitPrice({ action: 'buy', type: 'call', strike: 100, bid: 0, lastBid: 25 }, 120)
  assert.equal(sold.price, 25)
  assert.equal(intrinsicValue('call', 100, 120), 20)
})

test('a backtest refuses a tape shorter than buy-delta-days', async () => {
  const span = snapshotSpan([{ ts: 1_000 }, { ts: 1_000 + 86400 }])
  assert.equal(spanCoversBuyWindow(span, 3), false)
  const refused = await walkBacktest({
    snapshots: [{ ts: 1_000, tickers: [] }, { ts: 1_000 + 86400, tickers: [] }],
    candles: [],
    buyDeltaDays: 3,
    sellDeltaDays: 1,
    percent: 50,
    model: 'black-scholes',
    analysisType: 'supertrend',
    underlying: 'ETH',
    analysisAt() { return { analysis: {}, idea: null } },
  })
  assert.match(refused.error, /3 days/)
})

test('an iron condor uses four different strikes', () => {
  const picked = selectLegs({
    structure: 'iron-condor',
    expiry,
    rangeLow: 90,
    rangeHigh: 110,
  }, chain(), 100)
  assert.deepEqual(picked.legs.map((leg) => leg.strike), [80, 90, 110, 120])
})

test('a long pattern opens once and the ledger names the spread, the options, and the balance', async () => {
  const day = Date.UTC(2026, 0, 10) / 1000
  function tapeRow(type, strike, ts, quote) {
    const time = yearFraction(ts, expiry)
    const model = blackScholesMerton({ type, spot: 100, strike, vol: 0.2, time, rate: 0, dividend: 0 }).price
    return {
      instrumentName: `ETH-20260120-${strike}-${type === 'call' ? 'C' : 'P'}`,
      type,
      strike,
      expiry,
      index: 100,
      forward: 100,
      iv: 0.2,
      mark: model,
      delta: type === 'call' ? 0.4 : -0.4,
      bid: quote === 'entry' ? (strike === 105 ? model * 0.8 : model) : (strike === 105 ? model + 1 : model * 0.5),
      ask: quote === 'entry' ? (strike === 105 ? model * 0.9 : model * 1.1) : (strike === 105 ? model + 1.2 : model * 0.6),
    }
  }
  function tape(ts, quote) {
    return [tapeRow('call', 105, ts, quote), tapeRow('call', 110, ts, quote)]
  }
  const snapshots = [
    { ts: day - 3 * 86400, spot: 100, tickers: tape(day - 3 * 86400, 'entry') },
    { ts: day + 3600, spot: 100, tickers: tape(day + 3600, 'entry') },
    { ts: day + 2 * 86400 + 3600, spot: 100, tickers: tape(day + 2 * 86400 + 3600, 'exit') },
  ]
  const candles = [0, 1, 2].map((index) => ({
    timestampMs: (day + index * 86400 + 3600) * 1000,
    open: 100,
    high: index === 2 ? 112 : 101,
    low: 99,
    close: 100,
  }))
  const idea = { status: 'clear', side: 'long', target: { price: 110 }, invalidation: { price: 90 } }
  const result = await walkBacktest({
    snapshots,
    candles,
    buyDeltaDays: 2,
    sellDeltaDays: 1,
    percent: 50,
    model: 'black-scholes',
    competition: false,
    analysisType: 'supertrend',
    underlying: 'ETH',
    initialBalanceUsdc: 1000,
    startIndex: 0,
    analysisAt() {
      return { analysis: {}, idea }
    },
  })
  assert.equal(result.error, undefined)
  const opened = result.ledger.filter((row) => row.status === 'opened')
  const closed = result.ledger.filter((row) => row.status === 'closed')
  assert.equal(opened.length, 1)
  assert.equal(closed.length, 1)
  assert.equal(opened[0].structure, 'bull-call')
  assert.equal(opened[0].candle, 1)
  assert.equal(opened[0].target, 110)
  assert.equal(opened[0].invalidation, 90)
  assert.equal(opened[0].bought.length, 1)
  assert.equal(opened[0].sold.length, 1)
  assert.equal(opened[0].bought[0].strike, 105)
  assert.equal(opened[0].sold[0].strike, 110)
  assert.equal(opened[0].pnl, 0)
  assert.equal(opened[0].balanceUsdc, 1000)
  assert.equal(closed[0].reason, 'target')
  assert.equal(closed[0].sold[0].type, 'call')
  assert.equal(closed[0].bought[0].strike, 110)
  assert.ok(closed[0].pnl !== 0)
  assert.notEqual(closed[0].balanceUsdc, 1000)
  assert.equal(episodeKey({ analysisType: 'supertrend', pattern: null, side: 'long' }), 'supertrend||long')
})

test('underlyings keep the supplied order and a chart pattern has its own slot', () => {
  assert.deepEqual(parseUnderlyings('eth, btc NVDA,eth'), ['ETH', 'BTC', 'NVDA'])
  assert.deepEqual(parseUnderlyings(['sol', 'btc, ETH']), ['SOL', 'BTC', 'ETH'])
  assert.equal(entrySlot({ analysisType: 'chart_patterns', pattern: 'Channel Up' }), 'chart:channel up')
  assert.equal(entrySlot({ analysisType: 'chart_patterns', pattern: 'Symmetrical triangle' }), 'chart:symmetrical triangle')
  assert.equal(entrySlot({ analysisType: 'supertrend', pattern: null }), 'analysis:supertrend')
  const entries = bookEntries({
    open: { analysisType: 'chart_patterns', pattern: 'Channel Up', structure: 'iron-condor' },
    consumedEpisode: 'chart_patterns|Channel Up|neutral',
  })
  assert.equal(entries['chart:channel up'].open.structure, 'iron-condor')
})

test('a short waits until the covering long is a position, and a close buys the short back first', () => {
  const bull = [
    { action: 'buy', instrumentName: 'ETH-20261211-1450-C' },
    { action: 'sell', instrumentName: 'ETH-20261211-1550-C' },
  ]
  const bear = [
    { action: 'buy', instrumentName: 'ETH-20261211-1400-P' },
    { action: 'sell', instrumentName: 'ETH-20261211-1300-P' },
  ]
  const condor = [
    { action: 'buy', instrumentName: 'ETH-20261211-1300-P' },
    { action: 'sell', instrumentName: 'ETH-20261211-1350-P' },
    { action: 'sell', instrumentName: 'ETH-20261211-1500-C' },
    { action: 'buy', instrumentName: 'ETH-20261211-1550-C' },
  ]
  const empty = accountBook([], [])
  assert.deepEqual(legsToOpen(bull, 3, empty).legs.map((leg) => leg.instrumentName), ['ETH-20261211-1450-C'])
  assert.deepEqual(legsToOpen(bear, 3, empty).legs.map((leg) => leg.instrumentName), ['ETH-20261211-1400-P'])
  assert.deepEqual(legsToOpen(condor, 1, empty).legs.map((leg) => leg.instrumentName), ['ETH-20261211-1300-P', 'ETH-20261211-1550-C'])
  const longOn = accountBook([{ instrumentName: 'ETH-20261211-1450-C', amount: '3' }], [])
  assert.deepEqual(legsToOpen(bull, 3, longOn).legs.map((leg) => leg.instrumentName), ['ETH-20261211-1550-C'])
  const resting = accountBook([], [{ instrumentName: 'ETH-20261211-1450-C', direction: 'buy' }])
  assert.deepEqual(legsToOpen(bull, 3, resting).legs, [])
  assert.equal(legsToOpen(bull, 3, resting).waiting, 'The long option is not a position yet.')
  const both = accountBook([
    { instrumentName: 'ETH-20261211-1450-C', amount: '3' },
    { instrumentName: 'ETH-20261211-1550-C', amount: '-3' },
  ], [])
  assert.equal(legsToOpen(bull, 3, both).complete, true)
  assert.deepEqual(legsToClose(bull, 3, both).legs.map((leg) => leg.instrumentName), ['ETH-20261211-1550-C'])
  const shortFlat = accountBook([{ instrumentName: 'ETH-20261211-1450-C', amount: '3' }], [])
  assert.deepEqual(legsToClose(bull, 3, shortFlat).legs.map((leg) => leg.instrumentName), ['ETH-20261211-1450-C'])
  assert.equal(legsToClose(bull, 3, empty).done, true)
})

test('a lone option is closed only when the decision does not use it', () => {
  const plan = {
    qty: 3,
    legs: [
      { action: 'buy', instrumentName: 'ETH-20261211-1450-C' },
      { action: 'sell', instrumentName: 'ETH-20261211-1550-C' },
    ],
  }
  const loneLong = accountBook([{ instrumentName: 'ETH-20261211-1450-C', amount: '3' }], [])
  assert.deepEqual(unexplainedOptions(loneLong, [plan], [], 'ETH'), [])
  const nakedShort = accountBook([{ instrumentName: 'ETH-20261211-1550-C', amount: '-3' }], [])
  assert.deepEqual(unexplainedOptions(nakedShort, [plan], [], 'ETH'), [{
    instrumentName: 'ETH-20261211-1550-C',
    amount: -3,
    side: 'short',
  }])
  const buyingLong = [{
    decision: 'open',
    payload: { legs: [{ instrumentName: 'ETH-20261211-1450-C', direction: 'buy' }] },
  }]
  assert.deepEqual(unexplainedOptions(nakedShort, [plan], buyingLong, 'ETH'), [])
  const covered = accountBook([
    { instrumentName: 'ETH-20261211-1450-C', amount: '3' },
    { instrumentName: 'ETH-20261211-1550-C', amount: '-3' },
  ], [])
  assert.deepEqual(unexplainedOptions(covered, [plan], [], 'ETH'), [])
  const single = { qty: 1, legs: [{ action: 'buy', instrumentName: 'ETH-20261211-1400-C' }] }
  const longCall = accountBook([{ instrumentName: 'ETH-20261211-1400-C', amount: '1' }], [])
  assert.deepEqual(unexplainedOptions(longCall, [single], [], 'ETH'), [])
  const stray = accountBook([{ instrumentName: 'ETH-20261211-1600-C', amount: '2' }], [])
  assert.deepEqual(unexplainedOptions(stray, [plan], [], 'ETH'), [{
    instrumentName: 'ETH-20261211-1600-C',
    amount: 2,
    side: 'long',
  }])
  const alreadyClosing = [{
    decision: 'close',
    payload: { legs: [{ instrumentName: 'ETH-20261211-1600-C', direction: 'sell' }] },
  }]
  assert.deepEqual(unexplainedOptions(stray, [plan], alreadyClosing, 'ETH'), [])
})

test('an opposite direction conflicts with the open options, and a skipped idea does not', () => {
  const open = { pattern: 'Channel Up', side: 'long', entry: 100, target: 110, optionTarget: 110, invalidation: 90 }
  assert.equal(positionConflict(open, { pattern: 'head and shoulders', side: 'long' }), null)
  assert.equal(positionConflict(open, { pattern: 'channel up', side: 'short' }), 'The direction changed.')
  assert.equal(positionConflict(open, { pattern: 'channel up', side: 'long' }), null)
  assert.equal(positionConflict(open, { skip: true, pattern: 'head and shoulders', side: 'short' }), null)
  assert.deepEqual(sameDirectionLevels(open, { side: 'long', target: 120, invalidation: 95 }), { target: 120, invalidation: 95 })
  assert.equal(sameDirectionLevels(open, { side: 'long', target: 110, invalidation: 90 }), null)
  assert.equal(sameDirectionLevels(open, { side: 'short', target: 80, invalidation: 105 }), null)
})

test('a new pattern in the same direction keeps the open options and moves the stop and target', async () => {
  const day = Date.UTC(2026, 0, 10) / 1000
  function tape(ts) {
    return [105, 110].map((strike) => {
      const time = yearFraction(ts, expiry)
      const model = blackScholesMerton({ type: 'call', spot: 100, strike, vol: 0.2, time, rate: 0, dividend: 0 }).price
      return {
        instrumentName: `ETH-20260120-${strike}-C`,
        type: 'call',
        strike,
        expiry,
        index: 100,
        forward: 100,
        iv: 0.2,
        mark: model,
        delta: 0.4,
        bid: strike === 105 ? model * 0.8 : model,
        ask: strike === 105 ? model * 0.9 : model * 1.1,
      }
    })
  }
  const snapshots = [
    { ts: day - 3 * 86400, spot: 100, tickers: tape(day - 3 * 86400) },
    { ts: day + 3 * 3600, spot: 100, tickers: tape(day + 3 * 3600) },
  ]
  const candles = [1, 2, 3].map((hour) => ({
    timestampMs: (day + hour * 3600) * 1000,
    open: 100,
    high: 101,
    low: 99,
    close: 100,
  }))
  const names = ['double bottom', 'double bottom', 'cup and handle']
  const result = await walkBacktest({
    snapshots,
    candles,
    buyDeltaDays: 2,
    sellDeltaDays: 1,
    percent: 50,
    model: 'black-scholes',
    competition: false,
    analysisType: 'chart_patterns',
    underlying: 'ETH',
    initialBalanceUsdc: 1000,
    startIndex: 0,
    analysisAt(index) {
      const last = index === 2
      return {
        analysis: { patternName: names[index] },
        idea: {
          status: 'clear',
          side: 'long',
          target: { price: last ? 120 : 110 },
          invalidation: { price: last ? 95 : 90 },
        },
      }
    },
  })
  const opened = result.ledger.filter((row) => row.status === 'opened')
  const closed = result.ledger.filter((row) => row.status === 'closed')
  const still = result.ledger.filter((row) => row.status === 'open')
  assert.deepEqual(opened.map((row) => row.pattern), ['double bottom'])
  assert.deepEqual(closed, [])
  assert.deepEqual(still.map((row) => row.pattern), ['double bottom'])
  assert.equal(still[0].target, 120)
  assert.equal(still[0].invalidation, 95)
  assert.equal(opened[0].underlying, 'ETH')
  assert.equal(result.skipped.reasons['The open options stay in this direction. The stop and target move to the new idea.'], 1)
})

test('a new pair waits while this underlying still has an option or a perpetual', () => {
  const option = accountBook(
    [{ instrumentName: 'ETH-20261212-1450-P', amount: '2.11' }],
    [],
  )
  assert.equal(accountExposureBlock(option, 'ETH'), 'An option is still on the account.')
  const perpetual = accountBook(
    [{ instrumentName: 'ETH-PERP', amount: '1.5' }],
    [],
  )
  assert.equal(accountExposureBlock(perpetual, 'ETH'), 'A perpetual is still on the account.')
  const both = accountBook(
    [
      { instrumentName: 'ETH-20261212-1600-C', amount: '-1' },
      { instrumentName: 'ETH-PERP', amount: '-0.4' },
    ],
    [],
  )
  assert.equal(accountExposureBlock(both, 'ETH'), 'An option and a perpetual are still on the account.')
  const otherMarket = accountBook(
    [{ instrumentName: 'BTC-PERP', amount: '1' }, { instrumentName: 'ETH-PERP', amount: '0' }],
    [],
  )
  assert.equal(accountExposureBlock(otherMarket, 'ETH'), null)
  assert.equal(accountExposureBlock(null, 'ETH'), null)
})

test('a direction change closes the open options and opens the new side', async () => {
  const day = Date.UTC(2026, 0, 10) / 1000
  function tape(ts) {
    return [90, 95, 105, 110].flatMap((strike) => ['call', 'put'].map((type) => {
      const time = yearFraction(ts, expiry)
      const model = blackScholesMerton({ type, spot: 100, strike, vol: 0.2, time, rate: 0, dividend: 0 }).price
      return {
        instrumentName: `ETH-20260120-${strike}-${type === 'call' ? 'C' : 'P'}`,
        type,
        strike,
        expiry,
        index: 100,
        forward: 100,
        iv: 0.2,
        mark: model,
        delta: type === 'call' ? 0.4 : -0.4,
        bid: model,
        ask: model,
      }
    }))
  }
  const snapshots = [
    { ts: day - 3 * 86400, spot: 100, tickers: tape(day - 3 * 86400) },
    { ts: day + 2 * 3600, spot: 100, tickers: tape(day + 2 * 3600) },
  ]
  const candles = [1, 2].map((hour) => ({
    timestampMs: (day + hour * 3600) * 1000,
    open: 100,
    high: 101,
    low: 99,
    close: 100,
  }))
  const sides = ['long', 'short']
  const result = await walkBacktest({
    snapshots,
    candles,
    buyDeltaDays: 2,
    sellDeltaDays: 1,
    percent: 50,
    model: 'black-scholes',
    competition: false,
    analysisType: 'chart_patterns',
    underlying: 'ETH',
    initialBalanceUsdc: 1000,
    startIndex: 0,
    analysisAt(index) {
      const side = sides[index]
      return {
        analysis: { patternName: 'double bottom' },
        idea: {
          status: 'clear',
          side,
          target: { price: side === 'long' ? 110 : 90 },
          invalidation: { price: side === 'long' ? 90 : 110 },
        },
      }
    },
  })
  const opened = result.ledger.filter((row) => row.status === 'opened')
  const closed = result.ledger.filter((row) => row.status === 'closed')
  const still = result.ledger.filter((row) => row.status === 'open')
  assert.deepEqual(opened.map((row) => row.side), ['long', 'short'])
  assert.equal(closed[0].reason, 'The direction changed.')
  assert.deepEqual(still.map((row) => row.side), ['short'])
})

test('a breakout closes the inside spread and opens the new one', async () => {
  const day = Date.UTC(2026, 0, 10) / 1000
  const strikes = [80, 90, 100, 110, 120, 130, 140]
  function tape(ts, spot) {
    const rows = []
    for (const type of ['call', 'put']) {
      for (const strike of strikes) {
        const time = yearFraction(ts, expiry)
        const model = blackScholesMerton({ type, spot, strike, vol: 0.5, time, rate: 0, dividend: 0 }).price
        rows.push({
          instrumentName: `ETH-20260120-${strike}-${type === 'call' ? 'C' : 'P'}`,
          type,
          strike,
          expiry,
          index: spot,
          forward: spot,
          iv: 0.5,
          mark: model,
          delta: type === 'call' ? 0.4 : -0.4,
          bid: model,
          ask: model * 0.9,
        })
      }
    }
    return rows
  }
  const snapshots = [
    { ts: day - 3 * 86400, spot: 100, tickers: tape(day - 3 * 86400, 100) },
    { ts: day + 3600, spot: 100, tickers: tape(day + 3600, 100) },
    { ts: day + 7200, spot: 115, tickers: tape(day + 7200, 115) },
  ]
  const candles = [
    { timestampMs: (day + 3600) * 1000, open: 100, high: 101, low: 99, close: 100 },
    { timestampMs: (day + 7200) * 1000, open: 112, high: 116, low: 111, close: 115 },
  ]
  const channel = {
    patternName: 'channel up',
    keyLevels: [{ price: 90 }, { price: 110 }],
  }
  const result = await walkBacktest({
    snapshots,
    candles,
    buyDeltaDays: 2,
    sellDeltaDays: 1,
    percent: 50,
    model: 'black-scholes',
    competition: false,
    analysisType: 'chart_patterns',
    underlying: 'ETH',
    initialBalanceUsdc: 1000,
    startIndex: 0,
    analysisAt(index) {
      if (index === 0) return { analysis: channel, idea: {} }
      return {
        analysis: channel,
        idea: { status: 'clear', side: 'long', target: { price: 140 }, invalidation: { price: 108 } },
      }
    },
  })
  assert.equal(result.error, undefined, JSON.stringify(result.skipped || result.reasons || result))
  const opened = result.ledger.filter((row) => row.status === 'opened')
  const closed = result.ledger.filter((row) => row.status === 'closed')
  assert.deepEqual(opened.map((row) => row.structure), ['iron-condor', 'bull-call'])
  assert.equal(closed.length, 1)
  assert.equal(closed[0].structure, 'iron-condor')
  assert.equal(closed[0].reason, 'breakout')
  assert.equal(closed[0].candle, 2)
  assert.equal(opened[1].candle, 2)
})

test('an unregistered KeyGen asks for the owner login before registration', () => {
  const login = registrationStep({ registered: false, ownerLoginFresh: false })
  assert.equal(login.decision, 'login')
  assert.equal(login.tool, 'ctm_derive_build_owner_login_multisign')
  assert.equal(login.waitSeconds, 60)
  const register = registrationStep({ registered: false, ownerLoginFresh: true })
  assert.equal(register.decision, 'register')
  assert.equal(register.tool, 'ctm_derive_build_set_session_key_multisign')
  assert.equal(register.waitSeconds, 60)
  assert.equal(registrationStep({ registered: true, ownerLoginFresh: false }), null)
})
