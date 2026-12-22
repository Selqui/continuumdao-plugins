import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import plugin, { showOptionsChart } from '../extension/index.js'

test('the tool is registered', async () => {
  const names = []
  await plugin({
    registerTool(tool) {
      names.push(tool.name)
      assert.equal(typeof tool.execute, 'function')
    },
  })
  assert.deepEqual(names, ['show_options_chart'])
})

test('show_options_chart requires a venue', async () => {
  await assert.rejects(
    () => showOptionsChart('/tmp', { chart: 'smile', underlying: 'ETH' }),
    /venue must be derive, rysk, or paradex/,
  )
})

test('show_options_chart reads a snapshot and returns a figure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'options-charts-'))
  try {
    mkdirSync(join(root, 'data', 'databases'), { recursive: true })
    const db = new DatabaseSync(join(root, 'data', 'databases', 'options.sqlite'))
    db.exec(`CREATE TABLE option_snapshots (
      id INTEGER PRIMARY KEY,
      ts INTEGER NOT NULL,
      venue TEXT NOT NULL,
      underlying TEXT NOT NULL,
      document TEXT NOT NULL
    )`)
    const document = {
      ts: 1_700_000_000,
      venue: 'derive',
      underlying: 'ETH',
      tickers: [
        { type: 'call', strike: 100, expiry: 1_700_000_000 + 86400, forward: 100, iv: 0.2, mark: 2, delta: 0.5, openInterest: 4 },
        { type: 'put', strike: 80, expiry: 1_700_000_000 + 86400, forward: 100, iv: 0.4, mark: 1, delta: -0.25, openInterest: 9 },
      ],
    }
    db.prepare('INSERT INTO option_snapshots (ts, venue, underlying, document) VALUES (?, ?, ?, ?)').run(
      document.ts,
      'derive',
      'ETH',
      JSON.stringify(document),
    )
    db.close()
    const figure = JSON.parse(await showOptionsChart(root, { chart: 'oiStrike', venue: 'derive', underlying: 'eth' }))
    assert.equal(figure.kind, 'continuum/figure/v1')
    assert.equal(figure.spec.mark, 'bar')
    assert.equal(figure.spec.data.values.length, 2)
    const prev = figure.controls.find((control) => control.id === 'prevSnapshot')
    assert.equal(prev.disabled, true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('show_options_chart reads a Paradex snapshot', async () => {
  const root = await mkdtemp(join(tmpdir(), 'options-charts-paradex-'))
  try {
    mkdirSync(join(root, 'data', 'databases'), { recursive: true })
    const db = new DatabaseSync(join(root, 'data', 'databases', 'options.sqlite'))
    db.exec(`CREATE TABLE option_snapshots (
      id INTEGER PRIMARY KEY,
      ts INTEGER NOT NULL,
      venue TEXT NOT NULL,
      underlying TEXT NOT NULL,
      document TEXT NOT NULL
    )`)
    const document = {
      ts: 1_700_000_000,
      venue: 'paradex',
      underlying: 'BTC',
      tickers: [
        { type: 'call', strike: 40000, expiry: 1_700_000_000 + 86400, forward: 45000, index: 45000, iv: 0.5, mark: 2000, delta: 0.5, openInterest: 6 },
        { type: 'put', strike: 40000, expiry: 1_700_000_000 + 86400, forward: 45000, index: 45000, iv: 0.55, mark: 800, delta: -0.4, openInterest: 3 },
      ],
    }
    db.prepare('INSERT INTO option_snapshots (ts, venue, underlying, document) VALUES (?, ?, ?, ?)').run(
      document.ts,
      'paradex',
      'BTC',
      JSON.stringify(document),
    )
    db.close()
    const figure = JSON.parse(await showOptionsChart(root, { chart: 'oiStrike', venue: 'paradex', underlying: 'btc' }))
    assert.equal(figure.kind, 'continuum/figure/v1')
    assert.equal(figure.spec.data.values.length, 2)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
