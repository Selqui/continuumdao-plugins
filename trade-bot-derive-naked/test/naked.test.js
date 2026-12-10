import assert from 'node:assert/strict'
import test from 'node:test'
import { walkBacktest } from '../extension/backtest.js'
import { changeMessage, startMessage } from '../extension/notify.js'
import { instrumentAmounts, settlementPriceFrom } from '../extension/deriveBook.js'
import { perpInitialMargin } from '../extension/margin.js'
import {
  DAY_SECONDS,
  analysisDue,
  applyExit,
  barDecision,
  chooseLongLeg,
  closeIsFavourable,
  legIsPriced,
  optionExit,
  smoothedClose,
  stampNoSale,
  flatThroughOpen,
  perpStop,
  stoppedHedge,
  managementBars,
  clampBacktest,
  coverageFees,
  fitPackage,
  hedgeCoinSize,
  takerFeePerUnit,
  accountBook,
  insertOpeningPerp,
  netPerpOrder,
  perpOrderReduces,
  reconcileOpen,
  routeStructure,
} from '../extension/select.js'

const HOUR = 3600

function longOpen(extra = {}) {
  return {
    side: 'long',
    structure: 'long-call',
    entry: 100,
    strike: 110,
    invalidation: 90,
    target: 130,
    sellDeltaDays: 7,
    openedAtSec: 0,
    hedge: { side: 'short', size: 1, suspended: false, fill: 100 },
    ...extra,
  }
}

test('hedge size covers the option loss down to the invalidation', () => {
  const size = hedgeCoinSize({ lossPerContract: 4, contracts: 2, distance: 10 })
  assert.equal(size, 0.8)
  assert.equal(hedgeCoinSize({ lossPerContract: 0.0001, contracts: 1, distance: 10 }), 0)
})

test('hedge size also covers the option and perpetual taker fees', () => {
  const option = { takerFeeRate: 0.001, baseFee: 0, markPriceFeeRateCap: 0 }
  const perp = { takerFeeRate: 0.0005, baseFee: 0, markPriceFeeRateCap: 0 }
  const openFees = coverageFees({
    option,
    perp,
    index: 100,
    mark: 10,
    invalidation: 90,
    valueAtInvalidation: 1,
    perpIndex: 100,
    perpMark: 100,
    includeBuy: true,
  })
  assert.equal(openFees.optionFeePerContract, 0.19)
  assert.equal(Number(openFees.perpFeePerCoin.toFixed(6)), 0.095)
  const size = hedgeCoinSize({ lossPerContract: 4, contracts: 2, distance: 10, ...openFees })
  const covered = size * 10 - size * openFees.perpFeePerCoin
  assert.ok(covered + 1e-8 >= (4 + openFees.optionFeePerContract) * 2)
  const reopenFees = coverageFees({
    option,
    perp,
    index: 100,
    mark: 10,
    invalidation: 90,
    valueAtInvalidation: 1,
    perpIndex: 100,
    perpMark: 100,
    includeBuy: false,
  })
  assert.equal(reopenFees.optionFeePerContract, 0.09)
  const capped = takerFeePerUnit(
    { takerFeeRate: 0.0003, baseFee: 0.5, markPriceFeeRateCap: 0.125 },
    1700,
    1,
  )
  assert.equal(capped, 0.625)
  const blocked = fitPackage({
    currency: 'ETH',
    ask: 8,
    lossPerContract: 8,
    distance: 1,
    spot: 2000,
    budget: 500,
    hedgeRequired: true,
    perpFeePerCoin: 2,
  })
  assert.equal(blocked.qty, 0)
  assert.equal(blocked.reason, 'The perpetual fees are larger than the move to the invalidation.')
})

test('percent budget refuses a package whose premium plus perp margin does not fit', () => {
  const margin = perpInitialMargin('ETH', 0.8, 2000)
  assert.ok(margin > 50)
  const fitted = fitPackage({
    currency: 'ETH',
    ask: 8,
    lossPerContract: 8,
    distance: 10,
    spot: 2000,
    budget: 5,
    hedgeRequired: true,
  })
  assert.equal(fitted.qty, 0)
  const fraction = fitPackage({
    currency: 'ETH',
    ask: 8,
    lossPerContract: 8,
    distance: 10,
    spot: 2000,
    budget: 50,
    hedgeRequired: true,
  })
  assert.equal(fraction.qty, 0.44)
  assert.ok(fraction.qty < 1)
  assert.ok(fraction.used <= 50)
  const slice = fitPackage({
    currency: 'BTC',
    ask: 1000,
    lossPerContract: 0,
    distance: 0,
    spot: 50000,
    budget: 50,
    hedgeRequired: false,
  })
  assert.equal(slice.qty, 0.05)
  const listed = fitPackage({
    currency: 'BTC',
    ask: 40,
    lossPerContract: 0,
    distance: 0,
    spot: 100,
    budget: 30,
    hedgeRequired: false,
    amountStep: 0.1,
    minimumAmount: 1,
  })
  assert.equal(listed.qty, 0)
  const small = fitPackage({
    currency: 'ETH',
    ask: 2,
    lossPerContract: 2,
    distance: 100,
    spot: 100,
    budget: 50,
    hedgeRequired: true,
  })
  assert.equal(small.qty >= 1, true)
  assert.ok(small.used <= 50)
})

test('a forming 30-minute candle is read again after it closes', () => {
  const period = 30 * 60
  const closed = { timestampMs: 1_000 * 1000, high: 10, low: 9, close: 9.5 }
  const forming = { timestampMs: 2_800 * 1000, high: 1461.82, low: 1435, close: 1446.53 }
  const during = 2_800 + 600
  const first = managementBars([closed, forming], null, period, during)
  assert.deepEqual(first.map((bar) => bar.timestampMs), [closed.timestampMs])
  const cursor = closed.timestampMs / 1000
  assert.deepEqual(managementBars([closed, forming], cursor, period, during), [])
  const after = managementBars([closed, forming], cursor, period, 2_800 + period)
  assert.deepEqual(after.map((bar) => bar.timestampMs), [forming.timestampMs])
})

function decideExit(extra = {}) {
  const open = { ...longOpen(), noSaleFromSec: 1, ...(extra.open || {}) }
  return optionExit({
    open,
    nowSec: extra.nowSec ?? 100_000,
    favourable: extra.favourable ?? false,
    targetFavourable: extra.targetFavourable,
    stopFavourable: extra.stopFavourable,
    smoothed: extra.smoothed,
    previousBar: extra.previousBar ?? null,
    forming: extra.forming ?? null,
    noSaleCandles: extra.noSaleCandles ?? 2,
    retried: extra.retried ?? true,
  })
}

test('a wick through the invalidation does not sell while the smoothed index is above it', () => {
  const decision = decideExit({ smoothed: 120, previousBar: { high: 140, low: 80, close: 120 } })
  assert.equal(decision, null)
})

test('a smoothed index through the invalidation sells only when the bid is fair', () => {
  assert.equal(decideExit({ smoothed: 100, favourable: true }), null)
  assert.deepEqual(decideExit({ smoothed: 80, favourable: false }), { action: 'flag', reason: 'invalidation' })
  const decision = decideExit({ smoothed: 80, favourable: true })
  assert.deepEqual(decision, { action: 'close', reason: 'invalidation' })
})

test('an unfair invalidation stays flagged and sells once the bid is fair', () => {
  const open = longOpen({ noSaleFromSec: 1 })
  const flagged = optionExit({
    open,
    nowSec: 100_000,
    favourable: false,
    smoothed: 80,
    previousBar: null,
    forming: null,
    noSaleCandles: 2,
    retried: true,
  })
  assert.equal(applyExit(open, flagged), null)
  assert.equal(open.pendingSale, 'invalidation')
  const still = optionExit({
    open,
    nowSec: 101_800,
    favourable: false,
    smoothed: 120,
    previousBar: null,
    forming: null,
    noSaleCandles: 2,
    retried: true,
  })
  assert.equal(still, null)
  assert.equal(open.pendingSale, 'invalidation')
  const sold = optionExit({
    open,
    nowSec: 103_600,
    favourable: true,
    smoothed: 120,
    previousBar: null,
    forming: null,
    noSaleCandles: 2,
  })
  assert.deepEqual(sold, { action: 'close', reason: 'invalidation' })
})

test('a target wick sells only when the bid is fair', () => {
  const previousBar = { high: 130, low: 120, close: 125 }
  assert.deepEqual(decideExit({ smoothed: 120, previousBar, favourable: true }), { action: 'close', reason: 'target' })
  assert.deepEqual(decideExit({ smoothed: 120, forming: previousBar, favourable: true }), { action: 'close', reason: 'target' })
  assert.equal(decideExit({ smoothed: 120, previousBar, favourable: false }), null)
  assert.equal(decideExit({ smoothed: 120, previousBar: { high: 100, low: 90, close: 95 }, favourable: true }), null)
})

test('a target changed on this run sells when it is already reached and the bid is fair', () => {
  const decision = decideExit({
    open: { target: 125 },
    smoothed: 126,
    favourable: true,
  })
  assert.deepEqual(decision, { action: 'close', reason: 'target' })
})

test('the no-sale window blocks the target and the invalidation, and the sell day still runs', () => {
  const nowSec = 50_000
  const held = decideExit({
    open: { noSaleFromSec: nowSec },
    nowSec,
    smoothed: 50,
    previousBar: { high: 200, low: 40, close: 50 },
    favourable: true,
  })
  assert.equal(held, null)
  const opened = 10 * DAY_SECONDS
  const onSellDay = opened + 7 * DAY_SECONDS + 3600
  const timed = decideExit({
    open: { openedAtSec: opened, noSaleFromSec: onSellDay },
    nowSec: onSellDay,
    smoothed: 200,
    favourable: true,
  })
  assert.deepEqual(timed, { action: 'close', reason: 'sell-delta' })
})

test('an option already open with no restart time is not sold on the first run', () => {
  const open = longOpen()
  delete open.noSaleFromSec
  stampNoSale(open, 80_000)
  assert.equal(open.noSaleFromSec, 80_000)
  stampNoSale(open, 90_000)
  assert.equal(open.noSaleFromSec, 80_000)
  const first = optionExit({
    open,
    nowSec: 80_000,
    favourable: true,
    smoothed: 50,
    previousBar: { high: 200, low: 40, close: 50 },
    forming: null,
    noSaleCandles: 4,
  })
  assert.equal(first, null)
  const later = optionExit({
    open,
    nowSec: 80_000 + 4 * 1800,
    favourable: true,
    smoothed: 50,
    previousBar: null,
    forming: null,
    noSaleCandles: 4,
  })
  assert.deepEqual(later, { action: 'close', reason: 'invalidation' })
})

test('a short series does not invent a smoothed price', () => {
  assert.equal(smoothedClose([100, 101, 99], 4), null)
  const calm = Array.from({ length: 32 }, () => 100)
  calm[8] = 40
  const last = smoothedClose(calm, 8)
  assert.ok(Math.abs(last - 100) < 5)
})

test('a cutoff below 4 uses the last close and zero candles does not wait', () => {
  assert.equal(smoothedClose([100, 40, 101], 0), 101)
  assert.equal(smoothedClose([100, 40, 101], 3), 101)
  assert.equal(smoothedClose([], 0), null)
  const open = longOpen()
  stampNoSale(open, 80_000)
  const now = optionExit({
    open,
    nowSec: 80_000,
    favourable: true,
    smoothed: 50,
    previousBar: null,
    forming: null,
    noSaleCandles: 0,
  })
  assert.deepEqual(now, { action: 'close', reason: 'invalidation' })
  const waiting = optionExit({
    open,
    nowSec: 80_000,
    favourable: false,
    smoothed: 50,
    previousBar: null,
    forming: null,
    noSaleCandles: 1,
  })
  assert.equal(waiting, null)
})

function quoted(strike, ask, modelPrice, side) {
  return {
    type: strike > 100 ? 'call' : 'put',
    strike,
    expiry: 1,
    bid: ask - 0.2,
    ask,
    modelPrice,
    side,
  }
}

test('the new mark may sit one percent above the model, and a bid may sit one percent below it', () => {
  const inside = { bid: 100, ask: 102, modelPrice: 100 }
  assert.equal(legIsPriced(inside).ok, true)
  assert.equal(legIsPriced({ bid: 100, ask: 110, modelPrice: 100 }).ok, false)
  assert.equal(legIsPriced(inside, 0).ok, false)
  assert.equal(closeIsFavourable({ bid: 99, modelPrice: 100 }, 0.01), true)
  assert.equal(closeIsFavourable({ bid: 98, modelPrice: 100 }, 0.01), false)
  assert.equal(closeIsFavourable({ bid: 98, modelPrice: 100 }, 0.02), true)
  assert.equal(closeIsFavourable({ bid: 97, modelPrice: 100 }, 0.02), false)
})

test('an invalidation sale can use a wider bid allowance than the target', () => {
  assert.deepEqual(
    decideExit({ smoothed: 80, targetFavourable: false, stopFavourable: false }),
    { action: 'flag', reason: 'invalidation' },
  )
  assert.deepEqual(
    decideExit({ smoothed: 80, targetFavourable: false, stopFavourable: true }),
    { action: 'close', reason: 'invalidation' },
  )
})

test('an unfair nearest strike is refused and the next strike is not used', () => {
  const chain = [quoted(110, 2, 1.5), quoted(120, 1, 1.4), quoted(130, 1, 1.4)]
  const route = { side: 'long', entry: 100, expiry: 1, invalidation: 105 }
  assert.equal(chooseLongLeg({ route, chain }).error, 'The buy is above the fair price.')
  const fair = [quoted(110, 1, 1.4), quoted(120, 0.4, 1)]
  assert.equal(chooseLongLeg({ route, chain: fair }).leg.strike, 110)
})

test('the first unfair sale asks for one more quote', () => {
  assert.deepEqual(decideExit({ smoothed: 80, favourable: false, retried: false }), { action: 'retry', reason: 'invalidation' })
  const previousBar = { high: 130, low: 120, close: 125 }
  assert.deepEqual(
    decideExit({ smoothed: 120, previousBar, favourable: false, retried: false }),
    { action: 'retry', reason: 'target' },
  )
})

test('a short stop above the entry is kept and one below the entry is refused', () => {
  assert.equal(perpStop('sell', 1410, 1425), 1425)
  assert.equal(perpStop('sell', 1496, 1425), null)
  assert.equal(stoppedHedge({ side: 'long', strike: 1425, hedge: { size: 0.4, suspended: false } }, 0, 1496), true)
  assert.equal(flatThroughOpen({ side: 'short', strike: 1450, hedge: { size: 0, suspended: true } }, 1437), false)
})

test('the sell day sells an in-the-money call', () => {
  const opened = 10 * DAY_SECONDS
  const held = longOpen({ openedAtSec: opened })
  const onSellDay = opened + 7 * DAY_SECONDS + 3600
  const decision = barDecision(held, { high: 140, low: 120, close: 130 }, onSellDay, true)
  assert.deepEqual(decision, { action: 'close', reason: 'sell-delta' })
})

test('a new perpetual is placed before an option buy and after an option sell', () => {
  const sell = { payload: { kind: 'derive-spread', legs: [{ direction: 'sell' }] } }
  const buy = { payload: { kind: 'derive-spread', legs: [{ direction: 'buy' }] } }
  const perp = { payload: { kind: 'derive-perp', legs: [{ direction: 'sell' }] } }
  const ordered = insertOpeningPerp([sell, buy], perp)
  assert.equal(ordered[0], sell)
  assert.equal(ordered[1], perp)
  assert.equal(ordered[2], buy)
  assert.equal(perpOrderReduces(0, 'sell'), false)
  assert.equal(perpOrderReduces(-0.4, 'buy'), true)
})

test('a call hedge and a put hedge net to one perpetual', () => {
  const order = netPerpOrder('ETH', {
    hedge: { side: 'short', size: 1.2 },
  }, {
    hedge: { side: 'long', size: 0.5 },
  }, 0)
  assert.equal(order.direction, 'sell')
  assert.equal(order.amount, 0.7)
  assert.equal(order.instrumentName, 'ETH-PERP')
})

test('a stored option that is not on the account is not a processed pattern', () => {
  const open = {
    leg: { instrumentName: 'ETH-20261212-1450-P' },
    qty: 1.58,
    episode: 'chart_patterns|Bearish Pennant|short',
  }
  assert.equal(reconcileOpen(open, accountBook([], [])).status, 'missing')
  const held = reconcileOpen(open, accountBook([{ instrumentName: 'ETH-20261212-1450-P', amount: '1.5' }], []))
  assert.equal(held.status, 'held')
  assert.equal(held.qty, 1.5)
  assert.equal(reconcileOpen(open, accountBook([], [{ instrumentName: 'ETH-20261212-1450-P', direction: 'buy' }])).status, 'working')
  assert.equal(reconcileOpen(open, null).status, 'unread')
})

test('clearing a missing option is a change note', () => {
  const text = changeMessage([{
    market: 'ETH',
    actions: [{
      decision: 'nothing',
      reason: 'The option is not on the account.',
      instrumentName: 'ETH-20261212-1450-P',
    }],
  }])
  assert.match(text, /ETH-20261212-1450-P is not on the account/)
})

test('a channel without a side is skipped', () => {
  const route = routeStructure({
    analysisType: 'chart_patterns',
    analysis: { patternName: 'Ascending Channel', chartPatternTradeSetup: { entryPhase: 'inside_pattern' } },
    idea: { status: 'none' },
    spot: 100,
  })
  assert.equal(route.skip, true)
})

test('a second step inside the same analysis candle does not analyse', () => {
  const first = 1_700_000_000
  const candles = [
    { timestampMs: first * 1000, close: 100 },
    { timestampMs: (first + 4 * HOUR) * 1000, close: 101 },
  ]
  const period = 4 * HOUR
  const opened = analysisDue(candles, period, first + 4 * HOUR, null)
  assert.equal(opened.due, true)
  const again = analysisDue(candles, period, first + 4 * HOUR + 30 * 60, opened.open)
  assert.equal(again.due, false)
  const next = analysisDue(candles, period, first + 8 * HOUR, opened.open)
  assert.equal(next.due, true)
})

function chain(ts, bid, ask) {
  return {
    ts,
    spot: 100,
    tickers: [{
      instrumentName: 'ETH-20260101-110-C',
      type: 'call',
      strike: 110,
      expiry: ts + 20 * DAY_SECONDS,
      bid,
      ask,
      mark: bid,
      modelPrice: ask + 1,
      iv: 0.5,
      delta: 0.3,
    }],
  }
}

test('a changed target is written on the ledger', async () => {
  const start = 1_700_000_000
  const expiry = start + 20 * DAY_SECONDS
  const snap = (ts) => ({
    ...chain(ts, 1, 1.2),
    tickers: [{ ...chain(ts, 1, 1.2).tickers[0], expiry }],
  })
  const bars = []
  for (let ts = start; ts <= start + 4 * HOUR; ts += 1800) {
    bars.push({ timestampMs: ts * 1000, open: 100, high: 101, low: 99, close: 100 })
  }
  let calls = 0
  const walked = await walkBacktest({
    snapshots: [snap(start), snap(start + 4 * HOUR)],
    bars,
    analysisCandles: [
      { timestampMs: (start - 4 * HOUR) * 1000, close: 100 },
      { timestampMs: start * 1000, close: 100 },
    ],
    analysisPeriodSec: 4 * HOUR,
    candleCount: 2,
    buyDeltaDays: 14,
    sellDeltaDays: 7,
    percent: 100,
    underlying: 'ETH',
    analysisType: 'supertrend',
    nowSec: start + 4 * HOUR,
    initialBalanceUsdc: 1000,
    analysisAt: async () => {
      calls += 1
      return {
        route: {
          structure: 'long-call',
          side: 'long',
          slot: 'call',
          entry: 100,
          target: calls === 1 ? 130 : 150,
          pattern: 'trend',
        },
      }
    },
  })
  const moves = walked.ledger.filter((row) => row.status === 'target')
  assert.equal(moves.length, 1)
  assert.equal(moves[0].previousTarget, 130)
  assert.equal(moves[0].target, 150)
  assert.equal(moves[0].strike, 110)
  assert.equal(moves[0].slot, 'call')
})

test('a reversed analysis sells the open option and buys the new direction', async () => {
  const start = 1_700_000_000
  const expiry = start + 20 * DAY_SECONDS
  const flip = start + 4 * HOUR
  const call = (bid, ask) => ({
    instrumentName: 'ETH-20260101-110-C',
    type: 'call',
    strike: 110,
    expiry,
    index: 100,
    bid,
    ask,
    mark: bid,
    iv: 0.5,
    delta: 0.3,
  })
  const put = {
    instrumentName: 'ETH-20260101-90-P',
    type: 'put',
    strike: 90,
    expiry,
    index: 100,
    bid: 1.08,
    ask: 1.12,
    mark: 1.08,
    iv: 0.5,
    delta: -0.3,
  }
  const bars = []
  for (let ts = start; ts <= flip; ts += 1800) {
    bars.push({ timestampMs: ts * 1000, open: 100, high: 101, low: 99, close: 100 })
  }
  let calls = 0
  const walked = await walkBacktest({
    snapshots: [
      { ts: start, spot: 100, tickers: [call(1, 1.2)] },
      { ts: flip, spot: 100, tickers: [call(1.4, 1.45), put] },
    ],
    bars,
    analysisCandles: [
      { timestampMs: (start - 4 * HOUR) * 1000, close: 100 },
      { timestampMs: start * 1000, close: 100 },
    ],
    analysisPeriodSec: 4 * HOUR,
    candleCount: 2,
    buyDeltaDays: 14,
    sellDeltaDays: 7,
    percent: 100,
    noSaleCandles: 12,
    underlying: 'ETH',
    analysisType: 'supertrend',
    nowSec: flip,
    initialBalanceUsdc: 1000,
    analysisAt: async () => {
      calls += 1
      if (calls === 1) {
        return {
          route: {
            structure: 'long-call',
            side: 'long',
            slot: 'call',
            entry: 100,
            invalidation: 90,
            target: 130,
            pattern: 'trend',
          },
        }
      }
      return {
        route: {
          structure: 'long-put',
          side: 'short',
          slot: 'put',
          entry: 100,
          invalidation: 110,
          target: 70,
          pattern: 'trend',
        },
      }
    },
  })
  const closed = walked.ledger.find((row) => row.status === 'closed')
  const opened = walked.ledger.filter((row) => row.status === 'opened')
  assert.equal(closed.reason, 'reversal')
  assert.equal(closed.slot, 'call')
  assert.equal(closed.optionPrice, 1.4)
  assert.equal(opened.length, 2)
  assert.equal(opened[1].slot, 'put')
  assert.equal(opened[1].strike, 90)
})

test('a reversed analysis keeps the option when the bid is outside the stop allowance', async () => {
  const start = 1_700_000_000
  const expiry = start + 20 * DAY_SECONDS
  const flip = start + 4 * HOUR
  const call = (bid, ask) => ({
    instrumentName: 'ETH-20260101-110-C',
    type: 'call',
    strike: 110,
    expiry,
    index: 100,
    bid,
    ask,
    mark: bid,
    iv: 0.5,
    delta: 0.3,
  })
  const put = {
    instrumentName: 'ETH-20260101-90-P',
    type: 'put',
    strike: 90,
    expiry,
    index: 100,
    bid: 1.08,
    ask: 1.12,
    mark: 1.08,
    iv: 0.5,
    delta: -0.3,
  }
  const bars = []
  for (let ts = start; ts <= flip; ts += 1800) {
    bars.push({ timestampMs: ts * 1000, open: 100, high: 101, low: 99, close: 100 })
  }
  let calls = 0
  const walked = await walkBacktest({
    snapshots: [
      { ts: start, spot: 100, tickers: [call(1, 1.2)] },
      { ts: flip, spot: 100, tickers: [call(1, 1.2), put] },
    ],
    bars,
    analysisCandles: [
      { timestampMs: (start - 4 * HOUR) * 1000, close: 100 },
      { timestampMs: start * 1000, close: 100 },
    ],
    analysisPeriodSec: 4 * HOUR,
    candleCount: 2,
    buyDeltaDays: 14,
    sellDeltaDays: 7,
    percent: 100,
    underlying: 'ETH',
    analysisType: 'supertrend',
    nowSec: flip,
    initialBalanceUsdc: 1000,
    analysisAt: async () => {
      calls += 1
      if (calls === 1) {
        return {
          route: {
            structure: 'long-call',
            side: 'long',
            slot: 'call',
            entry: 100,
            invalidation: 90,
            target: 130,
            pattern: 'trend',
          },
        }
      }
      return {
        route: {
          structure: 'long-put',
          side: 'short',
          slot: 'put',
          entry: 100,
          invalidation: 110,
          target: 70,
          pattern: 'trend',
        },
      }
    },
  })
  assert.equal(walked.ledger.some((row) => row.status === 'closed'), false)
  assert.equal(walked.ledger.filter((row) => row.status === 'opened').length, 1)
  assert.equal(walked.skipped.reasons['The open option stays. Its bid is outside the stop allowance.'], 1)
  const open = walked.ledger.find((row) => row.status === 'open')
  assert.equal(open.slot, 'call')
})

test('backtest option fills use the stored ask and bid, not the model', async () => {
  const start = 1_700_000_000
  const bars = []
  const analysis = []
  for (let i = 0; i < 6; i += 1) {
    const ts = start + i * 1800
    bars.push({ timestampMs: ts * 1000, open: 100, high: 101, low: 99, close: 100 })
  }
  analysis.push({ timestampMs: (start - 4 * HOUR) * 1000, open: 100, high: 101, low: 99, close: 100 })
  const snapshots = [chain(start, 1, 1.2), chain(start + 5 * 1800, 3, 4)]
  let calls = 0
  const walked = await walkBacktest({
    snapshots,
    bars,
    analysisCandles: analysis,
    analysisPeriodSec: 4 * HOUR,
    candleCount: 1,
    buyDeltaDays: 14,
    sellDeltaDays: 7,
    percent: 100,
    underlying: 'ETH',
    analysisType: 'supertrend',
    startDays: null,
    nowSec: start + 10 * DAY_SECONDS,
    initialBalanceUsdc: 1000,
    analysisAt: async () => {
      calls += 1
      return {
        route: {
          structure: 'long-call',
          side: 'long',
          slot: 'call',
          entry: 100,
          invalidation: 90,
          target: 130,
          pattern: 'trend',
        },
      }
    },
  })
  assert.equal(walked.error, undefined)
  const opened = walked.ledger.find((row) => row.status === 'opened')
  assert.equal(opened.optionPrice, 1.2)
  assert.notEqual(opened.optionPrice, 1.436021)
  assert.equal(calls, 1)
  const later = await walkBacktest({
    snapshots,
    bars: bars.slice(0, 2),
    analysisCandles: analysis,
    analysisPeriodSec: 4 * HOUR,
    candleCount: 1,
    buyDeltaDays: 14,
    sellDeltaDays: 7,
    percent: 100,
    underlying: 'ETH',
    analysisType: 'supertrend',
    nowSec: start + 1800,
    initialBalanceUsdc: 1000,
    analysisAt: async () => {
      calls += 1
      return { route: { skip: true, reason: 'No clear trade idea.' } }
    },
  })
  assert.equal(later.analysisCalls, 1)
})

test('a backtest merges every expiry stored at the same time', async () => {
  const start = 1_700_000_000
  const bars = []
  for (let i = 0; i < 3; i += 1) {
    const ts = start + i * 1800
    bars.push({ timestampMs: ts * 1000, open: 100, high: 101, low: 99, close: 100 })
  }
  const far = {
    ts: start,
    spot: 100,
    tickers: [{
      instrumentName: 'ETH-FAR-110-C',
      type: 'call',
      strike: 110,
      expiry: start + 20 * DAY_SECONDS,
      index: 100,
      bid: 1,
      ask: 1.2,
      mark: 1,
      modelPrice: 3,
      iv: 0.5,
      delta: 0.3,
    }],
  }
  const near = {
    ts: start,
    spot: 100,
    tickers: [{
      instrumentName: 'ETH-NEAR-110-C',
      type: 'call',
      strike: 110,
      expiry: start + 2 * DAY_SECONDS,
      index: 100,
      bid: 1,
      ask: 9,
      mark: 1,
      modelPrice: 10,
      iv: 0.5,
      delta: 0.3,
    }],
  }
  const walked = await walkBacktest({
    snapshots: [far, near],
    bars,
    analysisCandles: [{ timestampMs: (start - 4 * HOUR) * 1000, open: 100, high: 101, low: 99, close: 100 }],
    analysisPeriodSec: 4 * HOUR,
    candleCount: 1,
    buyDeltaDays: 14,
    sellDeltaDays: 7,
    percent: 100,
    underlying: 'ETH',
    analysisType: 'chart_patterns',
    nowSec: start + 10 * DAY_SECONDS,
    initialBalanceUsdc: 1000,
    analysisAt: async () => ({
      route: {
        structure: 'long-call',
        side: 'long',
        slot: 'call',
        entry: 100,
        invalidation: 90,
        target: 130,
        pattern: 'trend',
      },
    }),
  })
  const opened = walked.ledger.find((row) => row.status === 'opened')
  assert.equal(opened.optionPrice, 1.2)
  assert.equal(walked.skipped.reasons['No listed expiry on or after the buy date.'], undefined)
})

test('start before the first snapshot is clamped and told', () => {
  const earliest = 1_700_000_000
  const latest = earliest + 10 * DAY_SECONDS
  const gate = clampBacktest([{ ts: earliest }, { ts: latest }], 30, latest, 14)
  assert.equal(gate.span.start, earliest)
  assert.match(gate.spanNote, /first stored snapshot/)
})

test('a start after the last snapshot does not walk', () => {
  const latest = 1_700_000_000
  const gate = clampBacktest([{ ts: latest - DAY_SECONDS }, { ts: latest }], 1, latest + 10 * DAY_SECONDS, 14)
  assert.match(gate.error, /after the last stored snapshot/)
})

test('a smoothed strike sale after the no-sale window receives the stored bid', async () => {
  const start = 1_700_000_000
  const expiry = start + 20 * DAY_SECONDS
  const ticker = (ts, bid, ask) => ({
    ts,
    spot: 100,
    tickers: [{
      instrumentName: 'ETH-20260101-110-C',
      type: 'call',
      strike: 110,
      expiry,
      bid,
      ask,
      mark: bid,
      modelPrice: 99,
      iv: 0.5,
      delta: 0.3,
    }],
  })
  const openBar = { timestampMs: start * 1000, open: 100, high: 101, low: 99, close: 100 }
  const wickBar = { timestampMs: (start + 1800) * 1000, open: 100, high: 100, low: 80, close: 100 }
  const stopBar = { timestampMs: (start + 3600) * 1000, open: 100, high: 100, low: 80, close: 85 }
  const walked = await walkBacktest({
    snapshots: [ticker(start, 1, 1.2), ticker(start + 1800, 0.4, 0.5), ticker(start + 3600, 1.43, 1.5)],
    bars: [openBar, wickBar, stopBar],
    noSaleCandles: 2,
    analysisCandles: [{ timestampMs: (start - 4 * HOUR) * 1000, close: 100, high: 101, low: 99, open: 100 }],
    analysisPeriodSec: 4 * HOUR,
    candleCount: 1,
    buyDeltaDays: 14,
    sellDeltaDays: 7,
    percent: 100,
    underlying: 'ETH',
    analysisType: 'supertrend',
    nowSec: start + 3600,
    initialBalanceUsdc: 1000,
    analysisAt: async () => ({
      route: {
        structure: 'long-call',
        side: 'long',
        slot: 'call',
        entry: 100,
        invalidation: 90,
        pattern: 'trend',
      },
    }),
  })
  const closed = walked.ledger.find((row) => row.status === 'closed')
  assert.ok(closed)
  assert.equal(closed.optionPrice, 1.43)
  assert.equal(closed.reason, 'invalidation')
  assert.equal(walked.analysisCalls, 1)
})

test('a forced sale with no current bid uses the last stored bid', async () => {
  const start = 1_700_000_000
  const expiry = start + 20 * DAY_SECONDS
  const openedDay = Date.UTC(new Date(start * 1000).getUTCFullYear(), new Date(start * 1000).getUTCMonth(), new Date(start * 1000).getUTCDate()) / 1000
  const forceStart = openedDay + 2 * DAY_SECONDS
  let later = start
  while (later < forceStart) later += 1800
  const contract = {
    instrumentName: 'ETH-20260101-110-C',
    type: 'call',
    strike: 110,
    expiry,
    index: 100,
    bid: 0.5,
    ask: 1.2,
    mark: 0.5,
    iv: 0.5,
    delta: 0.3,
  }
  const bars = []
  for (let ts = start; ts <= later; ts += 1800) {
    bars.push({ timestampMs: ts * 1000, open: 100, high: 101, low: 99, close: 100 })
  }
  const walked = await walkBacktest({
    snapshots: [
      { ts: start, spot: 100, tickers: [contract] },
      { ts: later, spot: 100, tickers: [] },
    ],
    bars,
    analysisCandles: [{ timestampMs: (start - 4 * HOUR) * 1000, open: 100, high: 101, low: 99, close: 100 }],
    analysisPeriodSec: 4 * HOUR,
    candleCount: 1,
    buyDeltaDays: 14,
    sellDeltaDays: 1,
    percent: 100,
    underlying: 'ETH',
    analysisType: 'supertrend',
    nowSec: later + DAY_SECONDS,
    initialBalanceUsdc: 1000,
    analysisAt: async () => ({
      route: {
        structure: 'long-call',
        side: 'long',
        slot: 'call',
        entry: 100,
        invalidation: 90,
        pattern: 'trend',
      },
    }),
  })
  const closed = walked.ledger.find((row) => row.status === 'closed')
  assert.ok(closed)
  assert.equal(closed.reason, 'no-bid')
  assert.equal(closed.optionPrice, 0.5)
  assert.equal(closed.optionFill, 'last-bid')
  assert.equal(closed.optionFillTs, start)
})

test('a missing bid sells the held option at the last real bid', async () => {
  const start = 1_700_000_000
  const expiry = start + 20 * DAY_SECONDS
  const contract = {
    instrumentName: 'ETH-20260101-110-C',
    type: 'call',
    strike: 110,
    expiry,
    index: 100,
    bid: 1,
    ask: 1.2,
    mark: 5,
    iv: 0.5,
    delta: 0.3,
  }
  const walked = await walkBacktest({
    snapshots: [
      { ts: start, spot: 100, tickers: [contract] },
      { ts: start + 1800, spot: 100, tickers: [] },
    ],
    bars: [
      { timestampMs: start * 1000, open: 100, high: 101, low: 99, close: 100 },
      { timestampMs: (start + 1800) * 1000, open: 100, high: 101, low: 95, close: 98 },
    ],
    analysisCandles: [{ timestampMs: (start - 4 * HOUR) * 1000, open: 100, high: 101, low: 99, close: 100 }],
    analysisPeriodSec: 4 * HOUR,
    candleCount: 1,
    buyDeltaDays: 14,
    sellDeltaDays: 7,
    percent: 100,
    underlying: 'ETH',
    analysisType: 'supertrend',
    nowSec: start + 3600,
    initialBalanceUsdc: 1000,
    analysisAt: async () => ({
      route: {
        structure: 'long-call',
        side: 'long',
        slot: 'call',
        entry: 100,
        invalidation: 90,
        pattern: 'trend',
      },
    }),
  })
  const closed = walked.ledger.find((row) => row.status === 'closed')
  assert.ok(closed)
  assert.equal(closed.reason, 'no-bid')
  assert.equal(closed.optionPrice, 1)
  assert.equal(closed.optionFill, 'last-bid')
  assert.equal(closed.optionFillTs, start)
})

test('an in-the-money option with a dead bid below intrinsic is cashed at expiry', async () => {
  const start = 1_700_000_000
  const expiry = start + 2 * DAY_SECONDS
  const contract = {
    instrumentName: 'ETH-20260101-90-C',
    type: 'call',
    strike: 90,
    expiry,
    index: 100,
    bid: 8,
    ask: 10,
    mark: 8,
    iv: 0.5,
    delta: 0.8,
  }
  const walked = await walkBacktest({
    snapshots: [
      { ts: start, spot: 100, tickers: [contract] },
      { ts: start + 1800, spot: 100, tickers: [] },
      { ts: expiry, spot: 102, tickers: [] },
      { ts: expiry + 1800, spot: 99, settlementPrice: 105, tickers: [] },
    ],
    bars: [
      { timestampMs: start * 1000, open: 100, high: 101, low: 99, close: 100 },
      { timestampMs: (start + 1800) * 1000, open: 100, high: 101, low: 70, close: 100 },
    ],
    analysisCandles: [{ timestampMs: (start - 4 * HOUR) * 1000, open: 100, high: 101, low: 99, close: 100 }],
    analysisPeriodSec: 4 * HOUR,
    candleCount: 1,
    buyDeltaDays: 1,
    sellDeltaDays: 1,
    percent: 100,
    underlying: 'ETH',
    analysisType: 'supertrend',
    nowSec: expiry + 2 * HOUR,
    initialBalanceUsdc: 1000,
    analysisAt: async () => ({
      route: {
        structure: 'long-call',
        side: 'long',
        slot: 'call',
        entry: 80,
        invalidation: 70,
        pattern: 'trend',
      },
    }),
  })
  const closed = walked.ledger.filter((row) => row.status === 'closed')
  assert.equal(closed.length, 1)
  assert.equal(closed[0].reason, 'settlement')
  assert.equal(closed[0].optionFill, 'settlement')
  assert.equal(closed[0].optionPrice, 15)
  assert.equal(closed[0].settlementPrice, 105)
  assert.equal(closed[0].ts, expiry + 1800)
})

test('an open backtest row marks the latest bid and the intrinsic', async () => {
  const start = 1_700_000_000
  const contract = {
    instrumentName: 'ETH-20260101-90-C',
    type: 'call',
    strike: 90,
    expiry: start + 2 * DAY_SECONDS,
    index: 100,
    bid: 8,
    ask: 10,
    mark: 8,
    iv: 0.5,
    delta: 0.8,
  }
  const walked = await walkBacktest({
    snapshots: [
      { ts: start, spot: 100, tickers: [contract] },
      { ts: start + 1800, spot: 103, tickers: [] },
    ],
    bars: [
      { timestampMs: start * 1000, open: 100, high: 101, low: 99, close: 100 },
      { timestampMs: (start + 1800) * 1000, open: 102, high: 104, low: 101, close: 103 },
    ],
    analysisCandles: [{ timestampMs: (start - 4 * HOUR) * 1000, open: 100, high: 101, low: 99, close: 100 }],
    analysisPeriodSec: 4 * HOUR,
    candleCount: 1,
    buyDeltaDays: 1,
    sellDeltaDays: 1,
    percent: 100,
    underlying: 'ETH',
    analysisType: 'supertrend',
    nowSec: start + 3600,
    initialBalanceUsdc: 1000,
    analysisAt: async () => ({
      route: {
        structure: 'long-call',
        side: 'long',
        slot: 'call',
        entry: 80,
        invalidation: 70,
        pattern: 'trend',
      },
    }),
  })
  const open = walked.ledger.find((row) => row.status === 'open')
  assert.ok(open)
  assert.equal(open.latestBid, 8)
  assert.equal(open.intrinsic, 13)
  assert.equal(open.optionPrice, 13)
  assert.equal(open.optionFill, 'intrinsic')
  assert.equal(open.optionValue, Number((open.qty * 13).toFixed(2)))
  const opened = walked.ledger.find((row) => row.status === 'opened')
  assert.equal(opened.hedgeSize, 0)
})

test('listed instrument amounts keep each contract step and minimum', () => {
  const amounts = instrumentAmounts([
    { instrument_name: 'sol-20261211-80-C', amount_step: '0.1', minimum_amount: '1', is_active: true },
    { instrument_name: 'ETH-20261211-1600-C', amount_step: '0.01', minimum_amount: '0.1', is_active: false },
  ])
  assert.deepEqual(amounts.get('SOL-20261211-80-C'), { amountStep: 0.1, minimumAmount: 1 })
  assert.equal(amounts.has('ETH-20261211-1600-C'), false)
})

test('a settlement price matches the published expiry', () => {
  const prices = {
    expiries: [
      { expiry_date: '20261206', price: '1524.5', utc_expiry_sec: 1_764_000_000 },
      { expiry_date: '20261207', price: '1600', utc_expiry_sec: 1_764_086_400 },
    ],
  }
  assert.equal(settlementPriceFrom(prices, 1_764_000_000), 1524.5)
  assert.equal(settlementPriceFrom(prices, 1_764_000_001), null)
})

test('a dead bid at or above intrinsic still sells the last real bid', async () => {
  const start = 1_700_000_000
  const contract = {
    instrumentName: 'ETH-20260101-90-C',
    type: 'call',
    strike: 90,
    expiry: start + 20 * DAY_SECONDS,
    index: 100,
    bid: 12,
    ask: 10,
    mark: 12,
    iv: 0.5,
    delta: 0.8,
  }
  const walked = await walkBacktest({
    snapshots: [
      { ts: start, spot: 100, tickers: [contract] },
      { ts: start + 1800, spot: 100, tickers: [] },
    ],
    bars: [
      { timestampMs: start * 1000, open: 100, high: 101, low: 99, close: 100 },
      { timestampMs: (start + 1800) * 1000, open: 100, high: 101, low: 99, close: 100 },
    ],
    analysisCandles: [{ timestampMs: (start - 4 * HOUR) * 1000, open: 100, high: 101, low: 99, close: 100 }],
    analysisPeriodSec: 4 * HOUR,
    candleCount: 1,
    buyDeltaDays: 14,
    sellDeltaDays: 7,
    percent: 100,
    underlying: 'ETH',
    analysisType: 'supertrend',
    nowSec: start + 3600,
    initialBalanceUsdc: 1000,
    analysisAt: async () => ({
      route: {
        structure: 'long-call',
        side: 'long',
        slot: 'call',
        entry: 80,
        invalidation: 70,
        pattern: 'trend',
      },
    }),
  })
  const closed = walked.ledger.find((row) => row.status === 'closed')
  assert.ok(closed)
  assert.equal(closed.reason, 'no-bid')
  assert.equal(closed.optionPrice, 12)
  assert.equal(closed.optionFill, 'last-bid')
  assert.equal(closed.optionFillTs, start)
})

test('the opening cron note keeps the name and totals, and a change note does not repeat them', () => {
  const quiet = startMessage(
    [{ market: 'ETH', spot: 2450.126, smoothed: 2440.118, optionValue: 318.3, actions: [{ decision: 'nothing', reason: 'The buy is above the fair price.' }] }],
    { subaccountId: 124298, balance: 1000 },
  )
  assert.equal(quiet, [
    'trade-bot-derive-naked',
    'Subaccount 124298 collateral 1000.00 USDC',
    'ETH 2450.13 · smoothed 2440.12',
    'Options 318.30 USDC',
    'Total 1318.30 USDC',
    'No trade',
  ].join('\n'))
  const held = startMessage(
    [{
      market: 'ETH',
      spot: 1510.16,
      smoothed: 1488.2,
      optionValue: 85.34,
      live: [{ slot: 'call', strike: 1425, entry: 1483.51, invalidation: 1482, target: 1678.37 }],
      actions: [{ decision: 'nothing', reason: 'The open option stays. The target moves to the new idea.', slot: 'call', strike: 1425, entry: 1483.51, invalidation: 1482, target: 1678.37 }],
    }],
    { subaccountId: 124298, balance: 146.6 },
  )
  assert.match(held, /ETH 1510\.16 · smoothed 1488\.2\nCall entry 1483\.51 · invalidation 1482 · target 1678\.37/)
  assert.match(changeMessage([{
    market: 'ETH',
    actions: [{ decision: 'nothing', reason: 'The open option stays. The target moves to the new idea.', slot: 'call', entry: 1483.51, invalidation: 1482, target: 1678.37 }],
  }]), /Keeping the existing ETH call · entry 1483\.51 · invalidation 1482 · target 1678\.37/)
  assert.equal(changeMessage([{ market: 'ETH', actions: [{ decision: 'nothing', reason: 'The buy is above the fair price.' }] }]), '')

  const book = [{
    market: 'ETH',
    spot: 2450,
    optionValue: 20,
    actions: [
      { decision: 'open', reason: 'A new analysis candle is clear.', instrumentName: 'ETH-20261211-1600-C', qty: 0.44, price: 12.5, pattern: 'Bear Flag' },
      { decision: 'close', reason: 'strike', instrumentName: 'ETH-PERP', amount: 0.12, direction: 'buy' },
      { decision: 'nothing', reason: 'The open option stays. The target moves to the new idea.', slot: 'call', entry: 1483.51, invalidation: 1482, target: 1565 },
    ],
  }]
  assert.doesNotMatch(startMessage(book, { subaccountId: 124298, balance: 950.5 }), /No trade/)
  const changes = changeMessage(book)
  assert.match(changes, /Open ETH-20261211-1600-C qty 0.44 at 12.5 Bear Flag/)
  assert.match(changes, /Close ETH-PERP size 0.12 buy strike/)
  assert.match(changes, /Keeping the existing ETH call/)
  assert.doesNotMatch(changes, /trade-bot-derive-naked/)
  assert.doesNotMatch(changes, /Options/)
  assert.doesNotMatch(changes, /Total/)
  assert.doesNotMatch(changes, /2450/)

  const failed = startMessage(
    [{ market: 'ETH', error: 'The live book was not read.' }],
    { subaccountId: 124298, balance: 1000 },
  )
  assert.match(failed, /ETH unavailable · smoothed unavailable/)
  assert.match(failed, /Options unavailable/)
  assert.match(failed, /Total unavailable/)
  assert.doesNotMatch(failed, /No trade/)
  assert.match(changeMessage([{ market: 'ETH', error: 'The live book was not read.' }]), /ETH The live book was not read/)
})
