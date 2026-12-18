import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyBookStop,
  bookCoversSlot,
  stopByBookRequested,
} from '../extension/stop-book.js'

const anchor = 100
const atr = 10
const startAtrPct = 50

function at(minute, second = 0) {
  return Date.UTC(2026, 11, 18, 10, minute, second)
}

const desk = { invalidationOffsetMode: 'atr', invalidationOffsetPct: startAtrPct }

function book(fetchedAtMs, farEdge, notionalUsd = 1000) {
  return {
    fetchedAtMs,
    startAtrPct,
    markets: {
      BTC: {
        shortTargets: { farEdge, notionalUsd },
        longTargets: { farEdge: null, notionalUsd: 0 },
      },
    },
  }
}

test('stop-by-book defaults off and does not read a book', () => {
  assert.equal(stopByBookRequested(undefined), false)
  assert.equal(stopByBookRequested(false), false)
  assert.equal(stopByBookRequested('on'), true)
  const off = applyBookStop({
    enabled: false,
    mode: 'live',
    side: 'long',
    anchor,
    atr,
    market: 'BTC',
    book: null,
    nowMs: at(6),
    ...desk,
  })
  assert.equal(off.action, 'off')
  assert.equal(off.stop, anchor)
})

test('a long stop tightens from half an ATR toward the counter far edge', () => {
  const result = applyBookStop({
    enabled: true,
    mode: 'live',
    side: 'long',
    anchor,
    atr,
    market: 'BTC',
    book: book(at(4), 97),
    nowMs: at(6),
    ...desk,
  })
  assert.equal(result.action, 'tighten')
  assert.ok(result.stop > 95)
  assert.ok(result.stop < 97)
  assert.ok(result.stop <= 99.5)
  assert.match(result.reason, /80% counter target is 97 \(30% of one ATR/)
  assert.match(result.reason, /The stop is/)
})

test('a short stop tightens from half an ATR toward the counter far edge', () => {
  const stored = {
    fetchedAtMs: at(4),
    startAtrPct,
    markets: {
      BTC: {
        longTargets: { farEdge: 103, notionalUsd: 800 },
        shortTargets: { farEdge: null, notionalUsd: 0 },
      },
    },
  }
  const result = applyBookStop({
    enabled: true,
    mode: 'dry-run',
    side: 'short',
    anchor,
    atr,
    market: 'BTC',
    book: stored,
    nowMs: at(6),
    ...desk,
  })
  assert.match(result.reason, /80% counter target is 103 \(30% of one ATR/)
  assert.equal(result.action, 'tighten')
  assert.ok(result.stop < 105)
  assert.ok(result.stop > 103)
})

test('targets beyond the wide stop do not open', () => {
  const result = applyBookStop({
    enabled: true,
    mode: 'live',
    side: 'long',
    anchor,
    atr,
    market: 'BTC',
    book: book(at(4), 90),
    nowMs: at(6),
    ...desk,
  })
  assert.equal(result.action, 'skip')
  assert.match(result.reason, /80% counter target is 90 \(100% of one ATR/)
  assert.match(result.reason, /widest stop is 95 \(50% of one ATR/)
  assert.match(result.reason, /beyond that stop/)
})

test('a missing book and a book from the previous slot do not open', () => {
  const missing = applyBookStop({
    enabled: true,
    mode: 'live',
    side: 'long',
    anchor,
    atr,
    market: 'BTC',
    book: null,
    nowMs: at(6),
    ...desk,
  })
  assert.equal(missing.action, 'skip')
  assert.match(missing.reason, /not current/)
  assert.equal(bookCoversSlot(at(4), at(36)), false)
  const stale = applyBookStop({
    enabled: true,
    mode: 'live',
    side: 'long',
    anchor,
    atr,
    market: 'BTC',
    book: book(at(4), 97),
    nowMs: at(36),
    ...desk,
  })
  assert.equal(stale.action, 'skip')
})

test('an empty current book keeps the wide stop', () => {
  const result = applyBookStop({
    enabled: true,
    mode: 'live',
    side: 'long',
    anchor,
    atr,
    market: 'BTC',
    book: book(at(4), null, 0),
    nowMs: at(6),
    ...desk,
  })
  assert.match(result.reason, /no counter targets/)
  assert.match(result.reason, /50% of one ATR/)
  assert.equal(result.action, 'wide')
  assert.equal(result.stop, 95)
})

test('a missing ATR keeps the pattern stop', () => {
  const result = applyBookStop({
    enabled: true,
    mode: 'live',
    side: 'long',
    anchor,
    atr: null,
    market: 'BTC',
    book: book(at(4), 97),
    nowMs: at(6),
    ...desk,
  })
  assert.equal(result.action, 'anchor')
  assert.equal(result.stop, anchor)
})

test('a desk stop of 5 percent of ATR keeps the pattern stop', () => {
  const result = applyBookStop({
    enabled: true,
    mode: 'live',
    side: 'long',
    anchor,
    atr,
    market: 'BTC',
    book: null,
    nowMs: at(6),
    invalidationOffsetMode: 'atr',
    invalidationOffsetPct: 5,
  })
  assert.equal(result.action, 'anchor')
  assert.equal(result.stop, anchor)
  assert.match(result.reason, /5% of one ATR/)
  assert.match(result.reason, /pattern invalidation/)
})

test('a price-mode desk stop does not use the order book', () => {
  const result = applyBookStop({
    enabled: true,
    mode: 'live',
    side: 'long',
    anchor,
    atr,
    market: 'BTC',
    book: book(at(4), 90),
    nowMs: at(6),
    invalidationOffsetMode: 'price',
    invalidationOffsetPct: 1,
  })
  assert.equal(result.action, 'anchor')
  assert.equal(result.stop, anchor)
  assert.match(result.reason, /1% of price/)
})

test('backtest does not use the book', () => {
  const result = applyBookStop({
    enabled: true,
    mode: 'backtest',
    side: 'long',
    anchor,
    atr,
    market: 'BTC',
    book: null,
    nowMs: at(6),
  })
  assert.equal(result.action, 'off')
})

test('the book from minute 33 covers the minute 35 pattern slot', () => {
  assert.equal(bookCoversSlot(at(33), at(36)), true)
  assert.equal(bookCoversSlot(at(4), at(6)), true)
})
