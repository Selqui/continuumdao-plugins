import assert from 'node:assert/strict'
import test from 'node:test'
import { tradingSubaccount } from '../extension/account.js'

test('the first subaccount is used when tradingAccount is omitted', () => {
  assert.deepEqual(tradingSubaccount([124297, 124298], null), { subaccountId: 124297 })
})

test('tradingAccount selects the funded subaccount when it belongs to the KeyGen', () => {
  assert.deepEqual(tradingSubaccount([124297, 124298], 124298), { subaccountId: 124298 })
})

test('a tradingAccount outside this KeyGen is rejected', () => {
  const picked = tradingSubaccount([124297], 124298)
  assert.match(picked.error, /124298/)
  assert.match(picked.error, /124297/)
})
