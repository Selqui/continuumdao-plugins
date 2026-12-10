import assert from 'node:assert/strict'
import test from 'node:test'
import { decide, settingsForAnalysis } from '../extension/index.js'

const candles = [
  { timestampMs: 1, open: 1, high: 2, low: 0.5, close: 1.5 },
  { timestampMs: 2, open: 1.5, high: 2.5, low: 1, close: 2 },
]
const longIdea = { status: 'clear', side: 'long', entry: { price: 2 } }
const settings = {
  maFastPeriod: 50,
  maSlowPeriod: 200,
  minConfidenceCandles: 0.8,
  fastPeriod: 12,
  slowPeriod: 26,
  signalPeriod: 9,
  pullbackBars: 2,
  crossLookback: 0,
}

const calls = []
let macdIdea = { status: 'clear', side: 'long' }
let macdError = ''
const pi = {
  async importMarket(specifier) {
    if (!String(specifier).includes('macd-crossover')) throw new Error(specifier)
    return {
      async analyzeMacdCrossover(input) {
        calls.push(input)
        if (macdError) return { ok: false, reason: macdError }
        return { ok: true, data: { analysis: { summary: 'macd' } } }
      },
    }
  },
}
const ideas = {
  tradeIdeaFromAnalyzeOutput() {
    return { ...macdIdea }
  },
}

function input(extra) {
  return {
    pi,
    ideas,
    primary: longIdea,
    analysisType: 'donchian_breakout',
    candles,
    settings,
    minConfidenceCandles: 0.8,
    position: null,
    ...extra,
  }
}

test('macd periods stay off moving averages and on macd crossover', () => {
  const averages = settingsForAnalysis('moving_averages', settings, 0.8)
  assert.equal(averages.fastPeriod, undefined)
  assert.equal(averages.slowPeriod, undefined)
  assert.equal(averages.signalPeriod, undefined)
  assert.equal(averages.pullbackBars, undefined)
  assert.equal(averages.crossLookback, undefined)
  assert.equal(averages.maFastPeriod, 50)
  assert.equal(averages.maSlowPeriod, 200)

  const macd = settingsForAnalysis('macd_crossover', settings, 0.8)
  assert.equal(macd.fastPeriod, 12)
  assert.equal(macd.slowPeriod, 26)
  assert.equal(macd.signalPeriod, 9)
  assert.equal(macd.pullbackBars, 2)
  assert.equal(macd.crossLookback, 0)
  assert.equal(macd.minConfidenceCandles, undefined)

  const nested = settingsForAnalysis('macd_crossover', {
    fastPeriod: 12,
    macdCrossover: { fastPeriod: 8, slowPeriod: 17, signalPeriod: 9, pullbackBars: 3, crossLookback: 1 },
  }, 0.8)
  assert.equal(nested.fastPeriod, 8)
  assert.equal(nested.slowPeriod, 17)
  assert.equal(nested.pullbackBars, 3)
  assert.equal(nested.crossLookback, 1)
  assert.equal(nested.macdCrossover, undefined)
})

test('an open position closes without a macd check', async () => {
  const before = calls.length
  const decision = await decide(input({ macdOn: true, position: 'short' }))
  assert.equal(decision.decision, 'close')
  assert.equal(calls.length, before)
})

test('macd crossover as the primary idea confirms itself', async () => {
  const before = calls.length
  const decision = await decide(input({ analysisType: 'macd_crossover', macdOn: true }))
  assert.equal(decision.decision, 'open')
  assert.equal(decision.side, 'long')
  assert.equal(calls.length, before)
})

test('a matching macd idea allows the open and receives the crossover periods', async () => {
  macdIdea = { status: 'clear', side: 'long' }
  const decision = await decide(input({ macdOn: true }))
  assert.equal(decision.decision, 'open')
  assert.equal(decision.side, 'long')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].fastPeriod, 12)
  assert.equal(calls[0].slowPeriod, 26)
  assert.equal(calls[0].signalPeriod, 9)
  assert.equal(calls[0].pullbackBars, 2)
  assert.equal(calls[0].crossLookback, 0)
  assert.equal(calls[0].minConfidenceCandles, undefined)
})

test('an opposite or unclear macd idea blocks the open', async () => {
  macdIdea = { status: 'clear', side: 'short' }
  const opposite = await decide(input({ macdOn: true }))
  assert.equal(opposite.decision, 'nothing')
  assert.equal(opposite.reason, 'MACD is on and does not confirm the open.')

  macdIdea = { status: 'unclear', side: 'long', unclearReason: 'No MACD/signal cross on this bar.' }
  const unclear = await decide(input({ macdOn: true }))
  assert.equal(unclear.decision, 'nothing')
  assert.equal(unclear.reason, 'MACD is on and does not confirm the open.')
})

test('a macd analysis failure is returned', async () => {
  macdError = 'MACD returned no series.'
  const decision = await decide(input({ macdOn: true }))
  assert.equal(decision.error, 'MACD returned no series.')
})
