import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { openOptionsDatabase, optionsDatabaseFile } from '../optionsDb.js'

function writtenDatabase() {
  const root = mkdtempSync(join(tmpdir(), 'options-db-'))
  const file = optionsDatabaseFile(root)
  mkdirSync(join(root, 'data', 'databases'), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE option_snapshots (
    id INTEGER PRIMARY KEY,
    ts INTEGER NOT NULL,
    venue TEXT NOT NULL,
    underlying TEXT NOT NULL,
    document TEXT NOT NULL
  )`)
  const insert = db.prepare('INSERT INTO option_snapshots (ts, venue, underlying, document) VALUES (?, ?, ?, ?)')
  insert.run(10, 'derive', 'ETH', JSON.stringify({ ts: 10, venue: 'derive', underlying: 'ETH', tickers: [{ strike: 1 }] }))
  insert.run(20, 'derive', 'ETH', JSON.stringify({ ts: 20, venue: 'derive', underlying: 'ETH', tickers: [{ strike: 2 }] }))
  insert.run(20, 'rysk', 'BTC', JSON.stringify({ ts: 20, venue: 'rysk', underlying: 'BTC', tickers: [] }))
  db.close()
  return root
}

test('a missing database is reported and not created', () => {
  const root = mkdtempSync(join(tmpdir(), 'options-missing-'))
  assert.throws(() => openOptionsDatabase(root), /options database is missing/)
  assert.equal(existsSync(optionsDatabaseFile(root)), false)
  assert.throws(() => optionsDatabaseFile('relative/folder'), /absolute path/)
})

test('latest returns one snapshot and list counts the rows', () => {
  const root = writtenDatabase()
  const store = openOptionsDatabase(root)
  try {
    assert.equal(store.latest('Derive', 'eth').tickers[0].strike, 2)
    assert.equal(store.latest('derive', 'ETH', 10).tickers[0].strike, 1)
    assert.equal(store.latest('derive', 'BTC'), null)
    const rows = store.list()
    assert.equal(rows.length, 2)
    assert.equal(rows[0].snapshots, 2)
    assert.equal(rows[0].latest, 20)
    assert.equal(rows[1].underlying, 'BTC')
  } finally {
    store.close()
  }
})
