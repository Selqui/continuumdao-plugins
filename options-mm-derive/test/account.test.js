import assert from 'node:assert/strict'
import test from 'node:test'
import { spendableCollateral, tradingSubaccount } from '../extension/account.js'
import { passNote } from '../extension/notify.js'

test('the first subaccount is used when tradingAccount is omitted', () => {
  assert.deepEqual(tradingSubaccount([124297, 124298], null), { subaccountId: 124297 })
})

test('tradingAccount selects the funded subaccount when it belongs to the KeyGen', () => {
  assert.deepEqual(tradingSubaccount([124297, 124298], 124298), { subaccountId: 124298 })
})

test('a tradingAccount outside this KeyGen is rejected', () => {
  const chosen = tradingSubaccount([124297, 124298], 9)
  assert.match(chosen.error, /124297, 124298/)
})

test('a cash deposit counts as available margin credit', () => {
  assert.equal(spendableCollateral({
    subaccountValue: '320',
    initialMargin: '320.05',
    freeOnEquity: '-0.05',
  }), 320.05)
})

test('missing initial margin falls back to free equity', () => {
  assert.equal(spendableCollateral({ freeOnEquity: '40' }), 40)
  assert.equal(spendableCollateral(null), 0)
})

test('the note names the subaccount the pass used', () => {
  const text = passNote('live', 0, [{ currency: 'ETH', actions: [], hedge: {} }], 124298)
  assert.match(text, /Subaccount 124298/)
})
