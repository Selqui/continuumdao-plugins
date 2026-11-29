import assert from 'node:assert/strict'
import test from 'node:test'
import plugin from '../extension/index.js'
import { mapDeriveTicker } from '../extension/derivePublic.js'

test('the tool is registered without importing Derive', async () => {
  const names = []
  const imported = []
  await plugin({
    importDefi: async (specifier) => {
      imported.push(specifier)
      throw new Error(`import refused ${specifier}`)
    },
    registerTool(tool) {
      names.push(tool.name)
      assert.equal(typeof tool.execute, 'function')
      for (const key of ['underlyings', 'venues', 'derive', 'rysk', 'spreads']) {
        assert.equal(tool.parameters.properties[key].type, 'array')
        assert.ok(tool.parameters.properties[key].items)
      }
    },
  })
  assert.deepEqual(names, ['store_options_data'])
  assert.deepEqual(imported, [])
})

test('a ticker map keyed by name keeps expiry, mark, and delta', () => {
  const row = mapDeriveTicker('ETH-20261225-4500-P', {
    b: '1.2',
    a: '1.4',
    M: '1.3',
    I: '1627.6',
    option_pricing: { d: '-0.42', i: '0.55', g: '0.01', v: '0.2', t: '-0.01', r: '0.03', bi: '0.5', ai: '0.6' },
  })
  assert.equal(row.instrumentName, 'ETH-20261225-4500-P')
  assert.equal(row.optionType, 'P')
  assert.equal(row.strike, '4500')
  assert.equal(row.expiry, Date.UTC(2026, 11, 25, 8, 0, 0) / 1000)
  assert.equal(row.markPx, '1.3')
  assert.equal(row.indexPx, '1627.6')
  assert.equal(row.greeks.d, '-0.42')
  assert.equal(row.greeks.i, '0.55')
})
