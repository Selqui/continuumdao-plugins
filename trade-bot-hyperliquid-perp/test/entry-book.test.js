import assert from 'node:assert/strict'
import test from 'node:test'
import {
  entryOfferBlock,
  l2BookSides,
  markStopBlock,
  offeredSizeAtLimit,
} from '../extension/entry-book.js'

const book = {
  bids: [
    { px: '100', sz: '2', n: 1 },
    { px: '99', sz: '5', n: 2 },
  ],
  asks: [
    { px: '101', sz: '0.4', n: 1 },
    { px: '102', sz: '8', n: 3 },
  ],
}

test('a long sees the ask at its entry and ignores a better or worse ask', () => {
  assert.equal(offeredSizeAtLimit(book, 'long', 101), 0.4)
  assert.equal(offeredSizeAtLimit(book, 'long', 102), 8)
  assert.equal(offeredSizeAtLimit(book, 'long', 100), 0)
})

test('a short sees the bid at its entry', () => {
  assert.equal(offeredSizeAtLimit(book, 'short', 100), 2)
  assert.equal(offeredSizeAtLimit(book, 'short', 101), 0)
})

test('an offer at least the order size skips the open', () => {
  const blocked = entryOfferBlock({ side: 'long', limitPx: 101, orderSize: 0.4, book })
  assert.equal(blocked.block, true)
  assert.match(blocked.reason, /offers 0\.4 at the entry 101/)
  assert.match(blocked.reason, /order is 0\.4/)
  const clear = entryOfferBlock({ side: 'long', limitPx: 101, orderSize: 0.5, book })
  assert.equal(clear.block, false)
  assert.equal(clear.offeredSize, 0.4)
})

test('a missing book read skips the open', () => {
  const blocked = entryOfferBlock({ side: 'short', limitPx: 100, orderSize: 1, readError: true })
  assert.equal(blocked.block, true)
  assert.match(blocked.reason, /could not be read/)
})

test('a long mark at or below the stop skips the open', () => {
  const blocked = markStopBlock({ side: 'long', mark: 47932, stop: 47932 })
  assert.equal(blocked.block, true)
  assert.match(blocked.reason, /mark 47932 is not above the stop 47932/)
  const through = markStopBlock({ side: 'long', mark: 47880, stop: 47932 })
  assert.equal(through.block, true)
  assert.match(through.reason, /mark 47880 is not above the stop 47932/)
  const clear = markStopBlock({ side: 'long', mark: 47955, stop: 47932 })
  assert.equal(clear.block, false)
})

test('a short mark at or above the stop skips the open', () => {
  const blocked = markStopBlock({ side: 'short', mark: 46000, stop: 46000 })
  assert.equal(blocked.block, true)
  assert.match(blocked.reason, /mark 46000 is not below the stop 46000/)
  const clear = markStopBlock({ side: 'short', mark: 45900, stop: 46000 })
  assert.equal(clear.block, false)
})

test('a missing mark read skips the open', () => {
  const blocked = markStopBlock({ side: 'long', stop: 47932, readError: true })
  assert.equal(blocked.block, true)
  assert.match(blocked.reason, /could not be read/)
})

test('an idea with no stop does not use the mark check', () => {
  const clear = markStopBlock({ side: 'long', mark: 100, stop: 0 })
  assert.equal(clear.block, false)
})

test('Hyperliquid levels are bids then asks', () => {
  const parsed = l2BookSides({
    levels: [
      [['100', '2', 1]],
      [['101', '0.4', 1]],
    ],
  })
  assert.equal(offeredSizeAtLimit(parsed, 'long', 101), 0.4)
  assert.equal(offeredSizeAtLimit(parsed, 'short', 100), 2)
})
