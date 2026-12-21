import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { shareOhlcvDatabase } from '../extension/databaseMode.js'
import { runOhlcvSync } from '../extension/sync.js'

function mode(path) {
  return statSync(path).mode & 0o7777
}

test('the database directory is setgid and the sqlite file is group-writable', () => {
  const root = mkdtempSync(join(tmpdir(), 'ohlcv-share-'))
  mkdirSync(join(root, 'data'))
  const dir = join(root, 'data', 'databases')
  mkdirSync(dir)
  const file = join(dir, 'ohlcv.sqlite')
  const journal = join(dir, 'ohlcv.sqlite-journal')
  writeFileSync(file, '')
  writeFileSync(journal, '')
  chmodSync(file, 0o644)
  chmodSync(journal, 0o644)
  const group = statSync(join(root, 'data')).gid

  const shared = shareOhlcvDatabase(root)

  assert.equal(mode(dir), 0o2770)
  assert.equal(mode(file), 0o660)
  assert.equal(mode(journal), 0o660)
  assert.equal(statSync(dir).gid, group)
  assert.equal(statSync(file).gid, group)
  assert.deepEqual(shared, { directory: '2770', file: '660', group, files: ['ohlcv.sqlite', 'ohlcv.sqlite-journal'] })
})

test('a sync shares the database after the file is created', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ohlcv-sync-share-'))
  mkdirSync(join(root, 'data'))
  const file = join(root, 'data', 'databases', 'ohlcv.sqlite')
  const hl = {
    async ensureOhlcvCandleDatabase() {
      mkdirSync(join(root, 'data', 'databases'), { recursive: true })
      writeFileSync(file, '')
      chmodSync(file, 0o644)
    },
    async syncOhlcvSeries() {
      return { pages: 0, gaps: [] }
    },
  }
  const result = await runOhlcvSync({
    hl,
    derive: {},
    paradex: {},
    arcus: {},
    gmx: {},
    uniswap: {},
    userFolder: root,
    yamlText: `
sources:
  hyperliquid:
    intervals: [1h]
    markets:
      - coin: ETH
`,
  })
  assert.equal(result.failures.length, 0)
  assert.equal(mode(join(root, 'data', 'databases')), 0o2770)
  assert.equal(mode(file), 0o660)
  assert.deepEqual(result.database.files, ['ohlcv.sqlite'])
})
