/*
 * trade-bot-hyperliquid-perp
 *
 * One tool, perp_trade_decision. The caller passes a Hyperliquid market name.
 * A contract address is rejected. The name does not have to be a saved node asset.
 * Analysis settings are passed in. This file does not read trade-desk.yaml.
 * It never signs and never posts a multi-sign request.
 * Account notes and position actions share one KeyGen thread per address.
 * The root id is kept in .position-state.json. Later notes reply to that
 * root and do not open another.
 */

import { readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  entryOfferBlock,
  l2BookSides,
  markStopBlock,
} from './entry-book.js'
import {
  barTimeMs,
  barsSinceTrigger,
  closedBackThrough,
  closedRows,
  intervalMsFromHours,
  priceBeyond,
  offsetStop,
  reclaimBars,
  resolveSweepOpen,
  wickedThrough,
} from './sweep-entry.js'

const CHAIN_ID = 999

const ANALYSIS_TYPES = [
  'trend_structure',
  'elliott_waves',
  'key_levels',
  'key_level_fibonacci',
  'divergence',
  'range_volatility',
  'bollinger_bands',
  'donchian_breakout',
  'supertrend',
  'ichimoku',
  'z_score',
  'moving_averages',
  'chart_patterns',
  'momentum',
  'candlestick_patterns',
  'macd_crossover',
]

const ANALYSIS_LOAD = {
  trend_structure: ['chart/analysis/analyze-tools.js', 'analyzeTrendStructure', 'analyze_trend_structure'],
  elliott_waves: ['chart/analysis/elliott-waves-analyze-tools.js', 'analyzeElliottWavesTool', 'analyze_elliott_waves'],
  key_levels: ['chart/analysis/analyze-tools.js', 'analyzeKeyLevels', 'analyze_key_levels'],
  key_level_fibonacci: ['chart/analysis/analyze-tools.js', 'analyzeKeyLevelFibonacci', 'analyze_key_level_fibonacci'],
  divergence: ['chart/analysis/divergence-analyze-tools.js', 'analyzeDivergence', 'analyze_divergence'],
  range_volatility: ['chart/analysis/analyze-tools.js', 'analyzeRangeVolatility', 'analyze_range_volatility'],
  bollinger_bands: ['chart/analysis/bollinger-analyze-tools.js', 'analyzeBollingerBands', 'analyze_bollinger_bands'],
  donchian_breakout: ['chart/analysis/donchian-analyze-tools.js', 'analyzeDonchianBreakout', 'analyze_donchian_breakout'],
  supertrend: ['chart/analysis/supertrend-analyze-tools.js', 'analyzeSupertrend', 'analyze_supertrend'],
  ichimoku: ['chart/analysis/ichimoku-analyze-tools.js', 'analyzeIchimoku', 'analyze_ichimoku'],
  z_score: ['chart/analysis/z-score-analyze-tools.js', 'analyzeZScore', 'analyze_z_score'],
  moving_averages: ['chart/analysis/moving-averages-analyze-tools.js', 'analyzeMovingAverages', 'analyze_moving_averages'],
  chart_patterns: ['chart/analysis/chart-patterns-tools.js', 'analyzeChartPatterns', 'analyze_chart_patterns'],
  momentum: ['chart/analysis/analyze-tools.js', 'analyzeMomentum', 'analyze_momentum'],
  candlestick_patterns: ['chart/analysis/candlestick-patterns-tools.js', 'analyzeCandlestickPatterns', 'analyze_candlestick_patterns'],
  macd_crossover: ['chart/analysis/macd-crossover-analyze-tools.js', 'analyzeMacdCrossover', 'analyze_macd_crossover'],
}

const MACD_CROSSOVER_SETTING_KEYS = ['fastPeriod', 'slowPeriod', 'signalPeriod', 'pullbackBars', 'crossLookback']

const INTERVAL_HOURS = {
  '1m': 1 / 60,
  '3m': 3 / 60,
  '5m': 5 / 60,
  '15m': 15 / 60,
  '30m': 0.5,
  '1h': 1,
  '2h': 2,
  '4h': 4,
  '8h': 8,
  '12h': 12,
  '1d': 24,
  '3d': 72,
  '1w': 168,
  '1M': 720,
}

const loaders = new Map()

function num(value) {
  const n = typeof value === 'string' ? Number.parseFloat(value) : Number(value)
  return Number.isFinite(n) ? n : null
}

function isAddress(value) {
  return typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value.trim())
}

function asBool(value) {
  return value === true || value === 'true' || value === 1 || value === '1'
}

export const DEFAULT_MIN_CONFIDENCE_CANDLES = 0.8

function confidenceInRange(value) {
  const n = num(value)
  if (n == null || n < 0 || n > 1) return null
  return n
}

export function resolveMinConfidenceCandles(settings) {
  const fromSettings = settings && confidenceInRange(settings.minConfidenceCandles)
  if (fromSettings != null) return fromSettings
  return DEFAULT_MIN_CONFIDENCE_CANDLES
}

// fastPeriod and slowPeriod are also moving-average names. Those five keys
// are the macdCrossover desk lines, so only that analysis receives them.
export function settingsForAnalysis(analysisType, settings, minConfidenceCandles) {
  const next = settings && typeof settings === 'object' ? { ...settings } : {}
  const macdBlock = next.macdCrossover && typeof next.macdCrossover === 'object' ? next.macdCrossover : null
  delete next.macdCrossover
  const macdSettings = {}
  for (const key of MACD_CROSSOVER_SETTING_KEYS) {
    const fromBlock = macdBlock && macdBlock[key] != null ? macdBlock[key] : null
    const value = fromBlock != null ? fromBlock : next[key]
    if (value != null) macdSettings[key] = value
    delete next[key]
  }
  delete next.minConfidenceCandles
  if (analysisType === 'candlestick_patterns') {
    next.minConfidence = minConfidenceCandles
  }
  if (analysisType === 'macd_crossover') Object.assign(next, macdSettings)
  return next
}

function roundTo(value, decimals) {
  const places = Number.isInteger(decimals) && decimals >= 0 ? decimals : 6
  const factor = 10 ** places
  return (Math.round(value * factor) / factor).toFixed(places)
}

function lookbackDays(interval, candleCount) {
  const hours = INTERVAL_HOURS[interval] || 4
  return Math.max(1, Math.ceil((candleCount * hours) / 24) + 1)
}

// The first bars of the loaded series. A pattern that starts here is about to
// lose its left side. Fifteen bars matches the recency focus.
export const PATTERN_WINDOW_EDGE_BARS = 15

// Each extension is this fraction of the configured window. A pattern counts as
// large only while it covers more than half the window it was scanned on, so
// one jump to double drops a pattern that filled the previous window.
export const PATTERN_WINDOW_GROWTH = 0.1

export function patternTouchesWindowEdge(analysis, edgeBars = PATTERN_WINDOW_EDGE_BARS) {
  const patterns = analysis && Array.isArray(analysis.patterns) ? analysis.patterns : []
  return patterns.some((hit) => {
    const from = hit && hit.barSpan && Number(hit.barSpan.fromIndex)
    return Number.isFinite(from) && from <= edgeBars
  })
}

export function patternBarCount(hit) {
  const span = hit && hit.barSpan
  const from = span && Number(span.fromIndex)
  const to = span && Number(span.toIndex)
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return 0
  return to - from + 1
}

// A large pattern is one longer than half the window just scanned. Only that
// pattern, sitting on the left edge, asks for a longer window.
export function largePatternTouchesWindowEdge(analysis, windowBars, edgeBars = PATTERN_WINDOW_EDGE_BARS) {
  const window = Math.floor(Number(windowBars))
  if (!(window > 1)) return false
  const patterns = analysis && Array.isArray(analysis.patterns) ? analysis.patterns : []
  return patterns.some((hit) => {
    const from = hit && hit.barSpan && Number(hit.barSpan.fromIndex)
    return Number.isFinite(from) && from <= edgeBars && patternBarCount(hit) > window / 2
  })
}

// The next window is one growth step longer, and it never passes twice the
// configured count.
export function nextPatternWindowCount(configured, current) {
  const base = Math.floor(Number(configured))
  const now = Math.floor(Number(current))
  if (!(base > 1)) return now
  const cap = base * 2
  if (!(now > 0) || now >= cap) return Math.min(Math.max(now, base), cap)
  const step = Math.max(1, Math.round(base * PATTERN_WINDOW_GROWTH))
  return Math.min(cap, now + step)
}

function spansOverlap(left, right) {
  if (!(left && left.fromTimeSec > 0) || !(right && right.fromTimeSec > 0)) return true
  return left.fromTimeSec <= right.toTimeSec && right.fromTimeSec <= left.toTimeSec
}

export function governingContextFromIdea(idea, picture) {
  const setup = idea && idea.analysisSetup && idea.analysisSetup.setup
  if (!setup || !setup.pairedPatternName || setup.rewardDistance == null) return null
  const patterns = picture && Array.isArray(picture.patterns) ? picture.patterns : []
  const listed = patterns.some((pattern) => (
    pattern
    && pattern.name === setup.pairedPatternName
    && pattern.side === setup.side
  ))
  if (!listed) return null
  return {
    patternName: setup.pairedPatternName,
    side: setup.side,
    target: setup.targetPrice,
    rewardDistance: Number(setup.rewardDistance) || 0,
    fromTimeSec: setup.pairedFromTimeSec,
    toTimeSec: setup.pairedToTimeSec,
  }
}

export function ideaIsLargeContext(idea) {
  const setup = idea && idea.analysisSetup && idea.analysisSetup.setup
  return !!(setup && setup.contextOnly && !setup.pairedPatternNumber)
}

const LARGE_PATTERN_STOP = 'The large pattern is no longer there. The stop moves just beyond the price.'

// A quarter of one ATR beyond the live price. A short stop sits above that price.
// A long stop sits below it. The exchange rejects a stop the mark has already passed.
export const PICTURE_STOP_ATR_GAP = 0.25

export function pictureStopBeyondPrice(side, price, atr, gap = PICTURE_STOP_ATR_GAP) {
  const px = num(price)
  const range = num(atr)
  const fraction = num(gap)
  if ((side !== 'long' && side !== 'short') || !(px > 0) || !(range > 0) || !(fraction > 0)) return null
  const stop = side === 'short' ? px + range * fraction : px - range * fraction
  return stop > 0 ? stop : null
}

export function stopTightens(side, next, current) {
  const proposed = num(next)
  if (!(proposed > 0) || (side !== 'long' && side !== 'short')) return false
  const resting = num(current)
  if (!(resting > 0)) return true
  return side === 'short' ? proposed < resting : proposed > resting
}
const LARGE_PATTERN_TARGET = 'The target is reached.'
const LARGE_PATTERN_TARGET_OUT = 'The open perpetual stays in this direction. The target moves out with a larger pattern.'
const LARGE_PATTERN_TARGET_FOLLOW = 'The open perpetual stays in this direction. The target follows the large pattern that remains.'

function patternReward(pattern) {
  return Number(pattern && pattern.rewardDistance) || 0
}

function rankLargePatterns(patterns) {
  return patterns.slice().sort((a, b) => {
    const reward = patternReward(b) - patternReward(a)
    if (reward) return reward
    return (Number(b && b.barCount) || 0) - (Number(a && a.barCount) || 0)
  })
}

function sameStoredPattern(pattern, stored) {
  return !!pattern
    && pattern.name === stored.patternName
    && pattern.side === stored.side
    && spansOverlap(pattern, stored)
}

function contextFromLargePattern(pattern) {
  return {
    patternName: pattern.name,
    side: pattern.side,
    target: Number(pattern.targetPrice),
    rewardDistance: patternReward(pattern),
    fromTimeSec: pattern.fromTimeSec,
    toTimeSec: pattern.toTimeSec,
  }
}

function priceReachedTarget(side, lastClose, target) {
  const px = Number(target)
  const close = Number(lastClose)
  if (!(px > 0) || !(close > 0)) return false
  if (side === 'long') return close >= px
  if (side === 'short') return close <= px
  return false
}

function targetIsFurther(side, next, current) {
  const px = Number(next)
  const cur = Number(current)
  if (!(px > 0)) return false
  if (!(cur > 0)) return true
  return side === 'long' ? px > cur : px < cur
}

function targetBeyondEntry(side, entry, target) {
  const px = Number(target)
  const at = Number(entry)
  if (!(px > 0)) return false
  if (!(at > 0)) return true
  return side === 'long' ? px > at : px < at
}

function closeOnPicture(reason) {
  return { action: 'close', reason }
}

function retargetOnPicture(pattern, reason) {
  return { action: 'update-target', reason, context: contextFromLargePattern(pattern) }
}

// A same-direction large pattern moves the resting target and leaves the
// position open. The stop and the size stay. A nearer target leaves the
// resting target while the original pattern is still in the picture. When
// that pattern is gone, a same-direction large pattern that remains sets the
// target. With no large pattern left, one stop sits a small ATR gap beyond
// the current price and the position stays open. An opposite large pattern
// that is still in the picture leaves the stop and the capped target.
// Price at the target closes.
export function largePatternPositionExit(positionSide, lastClose, stored, picture, positionEntry) {
  if (!stored || !picture || !Array.isArray(picture.patterns)) return null
  if (positionSide !== 'long' && positionSide !== 'short') return null
  const patterns = picture.patterns.filter((pattern) => (
    pattern && (pattern.side === 'long' || pattern.side === 'short')
  ))
  const original = rankLargePatterns(patterns.filter((pattern) => sameStoredPattern(pattern, stored)))[0] || null
  const others = patterns.filter((pattern) => !sameStoredPattern(pattern, stored))
  if (!original) {
    const next = rankLargePatterns(patterns.filter((pattern) => (
      pattern.side === positionSide && targetBeyondEntry(positionSide, positionEntry, pattern.targetPrice)
    )))[0]
    if (!next) return { action: 'tighten-stop', reason: LARGE_PATTERN_STOP }
    if (priceReachedTarget(positionSide, lastClose, next.targetPrice)) return closeOnPicture(LARGE_PATTERN_TARGET)
    const reason = targetIsFurther(positionSide, next.targetPrice, stored.target)
      ? LARGE_PATTERN_TARGET_OUT
      : LARGE_PATTERN_TARGET_FOLLOW
    return retargetOnPicture(next, reason)
  }
  const opposite = others.some((pattern) => pattern.side !== positionSide)
  const top = rankLargePatterns(others.filter((pattern) => (
    pattern.side === positionSide && patternReward(pattern) > patternReward(stored)
  )))[0] || null
  if (opposite) {
    if (priceReachedTarget(positionSide, lastClose, stored.target)) return closeOnPicture(LARGE_PATTERN_TARGET)
    return null
  }
  if (top && top.side === positionSide && targetBeyondEntry(positionSide, positionEntry, top.targetPrice)) {
    const keepResting = !targetIsFurther(positionSide, top.targetPrice, stored.target)
    if (!keepResting) {
      if (priceReachedTarget(positionSide, lastClose, top.targetPrice)) return closeOnPicture(LARGE_PATTERN_TARGET)
      const reason = targetIsFurther(positionSide, top.targetPrice, stored.target)
        ? LARGE_PATTERN_TARGET_OUT
        : LARGE_PATTERN_TARGET_FOLLOW
      return retargetOnPicture(top, reason)
    }
  }
  if (
    targetBeyondEntry(positionSide, positionEntry, original.targetPrice)
    && targetIsFurther(positionSide, original.targetPrice, stored.target)
  ) {
    if (priceReachedTarget(positionSide, lastClose, original.targetPrice)) return closeOnPicture(LARGE_PATTERN_TARGET)
    return retargetOnPicture(original, LARGE_PATTERN_TARGET_OUT)
  }
  if (priceReachedTarget(positionSide, lastClose, stored.target)) return closeOnPicture(LARGE_PATTERN_TARGET)
  return null
}

export function analysisCandleSlice(candles, earlierCandles, endIndex, windowBars, targetBars) {
  const prefix = candles.slice(0, endIndex + 1)
  const target = Math.floor(Number(targetBars))
  if (!(target > prefix.length)) return prefix
  const configured = windowBars > 1 ? Math.floor(windowBars) : prefix.length
  const cap = configured > 1 ? configured * 2 : prefix.length
  const take = Math.min(cap, target)
  const widened = (Array.isArray(earlierCandles) ? earlierCandles : []).concat(prefix).slice(-take)
  return widened.length > prefix.length ? widened : prefix
}

function candleRows(candles) {
  return candles.map((bar) => ({
    timestampMs: num(bar.timestampMs ?? bar.t ?? bar.time),
    open: num(bar.open ?? bar.o),
    high: num(bar.high ?? bar.h),
    low: num(bar.low ?? bar.l),
    close: num(bar.close ?? bar.c),
  })).filter((bar) => bar.close != null && bar.high != null && bar.low != null)
}

function unrecognizedKeys(reason) {
  const text = String(reason || '')
  if (!/unrecognized key/i.test(text)) return []
  return [...text.matchAll(/['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g)].map((match) => match[1])
}

async function loadAnalysis(pi, analysisType) {
  if (loaders.has(analysisType)) return loaders.get(analysisType)
  const [specifier, exportName, toolName] = ANALYSIS_LOAD[analysisType]
  const mod = await pi.importMarket(specifier)
  const fn = mod[exportName]
  if (typeof fn !== 'function') {
    throw new Error(`Market module ${specifier} has no ${exportName}.`)
  }
  const loaded = { fn, toolName }
  loaders.set(analysisType, loaded)
  return loaded
}

async function runAnalysis(pi, ideas, analysisType, candles, settings, minConfidenceCandles) {
  const loaded = await loadAnalysis(pi, analysisType)
  const rows = candleRows(candles)
  const input = {
    toolResult: { ohlcv: { candles } },
    rows,
    allowRowsOnly: true,
    mergeLive: false,
    ...settingsForAnalysis(analysisType, settings, minConfidenceCandles),
  }
  let result = await loaded.fn(input)
  for (let attempt = 0; attempt < 8 && result && result.ok === false; attempt += 1) {
    const keys = unrecognizedKeys(result.reason)
    if (keys.length === 0) break
    for (const key of keys) delete input[key]
    result = await loaded.fn(input)
  }
  if (!result || result.ok === false) {
    return { error: result && result.reason ? result.reason : 'Analysis failed.' }
  }
  const analysis = result.data && result.data.analysis ? result.data.analysis : result.data
  const idea = ideas.tradeIdeaFromAnalyzeOutput(loaded.toolName, analysis, {
    symbol: analysisType,
    protocolId: 'hyperliquid',
  })
  const pattern = candlestickPatternName(analysis)
  if (pattern && idea && typeof idea === 'object') idea.candlestickPattern = pattern
  if (
    analysisType === 'candlestick_patterns' &&
    idea &&
    idea.status === 'clear' &&
    (idea.side === 'long' || idea.side === 'short')
  ) {
    const patternId = analysis && analysis.candlestickTradeSetup && analysis.candlestickTradeSetup.patternId
    const stop = candlestickInvalidation(idea.side, rows, patternId)
    if (stop != null) {
      idea.invalidation = { price: stop, label: idea.side === 'long' ? 'Pattern low' : 'Pattern high' }
    }
  }
  return { idea, analysis }
}

function candlestickPatternName(analysis) {
  const setup = analysis && analysis.candlestickTradeSetup
  if (!setup || setup.patternId == null || setup.patternId === 'none') return null
  const name = typeof setup.patternName === 'string' ? setup.patternName.trim() : ''
  return name || null
}

const CANDLESTICK_PATTERN_BARS = {
  engulfing: 2,
  harami: 2,
  piercing: 2,
  dark_cloud_cover: 2,
  morning_star: 3,
  evening_star: 3,
  three_white_soldiers: 3,
  three_black_crows: 3,
}

export function candlestickInvalidation(side, rows, patternId) {
  if (side !== 'long' && side !== 'short') return null
  const span = CANDLESTICK_PATTERN_BARS[patternId] || 1
  const end = rows.length - 1
  const start = end - (span - 1)
  if (start < 0) return null
  const entry = rows[end] && rows[end].close
  if (!(entry > 0)) return null
  let extreme = side === 'long' ? Infinity : -Infinity
  for (let i = start; i <= end; i += 1) {
    const bar = rows[i]
    const px = bar && (side === 'long' ? bar.low : bar.high)
    if (!(px > 0)) return null
    extreme = side === 'long' ? Math.min(extreme, px) : Math.max(extreme, px)
  }
  if (side === 'long' && extreme < entry) return extreme
  if (side === 'short' && extreme > entry) return extreme
  return null
}

function isClearSide(idea) {
  return Boolean(idea) && idea.status === 'clear' && (idea.side === 'long' || idea.side === 'short')
}

function levelPrice(level) {
  const px = level && num(level.price)
  return px != null && px > 0 ? px : null
}

function ideaEntryPrice(idea) {
  return levelPrice(idea && idea.entry)
}

export function barIncludesPrice(bar, price) {
  if (!bar || !(price > 0) || bar.low == null || bar.high == null) return false
  return bar.low <= price && price <= bar.high
}

const CLEAR_ENTRY_MISSED = 'Clear idea, entry not inside the bar.'
const SKIPPED_REASON_LIMIT = 5

export function skippedSummary(bars, analysisErrors, analysisError, reasonCounts) {
  const reasons = [...reasonCounts.entries()]
    .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
    .slice(0, SKIPPED_REASON_LIMIT)
    .map(([reason, count]) => ({ count, reason }))
  const skipped = { bars, analysisErrors, reasons }
  if (analysisError) skipped.analysisError = analysisError
  return skipped
}

export function protectiveLevels(side, entry, idea) {
  const invalidation = levelPrice(idea && idea.invalidation)
  const target = levelPrice(idea && idea.target)
  if (side === 'long') {
    return {
      invalidation: invalidation != null && invalidation < entry ? invalidation : null,
      target: target != null && target > entry ? target : null,
    }
  }
  if (side === 'short') {
    return {
      invalidation: invalidation != null && invalidation > entry ? invalidation : null,
      target: target != null && target < entry ? target : null,
    }
  }
  return { invalidation: null, target: null }
}

function pricesMatch(left, right) {
  if (!(left > 0) || !(right > 0)) return false
  return roundTo(left, 6) === roundTo(right, 6)
}

function ideaBarCount(idea) {
  const n = idea && idea.analysisSetup && idea.analysisSetup.setup && idea.analysisSetup.setup.barCount
  return Number.isFinite(n) && n > 0 ? n : null
}

// A same-direction idea may tighten the stop. It may move the target further
// only when its governing span is longer than the span that set the current
// target. A level the idea does not have is left as it is. The caller skips
// stop-to-entry, add, and remove on that run.
export function ideaLevelChange(side, positionEntry, idea, current, openedBarCount) {
  if (side !== 'long' && side !== 'short') return null
  const reference = ideaEntryPrice(idea) || (positionEntry > 0 ? positionEntry : 0)
  if (!(reference > 0)) return null
  const next = protectiveLevels(side, reference, idea)
  let stop = null
  if (next.invalidation != null && !pricesMatch(next.invalidation, current && current.stop)) {
    const currentStop = current && current.stop
    const tighter = !(currentStop > 0)
      || (side === 'long' && next.invalidation > currentStop)
      || (side === 'short' && next.invalidation < currentStop)
    if (tighter) stop = next.invalidation
  }
  let target = null
  if (next.target != null && !pricesMatch(next.target, current && current.target)) {
    const chartPattern = idea && idea.analysisSetup && idea.analysisSetup.kind === 'chart_pattern'
    if (!chartPattern) {
      target = next.target
    } else {
      const currentTarget = current && current.target
      const further = !(currentTarget > 0)
        || (side === 'long' ? next.target > currentTarget : next.target < currentTarget)
      const bars = ideaBarCount(idea)
      const opened = Number(openedBarCount)
      const mayExtend = !(currentTarget > 0) || (bars != null && opened > 0 && bars > opened)
      if (further && mayExtend) target = next.target
    }
  }
  if (stop == null && target == null) return null
  return { stop, target }
}

// Hyperliquid rests a perp price at 5 significant figures, then at most
// 6 - szDecimals decimal places. 45363.591 on BTC (szDecimals 5) rests at 45364.
function venuePrice(value, szDecimals) {
  const n = num(value)
  if (!(n > 0)) return null
  const sig = Number(n.toPrecision(5))
  if (!Number.isFinite(sig) || !(sig > 0)) return null
  const places = Number.isInteger(szDecimals) && szDecimals >= 0 && szDecimals <= 6 ? 6 - szDecimals : 6
  const factor = 10 ** places
  return Math.round(sig * factor) / factor
}

function venuePricesMatch(left, right, szDecimals) {
  const leftPx = venuePrice(left, szDecimals)
  const rightPx = venuePrice(right, szDecimals)
  return leftPx != null && leftPx === rightPx
}

function orderOid(order) {
  const oid = num(order && order.oid)
  return oid > 0 ? Math.trunc(oid) : 0
}

function orderSide(order) {
  const side = String(order && order.side || '').trim().toUpperCase()
  if (side === 'B' || side === 'BUY' || side === 'LONG') return 'long'
  if (side === 'A' || side === 'SELL' || side === 'SHORT') return 'short'
  if (order && order.isBuy === true) return 'long'
  if (order && order.isBuy === false) return 'short'
  return null
}

function isTriggerOrder(order) {
  if (!order) return false
  if (order.isPositionTpsl === true || order.isTrigger === true) return true
  const type = String(order.orderType || '').toLowerCase()
  if (type.includes('stop') || type.includes('take')) return true
  return num(order.triggerPx) > 0
}

function isRestingEntry(order) {
  if (!order || order.reduceOnly === true || isTriggerOrder(order)) return false
  if (!orderOid(order) || !(num(order.limitPx) > 0)) return false
  return orderSide(order) != null
}

function explicitChildren(entry, coinOrders) {
  const nested = Array.isArray(entry.children) ? entry.children : []
  const ids = new Set(nested.map((child) => orderOid(child)).filter((oid) => oid > 0))
  const linked = (coinOrders || []).filter((order) => ids.has(orderOid(order)))
  const byId = new Map()
  for (const child of [...nested, ...linked]) {
    const oid = orderOid(child)
    const key = oid || byId.size + 1
    byId.set(key, { ...(byId.get(key) || {}), ...child })
  }
  return [...byId.values()]
}

function bracketLevels(side, entryPx, children) {
  let stop = null
  let target = null
  for (const child of children || []) {
    const px = num(child.triggerPx) || num(child.limitPx)
    if (!(px > 0) || px === entryPx) continue
    if (side === 'long') {
      if (px < entryPx) stop = px
      else target = px
    } else if (side === 'short') {
      if (px > entryPx) stop = px
      else target = px
    }
  }
  return { stop, target }
}

function describeEntry(order, coinOrders) {
  const side = orderSide(order)
  const limit = num(order.limitPx)
  let children = explicitChildren(order, coinOrders)
  const entries = (coinOrders || []).filter(isRestingEntry)
  if (children.length === 0 && entries.length === 1) {
    const self = orderOid(order)
    children = coinOrders.filter((item) => orderOid(item) !== self && isTriggerOrder(item))
  }
  const levels = bracketLevels(side, limit, children)
  return {
    oid: orderOid(order),
    side,
    limit,
    stop: levels.stop,
    target: levels.target,
    size: num(order.sz) || num(order.origSz) || 0,
  }
}

function entryMatchesIdea(entry, idea, szDecimals) {
  if (!isClearSide(idea) || entry.side !== idea.side) return false
  const entryPx = ideaEntryPrice(idea)
  if (!venuePricesMatch(entry.limit, entryPx, szDecimals)) return false
  const levels = protectiveLevels(entry.side, entryPx, idea)
  if (levels.invalidation != null && !venuePricesMatch(entry.stop, levels.invalidation, szDecimals)) return false
  if (levels.target != null && !venuePricesMatch(entry.target, levels.target, szDecimals)) return false
  return true
}

function cancelAction(coin, entry) {
  const body = {
    kind: 'hyperliquid-perp',
    action: 'cancel',
    tool: 'ctm_hyperliquid_build_cancel_multisign',
    coin,
    oid: entry.oid,
    side: entry.side,
    limitPxHuman: roundTo(entry.limit, 6),
  }
  if (entry.stop != null) body.stopLossTriggerPxHuman = roundTo(entry.stop, 6)
  if (entry.target != null) body.takeProfitTriggerPxHuman = roundTo(entry.target, 6)
  return body
}

function cancelFromTrigger(coin, order) {
  const px = num(order.triggerPx) || num(order.limitPx)
  const type = String(order.orderType || '').toLowerCase()
  const body = {
    kind: 'hyperliquid-perp',
    action: 'cancel',
    tool: 'ctm_hyperliquid_build_cancel_multisign',
    coin,
    oid: orderOid(order),
  }
  if (!(px > 0)) return body
  if (type.includes('take')) body.takeProfitTriggerPxHuman = roundTo(px, 6)
  else if (type.includes('stop')) body.stopLossTriggerPxHuman = roundTo(px, 6)
  else body.limitPxHuman = roundTo(px, 6)
  return body
}

// A flat book can still have the unfilled entry. The same idea keeps that
// order. No clear idea keeps it too: the price may simply have left the entry.
// The same direction with a different entry, stop, or target cancels it and
// opens the new bracket on this run. The other direction cancels and waits.
export function planUnfilledEntries(orders, coin, idea, szDecimals) {
  const name = String(coin || '')
  const coinOrders = (orders || []).filter((order) => String(order.coin || '').toLowerCase() === name.toLowerCase())
  const entries = coinOrders.filter(isRestingEntry).map((order) => describeEntry(order, coinOrders))
  if (entries.length === 0) {
    const orphans = coinOrders.filter(isTriggerOrder)
    if (orphans.length === 0) return { hold: null, cancel: [], replace: null, reason: '' }
    return {
      hold: null,
      cancel: orphans.map((order) => cancelFromTrigger(name, order)),
      replace: null,
      reason: 'The resting stop and target have no entry, so they are cancelled.',
    }
  }
  if (!isClearSide(idea)) {
    const many = entries.length > 1
    return {
      hold: entries[0],
      cancel: [],
      replace: null,
      reason: many
        ? 'No clear trade idea. The resting orders stay.'
        : 'No clear trade idea. The resting order stays.',
    }
  }
  const matched = entries.filter((entry) => entryMatchesIdea(entry, idea, szDecimals))
  const hold = matched[0] || null
  const drop = entries.filter((entry) => entry !== hold)
  if (hold && drop.length === 0) {
    return { hold, cancel: [], replace: null, reason: 'A resting order already matches this idea.' }
  }
  if (hold) {
    const extra = drop.length === 1 ? 'The other resting order is cancelled.' : 'The other resting orders are cancelled.'
    return {
      hold,
      cancel: drop.map((entry) => cancelAction(name, entry)),
      replace: null,
      reason: `A resting order already matches this idea. ${extra}`,
    }
  }
  const sameSide = entries.every((entry) => entry.side === idea.side)
  if (sameSide) {
    const size = num(entries[0].size)
    const open = size > 0 ? openOrderFromIdea(name, idea, size, szDecimals) : null
    if (!open) {
      return {
        hold: entries[0],
        cancel: [],
        replace: null,
        reason: 'The new idea has no order to place. The resting order stays.',
      }
    }
    const { payload: _payload, ...flat } = open
    const many = entries.length > 1
    return {
      hold: null,
      cancel: entries.map((entry) => cancelAction(name, entry)),
      replace: { ...flat, action: 'open' },
      reason: many
        ? 'The resting orders stay in this direction. The entry, invalidation, and target move to the new idea.'
        : 'The resting order stays in this direction. The entry, invalidation, and target move to the new idea.',
    }
  }
  const many = entries.length > 1
  return {
    hold: null,
    cancel: entries.map((entry) => cancelAction(name, entry)),
    replace: null,
    reason: many
      ? 'The resting orders do not match this idea, so they are cancelled.'
      : 'The resting order does not match this idea, so it is cancelled.',
  }
}

export function cancelUnfilledEntries(orders, coin) {
  const name = String(coin || '')
  const coinOrders = (orders || []).filter((order) => String(order.coin || '').toLowerCase() === name.toLowerCase())
  const entries = coinOrders.filter(isRestingEntry).map((order) => describeEntry(order, coinOrders))
  return entries.map((entry) => cancelAction(name, entry))
}

const APEX_RETEST_PATTERNS = new Set([
  'symmetrical_triangle',
  'ascending_triangle',
  'descending_triangle',
  'pennant_bullish',
  'pennant_bearish',
  'rising_wedge',
  'falling_wedge',
])

const SPAN_RETEST_PATTERNS = new Set([
  'flag_bullish',
  'flag_bearish',
  'channel_up',
  'channel_down',
])

function barTimeSec(bar) {
  const raw = num(bar && (bar.timestampMs ?? bar.timeSec ?? bar.time))
  if (!(raw > 0)) return null
  return raw > 1e12 ? raw / 1000 : raw
}

export function intervalSecFromRows(rows) {
  const times = (rows || []).map(barTimeSec).filter((time) => time > 0)
  if (times.length < 2) return null
  const gap = times[times.length - 1] - times[times.length - 2]
  return gap > 0 ? gap : null
}

function atrPeriodFromSettings(settings) {
  const period = num(settings && settings.entryProximityAtrPeriod)
  return period != null && period >= 2 ? Math.round(period) : 14
}

export function averageTrueRange(rows, period = 14) {
  const bars = rows || []
  if (bars.length < period + 1) return null
  const ranges = []
  for (let i = 1; i < bars.length; i += 1) {
    const prev = bars[i - 1] && bars[i - 1].close
    const bar = bars[i]
    if (!(prev > 0) || !bar || !(bar.high > 0) || !(bar.low > 0)) continue
    ranges.push(Math.max(bar.high - bar.low, Math.abs(bar.high - prev), Math.abs(bar.low - prev)))
  }
  const window = ranges.slice(-period)
  if (window.length < period) return null
  return window.reduce((sum, value) => sum + value, 0) / window.length
}

function retestStopSettings(settings) {
  const source = settings && typeof settings === 'object' ? settings : {}
  const mode = String(source.breakStopMode || source.breakToleranceMode || 'price').toLowerCase() === 'atr'
    ? 'atr'
    : 'price'
  const stop = num(source.breakStopPct)
  const gate = num(source.breakTolerancePct)
  const pct = stop != null ? stop : (gate != null ? gate : 0.1)
  return { mode, pct }
}

function retestStopDistance(price, mode, pct, atr) {
  if (!(pct >= 0)) return null
  if (mode === 'atr') {
    if (!(atr > 0)) return null
    return Math.abs(atr) * (pct / 100)
  }
  if (!(price > 0)) return null
  return Math.abs(price) * (pct / 100)
}

function lineText(line) {
  return `${line && line.kind ? line.kind : ''} ${line && line.label ? line.label : ''}`.toLowerCase()
}

function usableLine(line) {
  const a = line && line.pointA
  const b = line && line.pointB
  const dt = num(b && b.timeSec) - num(a && a.timeSec)
  return num(a && a.timeSec) > 0 && num(b && b.timeSec) > 0 && num(a && a.price) > 0 && num(b && b.price) > 0 && dt !== 0
}

function toSegment(line) {
  return {
    pointA: { timeSec: num(line.pointA.timeSec), price: num(line.pointA.price) },
    pointB: { timeSec: num(line.pointB.timeSec), price: num(line.pointB.price) },
  }
}

export function segmentPriceAt(segment, timeSec) {
  if (!segment) return null
  const dt = segment.pointB.timeSec - segment.pointA.timeSec
  if (!Number.isFinite(dt) || dt === 0 || !Number.isFinite(timeSec)) return null
  const slope = (segment.pointB.price - segment.pointA.price) / dt
  const price = segment.pointA.price + slope * (timeSec - segment.pointA.timeSec)
  return price > 0 ? price : null
}

export function apexTimeSec(broken, other) {
  if (!broken || !other) return null
  const dtA = broken.pointB.timeSec - broken.pointA.timeSec
  const dtB = other.pointB.timeSec - other.pointA.timeSec
  if (!dtA || !dtB) return null
  const slopeA = (broken.pointB.price - broken.pointA.price) / dtA
  const slopeB = (other.pointB.price - other.pointA.price) / dtB
  const denom = slopeA - slopeB
  if (!Number.isFinite(denom) || Math.abs(denom) < 1e-12) return null
  const time = (
    other.pointA.price
    - broken.pointA.price
    + slopeA * broken.pointA.timeSec
    - slopeB * other.pointA.timeSec
  ) / denom
  return Number.isFinite(time) ? time : null
}

function boundaryPair(lines, side) {
  const usable = (lines || []).filter(usableLine).filter((line) => !lineText(line).includes('pole'))
  const upper = usable.filter((line) => line.kind === 'resistance' || /resistance|upper|rim/.test(lineText(line)))
  const lower = usable.filter((line) => line.kind === 'support' || /support|lower/.test(lineText(line)))
  const broken = side === 'long' ? upper[0] : lower[0]
  const other = side === 'long' ? lower[0] : upper[0]
  if (!broken || !other) return null
  return { broken: toSegment(broken), other: toSegment(other) }
}

function patternRecord(analysis, idea) {
  const setup = idea && idea.analysisSetup && idea.analysisSetup.setup
  const id = setup && setup.patternId
  const phase = setup && setup.entryPhase
  const found = []
  if (analysis && analysis.pattern) found.push(analysis.pattern)
  if (analysis && Array.isArray(analysis.patterns)) found.push(...analysis.patterns)
  const pattern = (id && found.find((item) => item && item.id === id)) || null
  return { id, phase, pattern }
}

export function buildRetestHold(analysis, idea, settings, latestBar, intervalSec, atr) {
  const { id, phase, pattern } = patternRecord(analysis, idea)
  if (!id || phase !== 'post_breakout_retest' || !pattern) return null
  const kind = APEX_RETEST_PATTERNS.has(id) ? 'apex' : (SPAN_RETEST_PATTERNS.has(id) ? 'flag' : null)
  if (!kind) return null
  const side = idea && idea.side
  if (side !== 'long' && side !== 'short') return null
  const pair = boundaryPair(pattern.lines, side)
  if (!pair) return null
  const now = barTimeSec(latestBar)
  if (!(now > 0) || !(intervalSec > 0)) return null
  const stop = retestStopSettings(settings)
  const span = Math.abs(pair.broken.pointB.timeSec - pair.broken.pointA.timeSec)
  const hold = {
    side,
    patternId: id,
    patternName: typeof pattern.name === 'string' ? pattern.name : id,
    kind,
    broken: pair.broken,
    other: pair.other,
    apexTimeSec: kind === 'apex' ? apexTimeSec(pair.broken, pair.other) : null,
    flagBars: kind === 'flag' ? Math.max(1, Math.round(span / intervalSec) + 1) : null,
    startedAtSec: now,
    intervalSec,
    stopMode: stop.mode,
    stopPct: stop.pct,
    target: levelPrice(idea && idea.target),
  }
  const projected = projectRetestHold(hold, latestBar, intervalSec, atr)
  if (projected.action === 'end') return { blocked: true, reason: projected.reason }
  if (projected.action !== 'update') return null
  return { hold, entry: projected.entry, stop: projected.stop }
}

function holdBarsSinceStart(hold, latestBar, bars) {
  const now = barTimeSec(latestBar)
  const source = Array.isArray(bars) && bars.length ? bars : [latestBar]
  const history = []
  for (const bar of source) {
    const time = barTimeSec(bar)
    if (!(time > 0) || !(now > 0) || time > now) continue
    if (hold.startedAtSec > 0 && time < hold.startedAtSec) continue
    history.push(bar)
  }
  if (now > 0 && !history.some((bar) => barTimeSec(bar) === now)) history.push(latestBar)
  return history
}

export function projectRetestHold(hold, latestBar, intervalSec, atr, bars) {
  const now = barTimeSec(latestBar)
  if (!hold || (hold.side !== 'long' && hold.side !== 'short') || !(now > 0) || !(intervalSec > 0)) {
    return { action: 'keep', reason: 'The retest line could not be timed.' }
  }
  const next = now + intervalSec
  if (hold.kind === 'apex' && hold.apexTimeSec != null && next >= hold.apexTimeSec) {
    return { action: 'end', reason: 'The next candle is past the apex, so the retest stop is not moved.' }
  }
  if (hold.kind === 'flag' && hold.flagBars > 0 && hold.startedAtSec > 0 && next - hold.startedAtSec > hold.flagBars * intervalSec) {
    return { action: 'end', reason: 'The retest has lasted longer than the pattern.' }
  }
  for (const bar of holdBarsSinceStart(hold, latestBar, bars)) {
    const time = barTimeSec(bar)
    const price = segmentPriceAt(hold.broken, time)
    if (price == null) {
      if (time === now) return { action: 'keep', reason: 'The broken line could not be priced.' }
      continue
    }
    const distance = retestStopDistance(price, hold.stopMode, hold.stopPct, atr)
    if (distance == null) {
      return { action: 'keep', reason: 'The retest stop needs an ATR, and none is available.' }
    }
    const stopAtBar = hold.side === 'long' ? price - distance : price + distance
    const throughStop = hold.side === 'long' ? bar.low <= stopAtBar : bar.high >= stopAtBar
    if (throughStop) return { action: 'end', reason: 'Price traded through the retest stop.' }
    if (hold.kind === 'flag' && hold.other) {
      const far = segmentPriceAt(hold.other, time)
      const throughFar = far != null && (hold.side === 'long' ? bar.low <= far : bar.high >= far)
      if (throughFar) return { action: 'end', reason: 'Price traded through the far side of the pattern.' }
    }
  }
  const nextPrice = segmentPriceAt(hold.broken, next)
  if (nextPrice == null) {
    return { action: 'keep', reason: 'The broken line could not be priced.' }
  }
  const nextDistance = retestStopDistance(nextPrice, hold.stopMode, hold.stopPct, atr)
  if (nextDistance == null) {
    return { action: 'keep', reason: 'The retest stop needs an ATR, and none is available.' }
  }
  const stop = hold.side === 'long' ? nextPrice - nextDistance : nextPrice + nextDistance
  if (hold.side === 'long' && !(stop < nextPrice)) {
    return { action: 'end', reason: 'The next-candle stop is not below the line.' }
  }
  if (hold.side === 'short' && !(stop > nextPrice)) {
    return { action: 'end', reason: 'The next-candle stop is not above the line.' }
  }
  return { action: 'update', entry: nextPrice, stop }
}

const BOUNCE_PATTERNS = new Set([
  'symmetrical_triangle',
  'ascending_triangle',
  'descending_triangle',
  'rising_wedge',
  'falling_wedge',
  'channel_up',
  'channel_down',
  'pennant_bullish',
  'pennant_bearish',
  'flag_bullish',
  'flag_bearish',
])

function swingLookbackFromSettings(settings) {
  const raw = num(settings && settings.swingLookback)
  if (raw != null && raw >= 2 && raw <= 20) return Math.round(raw)
  return 3
}

function limitProximitySettings(settings) {
  const source = settings && typeof settings === 'object' ? settings : {}
  const mode = String(source.limitProximityMode || 'price').toLowerCase() === 'atr' ? 'atr' : 'price'
  const given = num(source.limitProximityPct)
  const pct = given != null ? given : (mode === 'atr' ? 25 : 0.1)
  return { mode, pct }
}

function bounceNearLine(analysis, idea, bars) {
  const { id, phase, pattern } = patternRecord(analysis, idea)
  if (!id || phase !== 'inside_pattern' || !pattern || !BOUNCE_PATTERNS.has(id)) return null
  const side = idea && idea.side
  if (side !== 'long' && side !== 'short') return null
  const pair = boundaryPair(pattern.lines, side)
  if (!pair) return null
  const rows = (bars || []).filter((bar) => barTimeSec(bar) > 0 && bar.high != null && bar.low != null)
  if (!rows.length) return null
  return { side, line: pair.other, rows }
}

export function bounceNearLinePrice(analysis, idea, bars) {
  const near = bounceNearLine(analysis, idea, bars)
  if (!near) return null
  const price = segmentPriceAt(near.line, barTimeSec(near.rows[near.rows.length - 1]))
  return price > 0 ? price : null
}

export function bounceOffsetStop(analysis, idea, bars, atr, settings) {
  const near = bounceNearLine(analysis, idea, bars)
  const line = bounceNearLinePrice(analysis, idea, bars)
  if (!near || !(line > 0)) return null
  return offsetStop(near.side, line, atr, settings)
}

// A wick through the entry line means the bounce is already leaking. A print
// that only touches the line does not count, and the latest bar is not a
// previous bar. The returned price is the line itself.
export function bounceWickStop(analysis, idea, bars) {
  const near = bounceNearLine(analysis, idea, bars)
  if (!near || near.rows.length < 2) return null
  const start = Math.min(near.line.pointA.timeSec, near.line.pointB.timeSec)
  let wicked = false
  for (const bar of near.rows.slice(0, -1)) {
    const time = barTimeSec(bar)
    if (!(time >= start)) continue
    const level = segmentPriceAt(near.line, time)
    if (!(level > 0)) continue
    if (near.side === 'long' && bar.low < level) wicked = true
    if (near.side === 'short' && bar.high > level) wicked = true
    if (wicked) break
  }
  if (!wicked) return null
  return bounceNearLinePrice(analysis, idea, bars)
}

function applyBounceStop(idea, stop, close, label) {
  if (!idea || !(stop > 0)) return false
  const side = idea.side
  if (side !== 'long' && side !== 'short') return false
  let entry = ideaEntryPrice(idea)
  const inside = (price) => (side === 'long' ? price > stop : price < stop)
  if (!(entry > 0) || !inside(entry)) {
    if (!(close > 0) || !inside(close)) return false
    idea.entry = { ...(idea.entry || {}), price: close }
    entry = close
  }
  idea.invalidation = { ...(idea.invalidation || {}), price: stop, label: label || 'ATR offset' }
  return true
}

export function buildBounceWatch(analysis, idea, settings, latestBar) {
  const { id, phase, pattern } = patternRecord(analysis, idea)
  if (!id || phase !== 'inside_pattern' || !pattern || !BOUNCE_PATTERNS.has(id)) return null
  const side = idea && idea.side
  if (side !== 'long' && side !== 'short') return null
  const pair = boundaryPair(pattern.lines, side)
  if (!pair) return null
  const now = barTimeSec(latestBar)
  if (!(now > 0)) return null
  const proximity = limitProximitySettings(settings)
  const early = pattern.variant === 'early'
  const stop = retestStopSettings(settings)
  const fixedStop = num(idea && idea.invalidation && idea.invalidation.price)
  return {
    side,
    patternId: id,
    patternName: typeof pattern.name === 'string' ? pattern.name : id,
    entryLine: pair.other,
    farLine: pair.broken,
    startedAtSec: now,
    lookback: swingLookbackFromSettings(settings),
    proximityMode: proximity.mode,
    proximityPct: proximity.pct,
    ...(early && pair.other.pointA
      ? {
        early: true,
        nearSwing: { timeSec: pair.other.pointA.timeSec, price: pair.other.pointA.price },
        fixedStop,
        stopMode: stop.mode,
        stopPct: stop.pct,
      }
      : {}),
  }
}

function swingConfirmed(bars, index, lookback, extreme) {
  const useHigh = extreme === 'high' || extreme === 'long'
  const useLow = extreme === 'low' || extreme === 'short'
  if ((!useHigh && !useLow) || index < lookback || index + lookback >= bars.length) return false
  const bar = bars[index]
  for (let j = index - lookback; j <= index + lookback; j += 1) {
    if (j === index) continue
    const other = bars[j]
    if (!other) return false
    if (useHigh && other.high > bar.high) return false
    if (useLow && other.low < bar.low) return false
  }
  return true
}

// A candle that reaches the far line and the entry line covers the whole gap.
// That is one bar across both slopes, not a turn on the far side.
function candleSpansBothLines(bar, side, entryPrice, entryBand, farPrice, farBand) {
  if (side === 'long') {
    return bar.high >= farPrice - farBand && bar.low <= entryPrice + entryBand
  }
  return bar.low <= farPrice + farBand && bar.high >= entryPrice - entryBand
}

export function bounceFarTurn(watch, bars, atr, openTimeSec) {
  if (!watch || (watch.side !== 'long' && watch.side !== 'short') || !(openTimeSec > 0)) return null
  const lookback = watch.lookback >= 2 ? watch.lookback : 3
  const rows = (bars || []).filter((bar) => barTimeSec(bar) > 0 && bar.high != null && bar.low != null)
  let brokeFar = false
  for (let i = 0; i < rows.length; i += 1) {
    const bar = rows[i]
    const time = barTimeSec(bar)
    if (!(time > openTimeSec)) continue
    const far = segmentPriceAt(watch.farLine, time)
    const entry = segmentPriceAt(watch.entryLine, time)
    if (far == null || entry == null) continue
    if (watch.side === 'long' && !(far > entry)) continue
    if (watch.side === 'short' && !(far < entry)) continue
    const farBand = retestStopDistance(far, watch.proximityMode, watch.proximityPct, atr)
    const entryBand = retestStopDistance(entry, watch.proximityMode, watch.proximityPct, atr)
    if (farBand == null || entryBand == null) return null
    const swingReady = i >= lookback && i + lookback < rows.length && swingConfirmed(rows, i, lookback, watch.side)
    if (swingReady && !brokeFar) {
      const extreme = watch.side === 'long' ? bar.high : bar.low
      const onLine = watch.side === 'long'
        ? extreme >= far - farBand - 1e-8 && extreme <= far + farBand + 1e-8
        : extreme <= far + farBand + 1e-8 && extreme >= far - farBand - 1e-8
      const through = watch.side === 'long'
        ? extreme > far + farBand + 1e-8
        : extreme < far - farBand - 1e-8
      const spans = candleSpansBothLines(bar, watch.side, entry, entryBand, far, farBand)
      if (onLine && !spans) return { timeSec: time, price: extreme }
      if (through && !spans) brokeFar = true
    }
    if (!brokeFar || bar.close == null) continue
    const backInside = watch.side === 'long' ? bar.close < far : bar.close > far
    if (backInside) return { timeSec: time, price: bar.close }
  }
  return null
}

export function earlyBounceStop(watch, bars, latestBar, intervalSec, atr) {
  if (!watch || watch.early !== true || (watch.side !== 'long' && watch.side !== 'short')) return null
  const swing = watch.nearSwing
  if (!swing || !(swing.timeSec > 0) || !(swing.price > 0)) return null
  const interval = num(intervalSec)
  const now = barTimeSec(latestBar)
  if (!(interval > 0) || !(now > 0)) return null
  const lookback = watch.lookback >= 2 ? watch.lookback : 3
  const rows = (bars || []).filter((bar) => barTimeSec(bar) > 0 && bar.high != null && bar.low != null)
  const extreme = watch.side === 'long' ? 'low' : 'high'
  let second = null
  for (let i = lookback; i < rows.length - lookback; i += 1) {
    const time = barTimeSec(rows[i])
    if (!(time > swing.timeSec) || !swingConfirmed(rows, i, lookback, extreme)) continue
    second = { timeSec: time, price: rows[i][extreme] }
  }
  if (!second || second.timeSec === swing.timeSec) return null
  const entryLine = {
    pointA: { timeSec: swing.timeSec, price: swing.price },
    pointB: { timeSec: second.timeSec, price: second.price },
  }
  const line = segmentPriceAt(entryLine, now + interval)
  const distance = retestStopDistance(line, watch.stopMode, watch.stopPct, atr)
  if (line == null || !(distance > 0)) return null
  const stop = watch.side === 'long' ? line - distance : line + distance
  if (!(stop > 0)) return null
  return { stop, entryLine }
}

export function earlyBounceStopHit(watch, bars) {
  if (!watch || watch.early !== true || !(watch.fixedStop > 0)) return false
  if (watch.side !== 'long' && watch.side !== 'short') return false
  const rows = (bars || []).filter((bar) => barTimeSec(bar) > 0 && bar.high != null && bar.low != null)
  for (const bar of rows) {
    const time = barTimeSec(bar)
    if (!(time >= watch.startedAtSec)) continue
    if (watch.side === 'long' && bar.low <= watch.fixedStop + 1e-8) return true
    if (watch.side === 'short' && bar.high >= watch.fixedStop - 1e-8) return true
  }
  return false
}

export function ideaIsBounce(idea) {
  const setup = idea && idea.analysisSetup && idea.analysisSetup.setup
  return Boolean(setup && setup.entryPhase === 'inside_pattern')
}

const FLAG_BOUNCE_PATTERNS = new Set([
  'pennant_bullish',
  'pennant_bearish',
  'flag_bullish',
  'flag_bearish',
])

export function ideaIsFlagBounce(idea) {
  if (!ideaIsBounce(idea)) return false
  const setup = idea && idea.analysisSetup && idea.analysisSetup.setup
  return FLAG_BOUNCE_PATTERNS.has(setup && setup.patternId)
}

function flagBounceSpan(analysis, idea, bar, settings, atr) {
  const side = idea && idea.side
  const { pattern } = patternRecord(analysis, idea)
  const pair = pattern && (side === 'long' || side === 'short') ? boundaryPair(pattern.lines, side) : null
  if (!pair || !bar) return false
  const time = barTimeSec(bar)
  const far = segmentPriceAt(pair.broken, time)
  const entry = segmentPriceAt(pair.other, time)
  if (far == null || entry == null) return false
  if (side === 'long' && !(far > entry)) return false
  if (side === 'short' && !(far < entry)) return false
  const proximity = limitProximitySettings(settings)
  const farBand = retestStopDistance(far, proximity.mode, proximity.pct, atr)
  const entryBand = retestStopDistance(entry, proximity.mode, proximity.pct, atr)
  if (farBand == null || entryBand == null) {
    return side === 'long'
      ? bar.high >= far && bar.low <= entry
      : bar.low <= far && bar.high >= entry
  }
  return candleSpansBothLines(bar, side, entry, entryBand, far, farBand)
}

export function flagBounceNeedsWait(analysis, idea, bar, settings, atr) {
  if (!ideaIsFlagBounce(idea) || !bar) return { wait: false, reason: '' }
  const stop = levelPrice(idea && idea.invalidation)
  const through = wickedThrough(idea.side, bar, stop)
  const spanned = flagBounceSpan(analysis, idea, bar, settings, atr)
  if (!through && !spanned) return { wait: false, reason: '', stop }
  const reason = through && spanned
    ? 'traded through the stop and spanned both sides'
    : through
      ? 'traded through the stop'
      : 'spanned both sides'
  return { wait: true, through, spanned, reason, stop }
}

function closedInBounceDirection(side, bar) {
  const open = Number(bar && bar.open)
  const close = Number(bar && bar.close)
  if (!(open > 0) || !(close > 0)) return false
  if (side === 'long') return close > open
  if (side === 'short') return close < open
  return false
}

function flagBounceNote(input) {
  const state = input && input.state
  const stop = state && state.originalInvalidation
  const price = input && input.currentPrice
  const bars = reclaimBars(input && input.reclaimBars)
  const passed = Number(input && input.barsSinceTrigger) || 0
  const leak = state && state.leakReason ? state.leakReason : 'leaked'
  const levels = [
    stop > 0 ? `Stop ${stop}` : '',
    price > 0 ? `Current price ${price}` : '',
  ].filter(Boolean).join('. ')
  const tail = levels ? ` ${levels}.` : ''
  if (input && input.action === 'drop') {
    return `No later candle closed back through the stop in the bounce direction within ${bars} bars. The bounce was dropped.${tail}`
  }
  if (input && input.action === 'open') {
    return `A later candle closed back through the stop in the bounce direction. The bounce opens.${tail}`
  }
  if (input && input.beyond) {
    return `A later candle closed back through the stop in the bounce direction. Price is still through that stop. The bounce waits.${tail}`
  }
  return `The latest pennant or flag candle ${leak}. The trigger candle is candle 0. ${passed} of ${bars} bars have passed. The bounce waits for a later candle that closes back through that stop and closes in the bounce direction.${tail}`
}

export function resolveFlagBounceWait(input) {
  const rows = input && input.rows
  const nowMs = input && input.nowMs
  const intervalMs = input && input.intervalMs
  const currentPrice = input && input.currentPrice
  const bars = reclaimBars(input && input.reclaimBars)
  const closed = closedRows(rows, nowMs, intervalMs)
  const latest = closed.at(-1)
  let state = input && input.state && input.state.kind === 'flag-bounce' ? { ...input.state } : null
  if (!state) {
    if (!input || !input.canArm || !ideaIsFlagBounce(input.idea)) {
      return { action: 'none', state: null, reason: '' }
    }
    const leak = flagBounceNeedsWait(input.analysis, input.idea, latest, input.settings, input.atr)
    if (!leak.wait) return { action: 'none', state: null, reason: '' }
    const leakAtMs = barTimeMs(latest)
    if (!(leakAtMs > 0) || !(leak.stop > 0)) return { action: 'none', state: null, reason: '' }
    const target = levelPrice(input.idea && input.idea.target)
    state = {
      kind: 'flag-bounce',
      side: input.idea.side,
      originalEntry: ideaEntryPrice(input.idea),
      originalInvalidation: leak.stop,
      target: target > 0 ? target : null,
      signalAtMs: leakAtMs,
      leakAtMs,
      leakReason: leak.reason,
    }
    return {
      action: 'wait',
      state,
      reason: flagBounceNote({
        action: 'wait',
        state,
        currentPrice,
        reclaimBars: bars,
        barsSinceTrigger: 0,
      }),
    }
  }
  const stop = Number(state.originalInvalidation)
  for (const bar of closed) {
    const time = barTimeMs(bar)
    if (!(time > state.leakAtMs)) continue
    const through = wickedThrough(state.side, bar, stop)
    const spanned = input.analysis && input.idea
      ? flagBounceSpan(input.analysis, { ...input.idea, side: state.side }, bar, input.settings, input.atr)
      : false
    if (through || spanned) {
      state.leakAtMs = time
      state.leakReason = through && spanned
        ? 'traded through the stop and spanned both sides'
        : through
          ? 'traded through the stop'
          : 'spanned both sides'
    }
  }
  const laterClose = closed.find((bar) => {
    const time = barTimeMs(bar)
    return time > state.leakAtMs
      && closedBackThrough(state.side, bar.close, stop)
      && closedInBounceDirection(state.side, bar)
  })
  const passed = barsSinceTrigger(rows, state.signalAtMs, nowMs, intervalMs)
  if (!laterClose) {
    if (passed >= bars) {
      return {
        action: 'drop',
        state: null,
        reason: flagBounceNote({ action: 'drop', state, currentPrice, reclaimBars: bars }),
      }
    }
    return {
      action: 'wait',
      state,
      reason: flagBounceNote({
        action: 'wait',
        state,
        currentPrice,
        reclaimBars: bars,
        barsSinceTrigger: passed,
      }),
    }
  }
  if (priceBeyond(state.side, currentPrice, stop)) {
    return {
      action: 'wait',
      state,
      reason: flagBounceNote({ action: 'wait', beyond: true, state, currentPrice, reclaimBars: bars }),
    }
  }
  const idea = input.idea && ideaIsFlagBounce(input.idea)
    ? input.idea
    : {
      status: 'clear',
      side: state.side,
      entry: { price: state.originalEntry },
      invalidation: { price: stop },
      ...(state.target > 0 ? { target: { price: state.target } } : {}),
      analysisSetup: { setup: { entryPhase: 'inside_pattern', patternId: 'pennant_bullish' } },
    }
  return {
    action: 'open',
    state: null,
    idea,
    entry: ideaEntryPrice(idea),
    reason: flagBounceNote({ action: 'open', state, currentPrice, reclaimBars: bars }),
  }
}

function retestHoldKey(address, market) {
  const who = threadKey(address)
  const name = String(market || '').trim().toUpperCase()
  if (!who || !name) return ''
  return `${who}|${name}`
}

export async function readRetestHold(file, address, market) {
  const key = retestHoldKey(address, market)
  if (!key) return null
  const parsed = await readPositionState(file)
  const hold = parsed.retestHolds && parsed.retestHolds[key]
  return hold && typeof hold === 'object' ? hold : null
}

export async function readBounceWatch(file, address, market) {
  const key = retestHoldKey(address, market)
  if (!key) return null
  const parsed = await readPositionState(file)
  const watch = parsed.bounceWatches && parsed.bounceWatches[key]
  return watch && typeof watch === 'object' ? watch : null
}

export async function writeBounceWatch(file, address, market, watch) {
  const key = retestHoldKey(address, market)
  if (!key) return { ok: false, error: 'A bounce watch needs an address and a market.' }
  const parsed = await readPositionState(file)
  const watches = parsed.bounceWatches && typeof parsed.bounceWatches === 'object' ? parsed.bounceWatches : {}
  if (watch) watches[key] = watch
  else delete watches[key]
  parsed.bounceWatches = watches
  try {
    await writePositionState(file, parsed)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function readSweepEntry(file, address, market) {
  const key = retestHoldKey(address, market)
  if (!key) return null
  const parsed = await readPositionState(file)
  const hold = parsed.sweepEntries && parsed.sweepEntries[key]
  return hold && typeof hold === 'object' ? hold : null
}

export async function writeSweepEntry(file, address, market, hold) {
  const key = retestHoldKey(address, market)
  if (!key) return { ok: false, error: 'A waiting open needs an address and a market.' }
  const parsed = await readPositionState(file)
  const holds = parsed.sweepEntries && typeof parsed.sweepEntries === 'object' ? parsed.sweepEntries : {}
  if (hold) holds[key] = hold
  else delete holds[key]
  parsed.sweepEntries = holds
  try {
    await writePositionState(file, parsed)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function writeRetestHold(file, address, market, hold) {
  const key = retestHoldKey(address, market)
  if (!key) return { ok: false, error: 'A retest hold needs an address and a market.' }
  const parsed = await readPositionState(file)
  const holds = parsed.retestHolds && typeof parsed.retestHolds === 'object' ? parsed.retestHolds : {}
  if (hold) holds[key] = hold
  else delete holds[key]
  parsed.retestHolds = holds
  try {
    await writePositionState(file, parsed)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

function retestIdea(hold, entry, stop) {
  return {
    status: 'clear',
    side: hold.side,
    entry: { price: entry, label: 'next candle retest' },
    invalidation: { price: stop, label: 'next candle slope' },
    ...(hold.target > 0 ? { target: { price: hold.target } } : {}),
  }
}

// A bar that trades through the open idea's invalidation, target, or liquidation
// fills at that level, including when the print goes past it. If more than one
// is inside the bar, the level closer to the open is first. An equal distance
// fills at the worse price.
export function levelExitPrice(side, levels, bar) {
  if (!levels || !bar || (side !== 'long' && side !== 'short')) return null
  const open = bar.open != null ? bar.open : bar.close
  if (open == null) return null
  const hits = []
  const stop = levels.invalidation
  const target = levels.target
  const liquidation = levels.liquidation
  if (side === 'long') {
    if (stop != null && bar.low != null && bar.low <= stop) hits.push(stop)
    if (target != null && bar.high != null && bar.high >= target) hits.push(target)
    if (liquidation != null && bar.low != null && bar.low <= liquidation) hits.push(liquidation)
  } else {
    if (stop != null && bar.high != null && bar.high >= stop) hits.push(stop)
    if (target != null && bar.low != null && bar.low <= target) hits.push(target)
    if (liquidation != null && bar.high != null && bar.high >= liquidation) hits.push(liquidation)
  }
  let best = null
  let bestDist = Infinity
  for (const px of hits) {
    const dist = Math.abs(open - px)
    const adverse = best != null && dist === bestDist && (side === 'long' ? px < best : px > best)
    if (best == null || dist < bestDist || adverse) {
      best = px
      bestDist = dist
    }
  }
  return best
}

export function exitReason(levels, exitPrice) {
  if (!levels || !(exitPrice > 0)) return null
  for (const name of ['invalidation', 'target', 'liquidation']) {
    const px = levels[name]
    if (px == null || !(px > 0)) continue
    const tol = 1e-8 * Math.max(1, Math.abs(px))
    if (Math.abs(px - exitPrice) <= tol) return name
  }
  return null
}

// Hyperliquid: opening margin is notional / leverage, and collateral left over
// must cover 10% of notional (transfer_margin_required = max(initial margin, 0.1 * notional)).
// That caps notional at account * leverage / (1 + 0.1 * leverage). `percent` takes that fraction.
const HYPERLIQUID_COLLATERAL_RESERVE = 0.1

// A close is an IoC through the mark, so a stale candle close cannot rest on the wrong side.
export const CLOSE_SLIPPAGE = 0.01

export function closeLimitPrice(positionSide, mark, slippage = CLOSE_SLIPPAGE) {
  const px = num(mark)
  const band = Number(slippage)
  if (!(px > 0) || !(band >= 0) || (positionSide !== 'long' && positionSide !== 'short')) return null
  return positionSide === 'short' ? px * (1 + band) : px * (1 - band)
}

function orderClosesPosition(order, isLong) {
  const side = String(order && order.side || '').trim().toUpperCase()
  if (isLong) return side === 'A' || side === 'SELL'
  return side === 'B' || side === 'BUY'
}

function isRestingProtection(order) {
  if (!order) return false
  if (order.trailingStop) return true
  if (order.reduceOnly === true || order.isTrigger === true || order.isPositionTpsl === true) return true
  const type = String(order.orderType || '').toLowerCase()
  if (type.includes('stop') || type.includes('take') || type.includes('trailing')) return true
  return num(order.triggerPx) > 0
}

const CANCEL_MULTISIGN_TOOL = 'ctm_hyperliquid_build_cancel_multisign'
const CLOSE_MULTISIGN_TOOL = 'ctm_hyperliquid_build_close_multisign'
const CORE_WRITER_BATCH_TOOL = 'ctm_hyperliquid_build_core_writer_batch_multisign'

function coreWriterStepFromAction(action) {
  if (action.tool === CANCEL_MULTISIGN_TOOL) {
    return { action: 'cancel', coin: action.coin, oid: action.oid }
  }
  return {
    action: 'close',
    coin: action.coin,
    isLong: action.isLong,
    limitPxHuman: action.limitPxHuman,
    szHuman: action.szHuman,
    tif: action.tif || 'ioc',
  }
}

// Several CoreWriter cancels and a close are one sign request. The batch
// assigns consecutive nonces. A single cancel or close stays on its own tool.
export function packCoreWriterBatch(actions) {
  const list = Array.isArray(actions) ? actions : []
  const packed = []
  let run = []
  const flush = () => {
    if (run.length >= 2) {
      packed.push({
        kind: 'hyperliquid-perp',
        action: 'batch',
        tool: CORE_WRITER_BATCH_TOOL,
        steps: run.map(coreWriterStepFromAction),
      })
    } else {
      packed.push(...run)
    }
    run = []
  }
  for (const action of list) {
    if (action && (action.tool === CANCEL_MULTISIGN_TOOL || action.tool === CLOSE_MULTISIGN_TOOL)) run.push(action)
    else {
      flush()
      packed.push(action)
    }
  }
  flush()
  return packed
}

function signaturePayload(actions) {
  const packed = packCoreWriterBatch(actions)
  const first = packed[0]
  if (!first) return { actions: [] }
  return { actions: [first], ...first }
}

// Cancels every resting stop and target that would close this position, then
// an IoC at the mark plus slippage. A triggered stop-limit is one of those cancels.
export function planThesisClose(args) {
  const coin = String(args.coin || '')
  const positionSide = args.positionSide
  const isLong = positionSide === 'long'
  const limit = closeLimitPrice(positionSide, args.mark, args.slippage)
  const close = {
    kind: 'hyperliquid-perp',
    action: 'close',
    tool: 'ctm_hyperliquid_build_close_multisign',
    coin,
    side: positionSide,
    isLong,
    limitPxHuman: limit != null ? roundTo(limit, 6) : '',
    szHuman: roundTo(args.positionSize, args.szDecimals),
    tif: 'ioc',
    reduceOnly: true,
  }
  const cancels = []
  const seen = new Set()
  for (const order of args.orders || []) {
    if (String(order.coin || '').toLowerCase() !== coin.toLowerCase()) continue
    if (!orderClosesPosition(order, isLong)) continue
    if (!isRestingProtection(order)) continue
    const oid = orderOid(order)
    if (!oid || seen.has(oid)) continue
    seen.add(oid)
    cancels.push(cancelFromTrigger(coin, order))
  }
  const actions = packCoreWriterBatch([...cancels, close])
  return { actions, close }
}

// Retry while the position is still open, unless a new idea is that same direction.
export function shouldRetryUnfilledClose(pending, positionSide, ideaSide) {
  if (positionSide !== 'long' && positionSide !== 'short') return false
  if (!pending || pending.side !== positionSide) return false
  if (ideaSide === positionSide) return false
  return true
}

// The opening candle counts as none passed. 1 keeps the position through that
// candle. The next candle can change direction. 0 allows a change on the opening candle.
export const DEFAULT_NO_SALE_CANDLES = 1

export function parseNoSaleCandles(value) {
  if (value == null || value === '') return { candles: DEFAULT_NO_SALE_CANDLES }
  const text = String(value).trim()
  if (!/^(0|[1-9]\d*)$/.test(text)) {
    return { error: 'no-sale-candles must be a whole number of candles.' }
  }
  return { candles: Number(text) }
}

export function parseReclaimBars(value) {
  if (value == null || value === '') return { bars: 0 }
  const text = String(value).trim()
  if (!/^[1-9]\d*$/.test(text)) {
    return { error: 'reclaim must be a whole number of bars, at least 1.' }
  }
  return { bars: Number(text) }
}

// Candles from the one that contains the fill to the latest candle. A fill
// before this window has already passed every candle in it.
export function candlesSinceOpen(openMs, candles) {
  const opened = Number(openMs) || 0
  if (!(opened > 0)) return null
  const times = []
  for (const bar of candles || []) {
    const stamp = num(bar && (bar.timestampMs ?? bar.t ?? bar.time))
    if (stamp > 0) times.push(stamp)
  }
  if (times.length === 0) return null
  let openAt = -1
  for (let i = 0; i < times.length; i += 1) {
    if (times[i] <= opened) openAt = i
  }
  if (openAt < 0) return times.length
  return times.length - 1 - openAt
}

function fillPositionDelta(row) {
  const size = num(row && row.sz)
  if (!(size > 0)) return null
  const side = String(row && row.side || '').trim().toUpperCase()
  if (side === 'B' || side === 'BUY') return size
  if (side === 'A' || side === 'SELL') return -size
  const dir = String(row && row.dir || '').trim().toLowerCase()
  if (dir === 'open long' || dir === 'close short') return size
  if (dir === 'open short' || dir === 'close long') return -size
  return null
}

// The fill that took the book from flat to this side. A later add stays on that open.
export function positionOpenTimeMs(fills, coin, side) {
  if (side !== 'long' && side !== 'short') return 0
  const name = String(coin || '').toLowerCase()
  const rows = (fills || [])
    .filter((row) => String(row && row.coin || '').toLowerCase() === name)
    .filter((row) => (Number(row && row.time) || 0) > 0)
    .sort((a, b) => (Number(a.time) || 0) - (Number(b.time) || 0) || (Number(a.tid) || 0) - (Number(b.tid) || 0))
  let openMs = 0
  let size = 0
  for (const row of rows) {
    const delta = fillPositionDelta(row)
    if (delta == null) continue
    const start = num(row.startPosition)
    const before = start != null ? start : size
    const after = before + delta
    const flat = (value) => Math.abs(value) < 1e-9
    if (flat(before) && !flat(after)) openMs = Number(row.time)
    size = flat(after) ? 0 : after
    if (size === 0) openMs = 0
  }
  if (side === 'long' && size > 0) return openMs
  if (side === 'short' && size < 0) return openMs
  return 0
}

// An opposite idea stays a nothing decision until enough candles have passed.
// A missing open time stays as well, so a close is not sent without the count.
export function applyNoSaleCandles(decision, candlesSince, noSaleCandles) {
  const guard = Number.isInteger(noSaleCandles) && noSaleCandles >= 0 ? noSaleCandles : DEFAULT_NO_SALE_CANDLES
  if (!decision || decision.error || decision.decision !== 'close') return { decision, held: false }
  if (!(guard > 0)) return { decision, held: false }
  const since = Number.isInteger(candlesSince) && candlesSince >= 0 ? candlesSince : null
  if (since != null && since >= guard) return { decision, held: false }
  const passed = since == null ? 0 : since
  return {
    held: true,
    decision: {
      ...decision,
      decision: 'nothing',
      reason: `The open perpetual stays. ${passed} of ${guard} no-sale candles have passed.`,
    },
  }
}

export function tradableNotional(accountValue, percent, leverage) {
  if (!(accountValue > 0) || !(leverage >= 1) || !(percent > 0)) return 0
  const maxNotional = accountValue * leverage / (1 + HYPERLIQUID_COLLATERAL_RESERVE * leverage)
  return maxNotional * (percent / 100)
}

export function liquidationPrice(side, entry, leverage) {
  if (!(entry > 0) || !(leverage >= 1)) return null
  if (side === 'long') return entry * (1 - 1 / leverage)
  if (side === 'short') return entry * (1 + 1 / leverage)
  return null
}

export function parseLeverageLabel(label) {
  const match = String(label || '').match(/(\d+(?:\.\d+)?)x/i)
  const leverage = match ? Number(match[1]) : null
  return leverage != null && leverage >= 1 ? leverage : null
}

export const ACCOUNT_STATUS_TITLE = 'Hyperliquid account'
export const PLUGIN_NAME = 'trade-bot-hyperliquid-perp'

function pluginMessage(body) {
  const text = String(body || '').trim()
  if (!text) return ''
  return `${PLUGIN_NAME}\n${text}`
}

export function messageRequested(value) {
  if (asBool(value)) return true
  if (typeof value !== 'string') return false
  const word = value.trim().toLowerCase()
  return word === 'on' || word === 'message'
}

export function keyGenArgument(value) {
  if (value == null || value === false || value === '') return { id: '' }
  const text = String(value).trim()
  if (!text) return { id: '' }
  if (isAddress(text)) return { error: 'keygen is a KeyGen id, not an Ethereum address.' }
  return { id: text }
}

export async function resolvePluginKeyGen(pi, keyGenId) {
  const id = String(keyGenId || '').trim()
  if (!id) return { address: pi.preferredKeyGenAddress(), keyGenId: '' }
  if (!pi || typeof pi.keyGenEthereumAddress !== 'function') {
    throw new Error('This node cannot look up a KeyGen id. Omit keygen to use the preferred KeyGen.')
  }
  const resolved = await pi.keyGenEthereumAddress(id)
  const address = resolved && String(resolved.address || '').trim()
  if (!address) throw new Error('That KeyGen has no Ethereum address.')
  return { address, keyGenId: String((resolved && resolved.keyGenId) || id).trim() }
}

export function formatUsdAmount(value) {
  const n = num(value)
  return (n == null ? 0 : n).toFixed(2)
}

export function formatSignedUsd(value) {
  const n = num(value)
  const amount = n == null ? 0 : n
  const text = Math.abs(amount).toFixed(2)
  if (amount > 0) return `+${text}`
  if (amount < 0) return `-${text}`
  return text
}

export function sumUnrealisedPnl(positions) {
  let total = 0
  for (const row of positions || []) {
    const n = num(row && (row.unrealizedPnlUsd ?? row.unrealizedPnl))
    if (n != null) total += n
  }
  return total
}

const FILL_LOOKBACK_MS = 24 * 60 * 60 * 1000

function fillStateKey(address, market) {
  return `${threadKey(address)}|${String(market || '').trim().toLowerCase()}`
}

export function venueClosesFromFills(fills, coin, sinceMs) {
  const name = String(coin || '').toLowerCase()
  const since = Number(sinceMs) || 0
  const rows = (fills || []).filter((row) => {
    if (String(row && row.coin || '').toLowerCase() !== name) return false
    return (Number(row.time) || 0) > since
  })
  const groups = new Map()
  for (const row of rows) {
    const dir = String(row.dir || '')
    if (!dir.startsWith('Close')) continue
    const px = num(row.px)
    const sz = num(row.sz)
    if (!(px > 0) || !(sz > 0)) continue
    const side = dir.includes('Short') ? 'short' : 'long'
    const key = row.oid != null ? String(row.oid) : `${side}:${row.time}`
    const group = groups.get(key) || { side, notional: 0, sz: 0, closedPnl: 0, time: 0 }
    group.notional += px * sz
    group.sz += sz
    group.closedPnl += num(row.closedPnl) || 0
    group.time = Math.max(group.time, Number(row.time) || 0)
    groups.set(key, group)
  }
  const ordered = [...groups.values()].sort((a, b) => a.time - b.time)
  let afterMs = since
  return ordered.map((group) => {
    const entry = openFillPrice(rows, group.side, afterMs, group.time)
    afterMs = group.time
    return {
      side: group.side,
      price: group.notional / group.sz,
      closedPnl: group.closedPnl,
      time: group.time,
      ...(entry ? { entry } : {}),
    }
  })
}

function openFillPrice(rows, side, afterMs, closeTime) {
  const dir = side === 'short' ? 'Open Short' : 'Open Long'
  let notional = 0
  let sz = 0
  for (const row of rows) {
    if (String(row.dir || '') !== dir) continue
    const time = Number(row.time) || 0
    if (time <= afterMs || time > closeTime) continue
    const px = num(row.px)
    const size = num(row.sz)
    if (!(px > 0) || !(size > 0)) continue
    notional += px * size
    sz += size
  }
  return sz > 0 ? notional / sz : null
}

export function newestFillTime(fills, coin) {
  const name = String(coin || '').toLowerCase()
  let latest = 0
  for (const row of fills || []) {
    if (String(row && row.coin || '').toLowerCase() !== name) continue
    const time = Number(row.time) || 0
    if (time > latest) latest = time
  }
  return latest
}

export function selectUnreportedCloses(closes, pending) {
  if (!pending || !pending.side) return closes || []
  const at = Number(pending.atMs) || 0
  return (closes || []).filter((close) => !(close.side === pending.side && close.time >= at))
}

function restingOrderSentences(orders) {
  return (orders || []).map((order) => unfilledOrderLine({
    market: order.market,
    side: order.side,
    entry: formatTradePrice(order.entry),
    stop: formatTradePrice(order.stop),
    target: formatTradePrice(order.target),
  }, 'resting')).filter(Boolean)
}

export function accountPositionLine(position) {
  const market = String((position && position.market) || '').trim()
  const price = formatTradePrice(position && position.price)
  const orders = restingOrderSentences(position && position.orders).join(' ')
  if (!position || !position.side) {
    const none = market ? `No currently open ${market} position.` : 'No currently open position.'
    return [none, orders, price ? `Price ${price}.` : ''].filter(Boolean).join(' ')
  }
  const parts = [`${market} ${position.side}`.trim()]
  const entry = formatTradePrice(position.entry)
  if (entry) parts.push(`Entry ${entry}`)
  const target = formatTradePrice(position.target)
  if (target) parts.push(`Target ${target}`)
  const invalidation = formatTradePrice(position.invalidation)
  if (invalidation) parts.push(`Invalidation ${invalidation}`)
  if (price) parts.push(`Price ${price}`)
  const line = `${parts.join('. ')}.`
  return orders ? `${line} ${orders}` : line
}

function restingOrdersOnMarket(market, orders) {
  const name = String(market || '')
  const coinOrders = (orders || []).filter((order) => String(order.coin || '').toLowerCase() === name.toLowerCase())
  return coinOrders.filter(isRestingEntry).map((order) => {
    const entry = describeEntry(order, coinOrders)
    return {
      market: name,
      side: entry.side,
      entry: entry.limit,
      stop: entry.stop,
      target: entry.target,
    }
  })
}

export function openPositionSnapshot(market, positions, orders, markPx, hl) {
  const name = String(market || '').trim()
  const row = (positions || []).find((item) => String(item.coin || '').toLowerCase() === name.toLowerCase())
  const price = num(markPx)
  const resting = restingOrdersOnMarket(name, orders)
  if (!row) {
    return {
      market: name,
      side: null,
      price: price > 0 ? price : null,
      ...(resting.length ? { orders: resting } : {}),
    }
  }
  const entry = num(row.entryPx) || 0
  const triggers = positionTriggers(hl, orders, row.coin || name, !!row.isLong, entry)
  return {
    market: row.coin || name,
    side: row.isLong ? 'long' : 'short',
    entry: entry > 0 ? entry : null,
    target: triggers.target,
    invalidation: triggers.stop,
    price: price > 0 ? price : null,
    ...(resting.length ? { orders: resting } : {}),
  }
}

export function tradeIdeaLabel(idea) {
  const setup = idea && idea.analysisSetup && idea.analysisSetup.setup
  const pattern = setup && typeof setup.patternName === 'string' ? setup.patternName.trim() : ''
  if (pattern) return pattern
  const candle = idea && typeof idea.candlestickPattern === 'string' ? idea.candlestickPattern.trim() : ''
  return candle
}

export function accountStatusMessage(spotUsdc, perpAccountUsd, unrealisedPnlUsd, position) {
  const figures = `Spot USDC available: ${formatUsdAmount(spotUsdc)}. Perp account: ${formatUsdAmount(perpAccountUsd)}. Unrealised PnL: ${formatSignedUsd(unrealisedPnlUsd)}.`
  return pluginMessage(`${figures}\n${accountPositionLine(position)}`)
}

export function formatTradePrice(value) {
  const n = num(value)
  if (!(n > 0)) return ''
  return n.toFixed(6).replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '')
}

const POSITION_EVENT_LINE = {
  open: (event) => {
    const base = `Open ${event.side} ${event.market} at ${event.price}.`
    return event.idea ? `${base} ${event.idea}.` : base
  },
  close: (event) => `Close ${event.side} ${event.market} at ${event.price}.`,
  'stop-to-entry': (event) => `Stop-to-entry ${event.market}. Stop set to ${event.price}.`,
  'trailing-stop': (event) => `Trailing-stop ${event.market}. Stop set to ${event.price}.`,
  'update-stop': (event) => `Update stop ${event.market}. Stop set to ${event.price}.`,
  'update-levels': (event) => {
    const who = [event.market, event.side].filter(Boolean).join(' ')
    const parts = [who ? `${who} levels` : 'Levels']
    if (event.entry) parts.push(`Entry ${event.entry}`)
    if (event.stop) parts.push(`New invalidation ${event.stop}`)
    if (event.target) parts.push(`New target ${event.target}`)
    return `${parts.join('. ')}.`
  },
  cancel: (event) => unfilledOrderLine(event, 'cancelled'),
  resting: (event) => unfilledOrderLine(event, 'resting'),
  'update-order': (event) => {
    const who = [event.market, event.side].filter(Boolean).join(' ')
    const parts = [who ? `${who} order updated` : 'Order updated']
    if (event.entry) parts.push(`New entry ${event.entry}`)
    if (event.stop) parts.push(`New invalidation ${event.stop}`)
    if (event.target) parts.push(`New target ${event.target}`)
    const line = `${parts.join('. ')}.`
    return event.idea ? `${line} ${event.idea}.` : line
  },
  'venue-close': (event) => {
    const parts = [`Closed ${event.side} ${event.market} at ${event.price}`]
    if (event.entry) parts.push(`Entry ${event.entry}`)
    if (event.pnl) parts.push(`Closed PnL ${event.pnl}`)
    return `${parts.join('. ')}.`
  },
  add: (event) => `Add ${event.side} ${event.market} at ${event.price}.`,
  remove: (event) => `Remove ${event.side} ${event.market} at ${event.price}.`,
}

function unfilledOrderLine(event, verb) {
  const who = [event.market, event.side].filter(Boolean).join(' ')
  const parts = [who ? `${who} order ${verb}` : `Order ${verb}`]
  if (event.entry) parts.push(`Entry ${event.entry}`)
  if (event.stop) parts.push(`Invalidation ${event.stop}`)
  if (event.target) parts.push(`Target ${event.target}`)
  return `${parts.join('. ')}.`
}

function sentence(text) {
  const value = String(text || '').trim()
  if (!value) return ''
  return /[.!?]$/.test(value) ? value : `${value}.`
}

function inApproachBand(pattern) {
  if (pattern && pattern.inApproachBand === true) return true
  if (pattern && pattern.inApproachBand === false) return false
  const fraction = Number(pattern && pattern.approachFraction)
  return Number.isFinite(fraction) && fraction > 0.1 && fraction <= 0.2
}

function rankedLargePatterns(picture) {
  const patterns = picture && Array.isArray(picture.patterns) ? picture.patterns.filter((pattern) => inApproachBand(pattern)) : []
  patterns.sort((a, b) => {
    const reward = (Number(b && b.rewardDistance) || 0) - (Number(a && a.rewardDistance) || 0)
    if (reward) return reward
    return (Number(b && b.barCount) || 0) - (Number(a && a.barCount) || 0)
  })
  return patterns
}

function samePatternSpan(row, pattern) {
  const span = row && row.barSpan
  return Boolean(
    span
    && pattern
    && span.fromTimeSec === pattern.fromTimeSec
    && span.toTimeSec === pattern.toTimeSec
    && String(row.name || '').trim() === String(pattern.name || '').trim(),
  )
}

function largePatternOutsideBand(row, picture) {
  const patterns = picture && Array.isArray(picture.patterns) ? picture.patterns : []
  return patterns.some((pattern) => pattern && !inApproachBand(pattern) && samePatternSpan(row, pattern))
}

function patternConfidence(pattern, analysis) {
  const direct = Number(pattern && pattern.confidence)
  if (Number.isFinite(direct)) return direct
  const menu = analysis && Array.isArray(analysis.patternMenu) ? analysis.patternMenu : []
  const hits = analysis && Array.isArray(analysis.patterns) ? analysis.patterns : []
  const row = menu.concat(hits).find((item) => {
    const name = item && typeof item.name === 'string' ? item.name.trim() : ''
    const span = item && item.barSpan
    return name === pattern.name
      && span
      && span.fromTimeSec === pattern.fromTimeSec
      && span.toTimeSec === pattern.toTimeSec
  })
  const value = Number(row && row.confidence)
  return Number.isFinite(value) ? value : null
}

function formatConfidence(value) {
  if (value == null || !Number.isFinite(Number(value))) return ''
  return Number(value).toFixed(3)
}

function patternStartSec(row) {
  const direct = Number(row && row.fromTimeSec)
  if (direct > 0) return direct
  const span = row && row.barSpan
  const from = Number(span && span.fromTimeSec)
  return from > 0 ? from : null
}

function formatPatternStart(row) {
  const sec = patternStartSec(row)
  if (sec == null) return ''
  const date = new Date(sec > 1e12 ? sec : sec * 1000)
  if (Number.isNaN(date.getTime())) return ''
  const iso = date.toISOString()
  return `Started ${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`
}

function largePatternLine(pattern, analysis) {
  const name = pattern && typeof pattern.name === 'string' ? pattern.name.trim() : ''
  if (!name) return ''
  const side = pattern.side === 'long' || pattern.side === 'short' ? pattern.side : ''
  const who = [name, side].filter(Boolean).join(' ')
  const parts = [who]
  const target = formatTradePrice(pattern.targetPrice)
  if (target) parts.push(`Target price ${target}`)
  const confidence = formatConfidence(patternConfidence(pattern, analysis))
  if (confidence) parts.push(`Confidence ${confidence}`)
  const started = formatPatternStart(pattern)
  if (started) parts.push(started)
  return `${parts.join('. ')}.`
}

function largePatternNoteLines(analysis) {
  const picture = analysis && analysis.largePatternPicture
  const large = rankedLargePatterns(picture).map((pattern) => largePatternLine(pattern, analysis)).filter(Boolean)
  if (large.length === 1) return ['Large pattern:', ...large]
  if (large.length > 1) return ['Large patterns:', ...large]
  return []
}

function patternScaleStory(analysis, decision, position) {
  const picture = analysis && analysis.largePatternPicture
  const patterns = picture && Array.isArray(picture.patterns) ? picture.patterns : []
  if (!patterns.length) return ''
  const setup = setupFromDecision(analysis, decision)
  const sides = new Set(patterns.map((pattern) => pattern && pattern.side).filter((side) => side === 'long' || side === 'short'))
  const bandSides = new Set(patterns.filter((pattern) => inApproachBand(pattern)).map((pattern) => pattern.side))
  if ((position === 'long' || position === 'short') && patterns.some((pattern) => pattern && pattern.side && pattern.side !== position)) {
    return 'An opposite large pattern is still in the picture. The stop and the target stay.'
  }
  if (!setup || setup.contextOnly || picture.blocked || bandSides.size > 1) return ''
  const clear = setup.status === 'clear' || (setup.status !== 'unclear' && setup.targetPrice != null)
  if (!clear) return ''
  if (setup.pairedPatternName && setup.ratioTargetPrice != null) {
    return 'The shorter pattern sets the entry and the stop. The larger pattern sets the target.'
  }
  if (setup.pairedPatternName) {
    return 'The shorter pattern sets the entry and the stop. The order keeps the own target of that shorter pattern.'
  }
  if (sides.size > 1) {
    return 'No large pattern is inside the approach band. The shorter pattern keeps the own target of that shorter pattern.'
  }
  if (bandSides.size === 1) {
    return 'One large pattern is inside the approach band. The shorter pattern on that side sets the entry and the stop.'
  }
  return ''
}

function patternRows(analysis) {
  if (analysis && Array.isArray(analysis.patternMenu) && analysis.patternMenu.length) return analysis.patternMenu
  if (analysis && Array.isArray(analysis.patterns)) {
    return analysis.patterns.map((hit, index) => ({
      patternNumber: index + 1,
      name: hit && hit.name,
      confidence: hit && hit.confidence,
      classification: hit && hit.classification,
      direction: hit && hit.direction,
      measuredMove: hit && hit.measuredMove,
      barSpan: hit && hit.barSpan,
      isPrimary: index === 0,
    }))
  }
  return []
}

function patternSide(row) {
  const classification = row && row.classification
  if (classification === 'bullish' || classification === 'moderately_bullish') return 'long'
  if (classification === 'bearish' || classification === 'moderately_bearish') return 'short'
  const direction = row && (row.direction || (row.measuredMove && row.measuredMove.direction))
  if (direction === 'bullish' || direction === 'up') return 'long'
  if (direction === 'bearish' || direction === 'down') return 'short'
  if (row && (row.side === 'long' || row.side === 'short')) return row.side
  return ''
}

function patternTargetPrice(row) {
  if (!row) return null
  const direct = Number(row.targetPrice)
  if (direct > 0) return direct
  const move = row.measuredMove
  const target = Number(move && move.targetPrice)
  return target > 0 ? target : null
}

function rowByNumber(menu, patternNumber) {
  const number = Number(patternNumber)
  if (!(number > 0)) return null
  return menu.find((row) => row && row.patternNumber === number) || null
}

function rowByName(menu, name) {
  const label = typeof name === 'string' ? name.trim() : ''
  if (!label) return null
  return menu.find((row) => row && row.name === label) || null
}

function setupFromDecision(analysis, decision) {
  const onAnalysis = analysis && analysis.chartPatternTradeSetup
  if (onAnalysis && typeof onAnalysis.patternName === 'string' && onAnalysis.patternName.trim()) return onAnalysis
  const idea = decision && decision.idea
  const setup = idea && idea.analysisSetup && idea.analysisSetup.setup
  if (!setup || typeof setup.patternName !== 'string' || !setup.patternName.trim()) return null
  const side = setup.side === 'long' || setup.side === 'short'
    ? setup.side
    : (idea.side === 'long' || idea.side === 'short' ? idea.side : '')
  return {
    ...setup,
    ...(side ? { side } : {}),
    ...(setup.confidence == null && idea.confidence != null ? { confidence: idea.confidence } : {}),
  }
}

function describePattern(row) {
  const name = row && typeof row.name === 'string' ? row.name.trim() : ''
  if (!name) return ''
  const side = patternSide(row)
  const parts = [[name, side].filter(Boolean).join(' ')]
  const target = formatTradePrice(patternTargetPrice(row))
  if (target) parts.push(`Target price ${target}`)
  const confidence = formatConfidence(row.confidence)
  if (confidence) parts.push(`Confidence ${confidence}`)
  const started = formatPatternStart(row)
  if (started) parts.push(started)
  let line = `${parts.join('. ')}.`
  const entry = row.entryName && row.entryName !== name ? String(row.entryName).trim() : ''
  if (entry) {
    const entryStarted = formatPatternStart({ fromTimeSec: row.entryFromTimeSec })
    line = entryStarted
      ? `${line.slice(0, -1)}. Smaller pattern ${entry} started ${entryStarted.slice('Started '.length)}.`
      : `${line.slice(0, -1)}. Smaller pattern ${entry}.`
  }
  return line
}

export function patternCandidateNote(analysis, decision) {
  const menu = patternRows(analysis)
  const setup = setupFromDecision(analysis, decision)
  const entryRow = setup ? (rowByNumber(menu, setup.patternNumber) || rowByName(menu, setup.patternName)) : null
  const pairedRow = setup ? rowByNumber(menu, setup.pairedPatternNumber) : null
  const pairedName = setup && typeof setup.pairedPatternName === 'string' ? setup.pairedPatternName.trim() : ''
  let current = null
  if (pairedName) {
    const source = pairedRow || rowByName(menu, pairedName) || {}
    current = {
      row: pairedRow || source,
      described: describePattern({
        name: pairedName,
        side: setup.side || patternSide(source),
        targetPrice: patternTargetPrice(setup) || patternTargetPrice(source),
        confidence: source.confidence != null ? source.confidence : setup.confidence,
        fromTimeSec: patternStartSec(source) || setup.pairedFromTimeSec,
        entryName: (entryRow && entryRow.name) || setup.patternName,
        entryFromTimeSec: patternStartSec(entryRow),
      }),
    }
  } else if (setup) {
    const source = entryRow || {}
    current = {
      row: entryRow,
      described: describePattern({
        name: setup.patternName,
        side: setup.side || patternSide(source),
        targetPrice: patternTargetPrice(setup) || patternTargetPrice(source),
        confidence: Number.isFinite(Number(setup.confidence)) ? setup.confidence : source.confidence,
        fromTimeSec: patternStartSec(source),
      }),
    }
  } else {
    const primary = menu.find((row) => row && row.isPrimary) || null
    if (primary) current = { row: primary, described: describePattern(primary) }
  }
  const skip = new Set([current && current.row, entryRow, pairedRow].filter(Boolean))
  const picture = analysis && analysis.largePatternPicture
  const others = menu
    .filter((row) => row && !skip.has(row) && !largePatternOutsideBand(row, picture))
    .map(describePattern)
    .filter(Boolean)
  const lines = []
  if (current && current.described) lines.push(`Current pattern: ${current.described}`)
  if (others.length === 1) lines.push('Other candidate:')
  else if (others.length > 1) lines.push('Other candidates:')
  lines.push(...others)
  return lines.join('\n')
}

export function annotatePositionMessage(body, analysis, decision) {
  const extra = [
    patternScaleStory(analysis, decision),
    ...largePatternNoteLines(analysis),
    patternCandidateNote(analysis, decision),
  ].filter(Boolean).join('\n')
  if (!extra) return body || ''
  if (!body) return pluginMessage(extra)
  return `${body}\n${extra}`
}

export function noTradeNote(decision, analysis) {
  const idea = decision && decision.idea
  const label = tradeIdeaLabel(idea)
  const side = idea && (idea.side === 'long' || idea.side === 'short') ? idea.side : ''
  const top = [label, side].filter(Boolean).join(' ')
  const why = sentence(
    decision && decision.preferReason && decision.reason
      ? decision.reason
      : ((idea && idea.unclearReason) || (decision && decision.reason)),
  )
  const lines = ['No trade']
  if (top) lines.push(`Top idea: ${top}.`)
  if (why) lines.push(why)
  const story = patternScaleStory(analysis, decision, decision && decision.position)
  if (story && story !== why) lines.push(story)
  lines.push(...largePatternNoteLines(analysis))
  const catalogue = patternCandidateNote(analysis, decision)
  if (catalogue) lines.push(catalogue)
  return pluginMessage(lines.join('\n'))
}

export function decisionNoteBody(events, analysis, decision) {
  const eventBody = positionEventMessage(events)
  if (!eventBody) return ''
  return annotatePositionMessage(eventBody, analysis, decision)
}

export function positionEventMessage(events) {
  const lines = (events || []).map((event) => {
    const line = POSITION_EVENT_LINE[event.action]
    return line ? line(event) : ''
  }).filter(Boolean).join('\n')
  return pluginMessage(lines)
}

export function positionEvents(input) {
  const market = input && input.market
  const payload = input && input.payload
  const actions = payload && Array.isArray(payload.actions) ? payload.actions : null
  const events = []
  for (const close of (input && input.venueCloses) || []) {
    const price = formatTradePrice(close.price)
    if (!price) continue
    events.push({
      action: 'venue-close',
      market,
      side: close.side,
      price,
      entry: formatTradePrice(close.entry),
      pnl: formatSignedUsd(close.closedPnl),
    })
  }
  if (input && input.orderUpdate) {
    const note = input.orderUpdate
    const entry = formatTradePrice(note.entry)
    const stop = formatTradePrice(note.stop)
    const target = formatTradePrice(note.target)
    const idea = note.idea ? String(note.idea).trim() : ''
    if (entry || stop || target) {
      events.push({
        action: 'update-order',
        market,
        side: note.side,
        entry,
        stop,
        target,
        ...(idea ? { idea } : {}),
      })
    }
  } else if (actions && actions.length) {
    events.push(...actions.map((item) => positionEventFromAction(market, input.positionSide, item, input)).filter(Boolean))
  } else if (input && input.decision === 'open') {
    events.push(...[positionEventFromAction(market, input.decisionSide, {
      action: 'open',
      side: input.decisionSide,
      limitPxHuman: payload && payload.limitPxHuman,
      idea: input.ideaLabel,
    })].filter(Boolean))
  } else if (input && input.decision === 'close') {
    const side = input.positionSide || input.decisionSide
    events.push(...[positionEventFromAction(market, side, { action: 'close', side, limitPxHuman: payload && payload.limitPxHuman })].filter(Boolean))
  }
  if (input && input.resting) {
    const held = positionEventFromAction(market, input.resting.side, input.resting, input)
    if (held) events.push(held)
  }
  return events
}

function positionEventFromAction(market, side, item, input) {
  if (!item) return null
  const action = item.rule || item.action
  if (action === 'cancel' || action === 'resting') {
    const entry = formatTradePrice(item.limitPxHuman)
    const stop = formatTradePrice(item.stopLossTriggerPxHuman)
    const target = formatTradePrice(item.takeProfitTriggerPxHuman)
    if ((!entry && !stop && !target) || !POSITION_EVENT_LINE[action]) return null
    return { action, market, side: item.side || side, entry, stop, target }
  }
  if (action === 'update-levels') {
    const stop = formatTradePrice(item.stopLossTriggerPxHuman)
    const target = formatTradePrice(item.takeProfitTriggerPxHuman)
    const entry = formatTradePrice(input && input.entry)
    if ((!stop && !target) || !POSITION_EVENT_LINE[action]) return null
    return { action, market, side: item.side || side, entry, stop, target }
  }
  if (action === 'batch' && Array.isArray(item.steps)) {
    const closeStep = item.steps.find((step) => step && step.action === 'close')
    if (!closeStep) return null
    return positionEventFromAction(market, side, { ...closeStep, side: item.side || side }, input)
  }
  const price = formatTradePrice(item.stopLossTriggerPxHuman ?? item.limitPxHuman)
  if (!action || !price || !POSITION_EVENT_LINE[action]) return null
  const event = { action, market, side: item.side || side, price }
  if (action === 'open' && item.idea) event.idea = String(item.idea).trim()
  return event
}

const threadIds = new Map()

export function threadKey(address) {
  return String(address || '').trim().toLowerCase()
}

export function threadStatePath() {
  return join(dirname(dirname(fileURLToPath(import.meta.url))), '.position-state.json')
}

export function keyGenPostForThread(threadId, body, keyGenId) {
  const replyTo = String(threadId || '').trim()
  const id = String(keyGenId || '').trim()
  const selected = id ? { keyGenId: id } : {}
  if (replyTo) return { replyTo, body, ...selected }
  return { title: ACCOUNT_STATUS_TITLE, body, ...selected }
}

export function replyTargetMissing(err) {
  const text = String(err && err.message ? err.message : err).toLowerCase()
  return text.includes('replyto') && text.includes('not found')
}

export async function readKeyGenThreadId(file, address) {
  const key = threadKey(address)
  if (!key) return ''
  if (threadIds.has(key)) return threadIds.get(key)
  let raw = ''
  try {
    raw = await readFile(file, 'utf8')
  } catch (err) {
    if (err && err.code === 'ENOENT') return ''
    return ''
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return ''
  }
  const threads = parsed && parsed.keyGenThreads
  const id = threads && typeof threads[key] === 'string' ? threads[key].trim() : ''
  if (id) threadIds.set(key, id)
  return id
}

export async function writeKeyGenThreadId(file, address, threadId) {
  const key = threadKey(address)
  const id = String(threadId || '').trim()
  if (!key || !id) return { ok: false, error: 'A KeyGen thread id needs an address.' }
  threadIds.set(key, id)
  let parsed = {}
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) parsed = {}
  } catch {
    parsed = {}
  }
  const threads = parsed.keyGenThreads && typeof parsed.keyGenThreads === 'object' ? parsed.keyGenThreads : {}
  threads[key] = id
  parsed.keyGenThreads = threads
  try {
    await writeFile(file, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8')
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

async function readPositionState(file) {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed
  } catch {
    return {}
  }
}

async function writePositionState(file, parsed) {
  await writeFile(file, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8')
}

export async function resolveHyperliquidApiBase(hl, chainId) {
  const fallback = chainId === 998 ? 'https://api.hyperliquid-testnet.xyz' : 'https://api.hyperliquid.xyz'
  if (!hl || typeof hl.hyperliquidApiBaseUrl !== 'function') return fallback
  // The plugin host wraps every library export in an async function, including this one.
  const resolved = await hl.hyperliquidApiBaseUrl(chainId)
  const text = typeof resolved === 'string' ? resolved.trim().replace(/\/$/, '') : ''
  return text || fallback
}

async function fetchL2Book(hl, chainId, coin) {
  const base = await resolveHyperliquidApiBase(hl, chainId)
  const response = await fetch(`${base}/info`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'l2Book', coin }),
  })
  if (!response.ok) throw new Error(`Hyperliquid book failed (${response.status}).`)
  return response.json()
}

async function fetchUserFills(hl, chainId, address) {
  const base = await resolveHyperliquidApiBase(hl, chainId)
  const response = await fetch(`${base}/info`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'userFills', user: address }),
  })
  if (!response.ok) throw new Error(`Hyperliquid fills failed (${response.status}).`)
  const data = await response.json()
  return Array.isArray(data) ? data : []
}

async function readVenueCloseReport(hl, chainId, address, market) {
  const file = threadStatePath()
  const key = fillStateKey(address, market)
  const parsed = await readPositionState(file)
  const saved = parsed.fillState && parsed.fillState[key]
  const throughMs = saved && Number(saved.throughMs) > 0 ? Number(saved.throughMs) : Date.now() - FILL_LOOKBACK_MS
  const pending = saved && saved.pendingBotClose
  let fills = []
  try {
    fills = await fetchUserFills(hl, chainId, address)
  } catch {
    return { closes: [], mark: null }
  }
  const closes = selectUnreportedCloses(venueClosesFromFills(fills, market, throughMs), pending)
  const latest = newestFillTime(fills, market)
  return {
    closes,
    mark: {
      throughMs: latest > throughMs ? latest : throughMs,
      pendingBotClose: null,
    },
  }
}

async function liveCandlesSinceOpen(hl, chainId, address, market, side, candles) {
  try {
    const fills = await fetchUserFills(hl, chainId, address)
    return candlesSinceOpen(positionOpenTimeMs(fills, market, side), candles)
  } catch {
    return null
  }
}

async function readPendingClose(address, market) {
  const parsed = await readPositionState(threadStatePath())
  const saved = parsed.fillState && parsed.fillState[fillStateKey(address, market)]
  const pending = saved && saved.pendingBotClose
  if (!pending || (pending.side !== 'long' && pending.side !== 'short')) return null
  return { side: pending.side, atMs: Number(pending.atMs) || 0 }
}

async function readPatternBarCount(address, market) {
  const parsed = await readPositionState(threadStatePath())
  const scale = parsed.patternScale && typeof parsed.patternScale === 'object' ? parsed.patternScale : {}
  const n = Number(scale[fillStateKey(address, market)])
  return n > 0 ? n : null
}

async function readPatternContext(address, market) {
  const parsed = await readPositionState(threadStatePath())
  const row = parsed.patternContext && parsed.patternContext[fillStateKey(address, market)]
  if (!row || typeof row !== 'object' || !row.patternName) return null
  return row
}

async function writePatternContext(address, market, context) {
  const file = threadStatePath()
  const parsed = await readPositionState(file)
  const saved = parsed.patternContext && typeof parsed.patternContext === 'object' ? { ...parsed.patternContext } : {}
  const key = fillStateKey(address, market)
  if (context) saved[key] = context
  else delete saved[key]
  parsed.patternContext = saved
  try {
    await writePositionState(file, parsed)
  } catch {
    // The next run reads the open position again when the picture was not saved.
  }
}

async function writePatternBarCount(address, market, barCount) {
  const file = threadStatePath()
  const parsed = await readPositionState(file)
  const scale = parsed.patternScale && typeof parsed.patternScale === 'object' ? { ...parsed.patternScale } : {}
  const key = fillStateKey(address, market)
  if (barCount > 0) scale[key] = barCount
  else delete scale[key]
  parsed.patternScale = scale
  try {
    await writePositionState(file, parsed)
  } catch {
    // The next run reads the open position again when the span was not saved.
  }
}

async function saveFillMark(address, market, mark, pendingBotClose) {
  const file = threadStatePath()
  const parsed = await readPositionState(file)
  const fillState = parsed.fillState && typeof parsed.fillState === 'object' ? parsed.fillState : {}
  const key = fillStateKey(address, market)
  const prev = fillState[key] && typeof fillState[key] === 'object' ? fillState[key] : {}
  const throughMs = mark && Number(mark.throughMs) > 0 ? Number(mark.throughMs) : Number(prev.throughMs) || 0
  if (!(throughMs > 0) && !pendingBotClose && !prev.pendingBotClose) return
  const next = {}
  if (throughMs > 0) next.throughMs = throughMs
  if (pendingBotClose) next.pendingBotClose = pendingBotClose
  fillState[key] = next
  parsed.fillState = fillState
  try {
    await writePositionState(file, parsed)
  } catch {
    // The next run reads the same fills again when the mark was not saved.
  }
}

export function telegramIsUnconfigured(err) {
  const text = String(err && err.message ? err.message : err).toLowerCase()
  return (
    text.includes('not available') ||
    text.includes('hooks disabled') ||
    text.includes('environment variable') ||
    text.includes('environment store') ||
    text.includes('bot token') ||
    text.includes('chat id') ||
    (text.includes('webhook') && text.includes('not found'))
  )
}

export const INSTANT_SETUP_NOTICE = 'Open Node => AI Agent => Cron. On the other nodes, set auto-accept-sign-request to Active and Instant. On this node, the one where you entered the command, set auto-sign-and-broadcast to Active and Instant. You may miss trades if you rely on a person, or on AI actionable agreement and broadcasting, which can be slow.'

// Only the originator is visible. Pass when its auto-sign-and-broadcast job is Instant and Active.
// Auto-accept on the other nodes is named in the notice. This check does not read those nodes.
export function broadcastHookReady(report) {
  const jobs = report && report.signAndBroadcast && report.signAndBroadcast.jobs
  if (!Array.isArray(jobs)) return false
  return jobs.some((job) => job && job.name === 'auto-sign-and-broadcast' && job.set === true && job.active === true)
}

// report_instant_hooks, supplied by the host as pi.instantHooks().
export function instantCronNotice(report) {
  if (broadcastHookReady(report)) return null
  return INSTANT_SETUP_NOTICE
}

function readInstantSetupNotice(pi) {
  try {
    if (!pi || typeof pi.instantHooks !== 'function') return INSTANT_SETUP_NOTICE
    return instantCronNotice(pi.instantHooks())
  } catch {
    return INSTANT_SETUP_NOTICE
  }
}

export function closePaperPosition(book, exitPrice) {
  const pnl = book.position === 'long'
    ? (exitPrice - book.entry) * book.qty
    : (book.entry - exitPrice) * book.qty
  const margin = book.margin != null ? book.margin : book.qty * book.entry
  return {
    usdc: book.usdc + margin + pnl,
    qty: 0,
    entry: 0,
    margin: 0,
    position: null,
    levels: null,
    openedAt: -1,
  }
}

// Free cash still includes the 10% reserve against the open notional.
// Remaining collateral is what can be posted without spending that reserve.
export function availableCollateral(freeUsdc, qty, entry) {
  const reserve = qty > 0 && entry > 0 ? HYPERLIQUID_COLLATERAL_RESERVE * qty * entry : 0
  const available = freeUsdc - reserve
  return available > 0 ? available : 0
}

export function priceAlongTarget(entry, target, pct) {
  return entry + (target - entry) * (pct / 100)
}

export function closeReachedProgress(side, close, entry, target, pct) {
  if (side !== 'long' && side !== 'short') return false
  if (!(close > 0) || !(entry > 0) || !(target > 0)) return false
  if (side === 'long' && !(target > entry)) return false
  if (side === 'short' && !(target < entry)) return false
  const level = priceAlongTarget(entry, target, pct)
  return side === 'long' ? close >= level : close <= level
}

export function nextStopPrice(side, entry, target, offsetPct, currentStop, referenceClose) {
  if (side !== 'long' && side !== 'short') return null
  if (!(entry > 0) || !(target > 0) || !(referenceClose > 0)) return null
  const next = priceAlongTarget(entry, target, offsetPct)
  const tol = 1e-9 * Math.max(1, Math.abs(next))
  if (side === 'long') {
    if (!(next < referenceClose) || !(next < target)) return null
    if (currentStop != null && next <= currentStop + tol) return null
    return next
  }
  if (!(next > referenceClose) || !(next > target)) return null
  if (currentStop != null && next >= currentStop - tol) return null
  return next
}

// Set the stop back from the previous close by offsetPct of the entry-to-target range.
// Long: close − offset. Short: close + offset. Only a tighter stop is returned.
export function trailingStopFromClose(side, entry, target, offsetPct, currentStop, referenceClose) {
  if (side !== 'long' && side !== 'short') return null
  if (!(entry > 0) || !(target > 0) || !(referenceClose > 0) || !(offsetPct > 0)) return null
  const span = target - entry
  if (side === 'long' && !(span > 0)) return null
  if (side === 'short' && !(span < 0)) return null
  const next = referenceClose - (offsetPct / 100) * span
  const tol = 1e-9 * Math.max(1, Math.abs(next))
  if (side === 'long') {
    if (!(next < referenceClose) || !(next < target)) return null
    if (currentStop != null && next <= currentStop + tol) return null
    return next
  }
  if (!(next > referenceClose) || !(next > target)) return null
  if (currentStop != null && next >= currentStop - tol) return null
  return next
}

const RULE_FIELDS = [
  ['stopToEntry', ['stopToEntry', 'stop-to-entry', 'stop_to_entry']],
  ['trailingStop', ['trailingStop', 'trailing-stop', 'trailing_stop']],
  ['addToPosition', ['addToPosition', 'add-to-position', 'add_to_position']],
  ['removeFromPosition', ['removeFromPosition', 'remove-from-position', 'remove_from_position']],
]

function ruleField(args, keys) {
  if (!args || typeof args !== 'object') return undefined
  for (const key of keys) {
    if (args[key] != null && args[key] !== '') return args[key]
  }
  return undefined
}

// A remainder stuffed into one string still carries every rule. Structured fields win.
function liftRulesFromText(text) {
  const tokens = String(text || '').replace(/%/g, ' ').split(/\s+/).filter(Boolean)
  const lifted = {}
  for (let i = 0; i < tokens.length; i += 1) {
    const word = tokens[i].toLowerCase()
    const field = RULE_FIELDS.find(([, keys]) => keys.some((key) => key === word))
    if (!field) continue
    const first = num(tokens[i + 1])
    const second = num(tokens[i + 2])
    if (first == null || second == null) continue
    if (lifted[field[0]] == null) lifted[field[0]] = `${tokens[i + 1]} ${tokens[i + 2]}`
    i += 2
  }
  return lifted
}

export function parseManagementPair(value, label) {
  if (value == null || value === false || value === '') return { rule: null }
  let first
  let second
  if (Array.isArray(value)) {
    first = value[0]
    second = value[1]
  } else if (typeof value === 'object') {
    first = value.progressPct ?? value.progress
    second = value.sizePct ?? value.offsetPct ?? value.amountPct
  } else {
    const parts = String(value).trim().replace(/%/g, ' ').split(/[\s,]+/).filter(Boolean)
    if (parts.length < 2) {
      return { error: `${label} needs two percents, such as 50 5.` }
    }
    first = parts[0]
    second = parts[1]
  }
  const progressPct = num(first)
  const sizePct = num(second)
  if (progressPct == null || sizePct == null) {
    return { error: `${label} needs two percents, such as 50 5.` }
  }
  if (!(progressPct > 0) || progressPct > 100) {
    return { error: `${label} progress percent must be greater than 0 and at most 100.` }
  }
  if (sizePct < 0 || sizePct > 100) {
    return { error: `${label} second percent must be from 0 to 100.` }
  }
  if (label === 'stop-to-entry' || label === 'trailing-stop') {
    if (label === 'trailing-stop' && !(sizePct > 0)) {
      return { error: 'trailing-stop offset percent must be greater than 0.' }
    }
    if (!(sizePct < progressPct)) {
      const why = label === 'trailing-stop'
        ? 'so the trigger price stays ahead of the stop'
        : 'so the new stop stays behind the trigger'
      return { error: `${label} offset percent must be below the progress percent, ${why}.` }
    }
  } else if (!(sizePct > 0)) {
    return { error: `${label} size percent must be greater than 0.` }
  }
  return { rule: { progressPct, sizePct } }
}

export function parseManagementRules(args) {
  const source = args && typeof args === 'object' ? { ...args } : {}
  const lifted = liftRulesFromText(Object.values(source).filter((value) => typeof value === 'string').join(' '))
  for (const [name, keys] of RULE_FIELDS) {
    if (ruleField(source, keys) == null && lifted[name] != null) source[name] = lifted[name]
  }
  const stopToEntry = parseManagementPair(ruleField(source, RULE_FIELDS[0][1]), 'stop-to-entry')
  if (stopToEntry.error) return stopToEntry
  const addToPosition = parseManagementPair(ruleField(source, RULE_FIELDS[2][1]), 'add-to-position')
  if (addToPosition.error) return addToPosition
  const removeFromPosition = parseManagementPair(ruleField(source, RULE_FIELDS[3][1]), 'remove-from-position')
  if (removeFromPosition.error) return removeFromPosition
  const trailingStop = parseManagementPair(ruleField(source, RULE_FIELDS[1][1]), 'trailing-stop')
  if (trailingStop.error) return trailingStop
  return {
    rules: {
      stopToEntry: stopToEntry.rule,
      addToPosition: addToPosition.rule,
      removeFromPosition: removeFromPosition.rule,
      trailingStop: trailingStop.rule,
    },
  }
}

export function managementActive(rules) {
  return Boolean(rules && (rules.stopToEntry || rules.addToPosition || rules.removeFromPosition || rules.trailingStop))
}

// Previous close qualifies the rule. The fill price is where an add or remove trades.
// stop-to-entry, add, and remove are consumed once per position. The trailing stop
// updates on every later close that is still far enough toward the target.
// A stop only moves tighter. An open already through the stop does not add or remove.
export function planManagement(state) {
  const done = {
    stop: Boolean(state.done && state.done.stop),
    add: Boolean(state.done && state.done.add),
    remove: Boolean(state.done && state.done.remove),
  }
  const side = state.side
  const entry = state.entry
  const target = state.target
  const prevClose = state.prevClose
  const fill = state.fillPrice
  const rules = state.rules || {}
  let stop = state.stop != null ? state.stop : null
  let stopChange = null
  let trailChange = null
  let add = null
  let remove = null
  if (!(target > 0) || !(entry > 0) || !(prevClose > 0)) {
    return { stop, stopChange, trailChange, add, remove, done }
  }
  if (rules.stopToEntry && !done.stop && closeReachedProgress(side, prevClose, entry, target, rules.stopToEntry.progressPct)) {
    done.stop = true
    const next = nextStopPrice(side, entry, target, rules.stopToEntry.sizePct, stop, prevClose)
    if (next != null) {
      stop = next
      stopChange = next
    }
  }
  if (rules.trailingStop && closeReachedProgress(side, prevClose, entry, target, rules.trailingStop.progressPct)) {
    const next = trailingStopFromClose(side, entry, target, rules.trailingStop.sizePct, stop, prevClose)
    if (next != null) {
      stop = next
      trailChange = next
    }
  }
  const throughStop = stop != null && fill > 0 && (side === 'long' ? fill <= stop : fill >= stop)
  if (throughStop || !(fill > 0) || !(state.qty > 0)) {
    return { stop, stopChange, trailChange, add, remove, done }
  }
  if (rules.removeFromPosition && !done.remove && closeReachedProgress(side, prevClose, entry, target, rules.removeFromPosition.progressPct)) {
    done.remove = true
    const frac = rules.removeFromPosition.sizePct / 100
    const cutQty = state.qty * frac
    const cutMargin = state.margin * frac
    if (cutQty > 0 && cutMargin >= 0) {
      const pnl = side === 'long' ? (fill - entry) * cutQty : (entry - fill) * cutQty
      remove = { qty: cutQty, margin: cutMargin, pnl, price: fill, full: cutQty >= state.qty * (1 - 1e-9) }
    }
  }
  if (rules.addToPosition && !done.add && closeReachedProgress(side, prevClose, entry, target, rules.addToPosition.progressPct)) {
    done.add = true
    const qtyAfter = remove && remove.full ? 0 : state.qty - (remove ? remove.qty : 0)
    if (qtyAfter > 0) {
      const freed = remove && !remove.full ? remove.margin + remove.pnl : 0
      const cash = state.freeUsdc + freed
      const available = state.collateralIsWithdrawable
        ? (cash > 0 ? cash : 0)
        : availableCollateral(cash, qtyAfter, entry)
      const notional = tradableNotional(available, rules.addToPosition.sizePct, state.leverage)
      if (notional > 0) {
        add = { qty: notional / fill, margin: notional / state.leverage, price: fill }
      }
    }
  }
  return { stop, stopChange, trailChange, add, remove, done }
}

function confirms(idea, side) {
  return isClearSide(idea) && idea.side === side
}

function orderPayload(action, coin, side, limitPx, size, szDecimals, levels) {
  const limitPxHuman = roundTo(limitPx, 6)
  const szHuman = roundTo(size, szDecimals)
  const body = {
    kind: 'hyperliquid-perp',
    action,
    coin,
    side,
    limitPxHuman,
    szHuman,
    reduceOnly: action === 'close',
  }
  const extra = {}
  if (action === 'open') {
    body.tool = 'ctm_hyperliquid_build_limit_order_multisign'
    body.isBuy = side === 'long'
    body.tif = 'gtc'
    const stop = levels && levels.invalidation
    const target = levels && levels.target
    if (stop != null) body.stopLossTriggerPxHuman = roundTo(stop, 6)
    if (target != null) body.takeProfitTriggerPxHuman = roundTo(target, 6)
    attachMarketStop(body)
    extra.tool = body.tool
    extra.isBuy = body.isBuy
    extra.tif = body.tif
    if (body.stopLossTriggerPxHuman) extra.stopLossTriggerPxHuman = body.stopLossTriggerPxHuman
    if (body.takeProfitTriggerPxHuman) extra.takeProfitTriggerPxHuman = body.takeProfitTriggerPxHuman
    if (body.tpslExecMode) extra.tpslExecMode = body.tpslExecMode
  }
  return {
    payload: body,
    coin,
    side,
    limitPxHuman,
    szHuman,
    ...extra,
  }
}

// The limit is the idea entry. A stop or target is included only when that
// level sits on the protective side of the entry. Candlestick ideas often
// have an invalidation and no target.
export function openOrderFromIdea(coin, idea, size, szDecimals) {
  const side = idea && idea.side
  const entry = ideaEntryPrice(idea)
  if (side !== 'long' && side !== 'short') return null
  if (!(entry > 0)) return null
  return orderPayload('open', coin, side, entry, size, szDecimals, protectiveLevels(side, entry, idea))
}

function userFolderFromEntrypoint(entrypointUrl) {
  const extensionDir = dirname(fileURLToPath(entrypointUrl))
  const pluginDir = dirname(extensionDir)
  const pluginsDir = dirname(pluginDir)
  if (basename(extensionDir) !== 'extension' || basename(pluginsDir) !== 'plugins') return ''
  return dirname(pluginsDir)
}

export default async function plugin(pi) {
  const userFolder = userFolderFromEntrypoint(import.meta.url)
  // Same as fetch-ohlcv-candles: the candle loader then checks data/databases/ohlcv.sqlite.
  // A missing file fetches the venue and does not create the database.
  if (userFolder && !(process.env.MPC_AUTH_USER_FOLDER || '').trim()) {
    process.env.MPC_AUTH_USER_FOLDER = userFolder
  }
  const hl = await pi.importDefi('protocols/evm/hyperliquid')
  const ideas = await pi.importMarket('trade-ideas')

  pi.registerTool({
    name: 'perp_trade_decision',
    description: 'Decide a Hyperliquid perpetual from a market name and one technical-analysis type. A dry-run or live open is skipped when the offer at the entry is at least the order size. A book that cannot be read skips that open. That open also reads the mark again just before the order is returned. A long is skipped when that mark is not above the stop. A short is skipped when that mark is not below the stop. A mark that cannot be read skips that open. Backtest does not read the book or the mark. Candlestick, MACD crossover, and the other types run inside this tool, including the candlestick and macd switches. Omit reclaim and a clear open is placed on that run. Pass reclaim to record the open, then open after a wick and a reclaim close, with the stop at the sweep wick. A triangle, wedge, or channel bounce opens on that run and keeps the idea target, the same target the pattern would use after a break on the far side. A pennant or flag bounce opens on that run when the latest closed candle is still holding the near-side stop and has not spanned both sides. Otherwise it waits for a later candle that closes back through the stop and closes in the bounce direction. An open is a GTC limit at the trade idea entry, or at the reclaim entry when reclaim is passed. The idea stop and target are included when that analysis has them. A stop sets tpslExecMode to market. An opposite idea cancels the resting stop and target, then closes with an IoC one percent through the mark, after no-sale-candles have passed since the position opened. The opening candle counts as none passed. The default is 1, so the opening candle cannot switch direction. 0 allows a change on that candle. A close that does not fill is returned again while the position stays open and the idea is not the same direction, and that retry also waits out no-sale-candles. A chart-pattern position opened under a large pattern stays open when a later large pattern is the same direction, and the tool returns update-levels for the new target. The stop and the size stay. An opposite large pattern that is still in the picture leaves the stop and the target. A large pattern governs while the last close is still more than approachFractionNear and no more than approachFractionFar of its height from the break line. Those desk lines default to one tenth and one fifth when omitted. A large pattern on the other side outside that band does not block. With no large pattern inside the band, a shorter pattern trades in either direction. When an opposite large pattern is still in the picture, the order keeps the own target of that shorter pattern. While one large pattern is inside the band, the order opens from a shorter pattern on that side, and that shorter pattern sets the entry and the stop. When message is on, and mode is not backtest, posts spot USDC available, the perp account value, unrealised PnL, and the open position on that market on one KeyGen thread, and the same text to Telegram when that webhook is configured. The position line names long or short, entry, target, invalidation, and the mark price. No open position says there is no currently open position. When that run does not open, close, or adjust a position, a second note on that thread and on Telegram says No trade, then the top idea, why it was not acted on, and any large patterns found, one per line, in rank order, with its target price and confidence. An open, a close, or a rule update on that run is a reply on the same thread, with the action and the price, and that reply is sent to Telegram. A resting unfilled entry that matches the idea is left in place. No clear idea leaves that entry in place. A resting entry in the same direction with a different entry, invalidation, or target is cancelled and replaced on that run. The note says the order is updated and names the new prices and the trade idea. A resting entry in the other direction is cancelled, and no new order is opened on that run. A triangle, wedge, or pennant retest keeps its order and moves the entry and stop onto the broken line at the next candle until that candle would pass the apex or price trades through the stop. A flag or channel retest does the same until price trades through the far side or the wait lasts longer than the pattern. While that hold is active, a different idea is ignored. When the hold ends, the resting order is cancelled and no new order is opened on that run. Returns an unsigned open, close, cancel, stop update, add, or partial remove, a backtest with its trade ledger and skip summary, or does nothing. Does not draw a chart.',
    parameters: {
      asset: { type: 'string', description: 'Hyperliquid market name, such as BTC. A contract address is rejected.' },
      interval: { type: 'string', description: 'Candle interval, such as 4h.' },
      candleCount: { type: 'number', description: 'Number of candles to keep.' },
      analysisType: { type: 'string', description: 'Library analysis id, underscores, no hyphens.' },
      mode: { type: 'string', description: 'dry-run, backtest, or live.' },
      momentum: { type: 'boolean', description: 'When true, an open requires a clear momentum idea on the same side. A close does not.' },
      candlestick: { type: 'boolean', description: 'When true, an open requires a clear candlestick idea on the same side. A close does not.' },
      macd: { type: 'boolean', description: 'When true, an open requires a clear MACD crossover idea on the same side. A close does not.' },
      analysisSettings: { type: 'object', description: 'Periods and entry settings for the named type. Passed in by the caller. minConfidenceCandles from the candlestick desk block is the hit gate for candlestick_patterns and for the candlestick switch. Default 0.8 when that line is absent. fastPeriod, slowPeriod, signalPeriod, pullbackBars, and crossLookback are applied only to macd_crossover. When those lines are absent the library uses 12, 26, 9, pullbackBars 2, and crossLookback 0.' },
      stopToEntry: { type: 'string', description: 'Two percents, such as "50 5" or "50% 5%". When the previous candle closes at least the first percent of the way from entry to target, move the stop once to entry plus the second percent of that distance.' },
      addToPosition: { type: 'string', description: 'Two percents, such as "50 25". When the previous candle closes at least the first percent of the way from entry to target, add the second percent of the remaining free collateral once.' },
      removeFromPosition: { type: 'string', description: 'Two percents, such as "75 50". When the previous candle closes at least the first percent of the way from entry to target, close the second percent of the current position once.' },
      trailingStop: { type: 'string', description: 'Two percents, such as "50 5". When the previous candle closes at least the first percent of the way from entry to target, set the stop back from that close by the second percent of the entry-to-target range. Later closes tighten it again.' },
      noSaleCandles: { type: 'number', description: 'Whole number of candles after the position opens during which an opposite idea does not close it. The opening candle counts as 0. Default 1. 0 allows a direction change on the opening candle.' },
      reclaim: { type: 'number', description: 'Whole number of bars after the trigger candle. The trigger candle is candle 0. Omit it to open as soon as the idea is clear. The idea is dropped if that many bars pass with no wick through the original invalidation, or with no candle close back through that level.' },
      message: { type: 'boolean', description: 'When true, and mode is not backtest, at the start post spot USDC available, the perp account value, the unrealised PnL of open perpetuals, and the open position on this market: long or short, entry, target, invalidation, and the mark price. No open position says there is no currently open position. The first post opens one KeyGen thread. Later posts reply on that thread. The same account text is sent to Telegram when that webhook is configured. An open, a close, or a rule update on that run is a second reply on the same thread, with the action and the price, and that reply is sent to Telegram. A level update names the entry, the new invalidation, and the new target, and that same text is sent to Telegram. A resting order in the same direction with new prices is replaced on that run. The note says the order is updated and names the new entry, invalidation, and target, and that same text is sent to Telegram. Backtest does not post.' },
      keygen: { type: 'string', description: 'KeyGen id to read and message. Omit it to use the preferred KeyGen for this chat. An Ethereum address is rejected.' },
      lookbackDays: { type: 'number' },
      percent: { type: 'number' },
      initialBalanceUsdc: { type: 'string' },
      maxSeriesPoints: { type: 'number' },
      chainId: { type: 'number' },
    },
    async execute(args) {
      const setupNotice = readInstantSetupNotice(pi)
      let accountNotice = null
      let keyGen = null
      const finish = (result) => {
        if (!result || typeof result !== 'object') return result
        const extra = {}
        if (setupNotice) extra.setupNotice = setupNotice
        if (accountNotice) Object.assign(extra, accountNotice)
        if (keyGen && keyGen.keyGenId) extra.keyGenId = keyGen.keyGenId
        return Object.keys(extra).length ? { ...result, ...extra } : result
      }
      const asset = String(args.asset || '').trim()
      if (!asset) return finish({ error: 'Pass a Hyperliquid market name, such as BTC.' })
      if (isAddress(asset)) {
        return finish({ error: 'A contract address is rejected. Pass the Hyperliquid market name, such as BTC.' })
      }
      const interval = String(args.interval || '4h')
      const candleCount = Math.floor(Number(args.candleCount))
      if (!Number.isFinite(candleCount) || candleCount < 2) {
        return finish({ error: 'candleCount must be a number of candles.' })
      }
      const analysisType = String(args.analysisType || '')
      if (!ANALYSIS_TYPES.includes(analysisType)) {
        return finish({ error: `analysisType must be one of: ${ANALYSIS_TYPES.join(', ')}.` })
      }
      const mode = String(args.mode || 'dry-run')
      if (mode !== 'dry-run' && mode !== 'backtest' && mode !== 'live') {
        return finish({ error: 'mode must be dry-run, backtest, or live.' })
      }
      const settings = args.analysisSettings && typeof args.analysisSettings === 'object' ? { ...args.analysisSettings } : {}
      const minConfidenceCandles = resolveMinConfidenceCandles(settings)
      const chainId = Number(args.chainId) > 0 ? Number(args.chainId) : CHAIN_ID
      const percent = Number(args.percent) > 0 ? Number(args.percent) : 50
      const momentumOn = asBool(args.momentum)
      const candlestickOn = asBool(args.candlestick)
      const macdOn = asBool(args.macd)
      const messageOn = messageRequested(args.message)
      const chosenKeyGen = keyGenArgument(args.keygen)
      if (chosenKeyGen.error) return finish({ error: chosenKeyGen.error })
      try {
        keyGen = await resolvePluginKeyGen(pi, chosenKeyGen.id)
      } catch (err) {
        return finish({ error: err instanceof Error ? err.message : String(err) })
      }
      const parsedRules = parseManagementRules(args)
      if (parsedRules.error) return finish({ error: parsedRules.error })
      const management = parsedRules.rules
      const noSale = parseNoSaleCandles(ruleField(args, ['noSaleCandles', 'no-sale-candles', 'no_sale_candles']))
      if (noSale.error) return finish({ error: noSale.error })
      const noSaleCandles = noSale.candles
      const reclaim = parseReclaimBars(ruleField(args, ['reclaim', 'reclaimBars', 'reclaim-bars']))
      if (reclaim.error) return finish({ error: reclaim.error })
      const reclaimBarCount = reclaim.bars

      let resolved
      try {
        resolved = await hl.hyperliquidResolvePerpMarket({ chainId, coin: asset })
      } catch (err) {
        return finish({ error: err instanceof Error ? err.message : String(err) })
      }
      const market = resolved.name || resolved.coin
      const leverageRead = await readKeyGenLeverage(hl, chainId, market, keyGen.address)
      if (leverageRead.error) return finish({ error: leverageRead.error })

      if (messageOn && mode !== 'backtest') {
        const posted = await postAccountStatus(
          pi,
          hl,
          chainId,
          keyGen.address,
          keyGen.keyGenId,
          leverageRead.accountValue,
          market,
          leverageRead.markPx,
        )
        if (posted.error) return finish({ error: posted.error })
        accountNotice = posted.notice
      }

      const book = await readBook(hl, chainId, market, mode, keyGen.address)
      if (book.error) return finish({ error: book.error })
      if (mode === 'live' && !book.position) {
        const leftover = await readPatternBarCount(keyGen.address, market)
        if (leftover) await writePatternBarCount(keyGen.address, market, 0)
        const leftoverContext = await readPatternContext(keyGen.address, market)
        if (leftoverContext) await writePatternContext(keyGen.address, market, null)
      }
      const fetchCandles = async (requested) => {
        const needed = lookbackDays(interval, requested)
        const days = Math.max(Number(args.lookbackDays) > 0 ? Number(args.lookbackDays) : 0, needed)
        const fetched = await hl.hyperliquidFetchOhlcvSummary({
          chainId,
          coin: market,
          interval,
          dex: resolved.dex,
          lookbackDays: days,
        })
        return (fetched.ohlcv && fetched.ohlcv.candles ? fetched.ohlcv.candles : []).slice(-requested)
      }

      if (mode === 'backtest') {
        const history = await fetchCandles(candleCount * 2)
        if (history.length < candleCount) {
          return finish({ error: `Hyperliquid returned ${history.length} candles; candleCount is ${candleCount}.` })
        }
        const candles = history.slice(-candleCount)
        const earlierCandles = history.slice(0, history.length - candles.length)
        return finish(await backtest({
          pi,
          ideas,
          analysisType,
          candles,
          earlierCandles,
          settings,
          minConfidenceCandles,
          momentumOn,
          candlestickOn,
          macdOn,
          market,
          interval,
          candleCount,
          percent,
          management,
          leverage: leverageRead.leverage,
          szDecimals: resolved.szDecimals,
          noSaleCandles,
          reclaimBars: reclaimBarCount,
          initialBalanceUsdc: args.initialBalanceUsdc || '1000',
          maxSeriesPoints: Number(args.maxSeriesPoints) > 0 ? Math.floor(Number(args.maxSeriesPoints)) : 400,
        }))
      }

      let candles = await fetchCandles(candleCount)
      if (candles.length < candleCount) {
        return finish({ error: `Hyperliquid returned ${candles.length} candles; candleCount is ${candleCount}.` })
      }
      let primary = await runAnalysis(pi, ideas, analysisType, candles, settings, minConfidenceCandles)
      if (primary.error) return finish({ error: primary.error })
      if (analysisType === 'chart_patterns') {
        let history = null
        while (largePatternTouchesWindowEdge(primary.analysis, candles.length)) {
          const next = nextPatternWindowCount(candleCount, candles.length)
          if (next <= candles.length) break
          if (!history) {
            history = await fetchCandles(candleCount * 2)
            if (history.length <= candles.length) break
          }
          const widened = history.slice(-next)
          if (widened.length <= candles.length) break
          candles = widened
          primary = await runAnalysis(pi, ideas, analysisType, candles, settings, minConfidenceCandles)
          if (primary.error) return finish({ error: primary.error })
        }
      }
      let decision = await decide({
        pi,
        ideas,
        primary: primary.idea,
        analysisType,
        candles,
        settings,
        minConfidenceCandles,
        momentumOn,
        candlestickOn,
        macdOn,
        position: book.position,
      })
      if (decision.error) return finish({ error: decision.error })
      const rows = candleRows(candles)
      const last = rows.at(-1)
      let entry = ideaEntryPrice(decision.idea)
      const lastClose = last && last.close
      let storedContext = null
      let patternRetarget = null
      let pictureTighten = null
      if (book.position && analysisType === 'chart_patterns') {
        storedContext = await readPatternContext(keyGen.address, market)
        const exit = largePatternPositionExit(
          book.position,
          lastClose,
          storedContext,
          primary.analysis && primary.analysis.largePatternPicture,
          book.entry,
        )
        if (exit && exit.action === 'tighten-stop') {
          pictureTighten = exit
          if (decision.decision === 'close') {
            decision = {
              decision: 'nothing',
              reason: exit.reason,
              idea: decision.idea,
              side: decision.side,
            }
          }
        } else if (exit && exit.action === 'close') {
          decision = {
            decision: 'close',
            reason: exit.reason,
            idea: decision.idea,
            side: book.position,
          }
        } else if (exit && exit.action === 'update-target') {
          patternRetarget = exit
          if (decision.decision === 'close') {
            decision = {
              decision: 'nothing',
              reason: exit.reason,
              idea: decision.idea,
              side: book.position,
            }
          }
        }
      }
      let bounceLineStop = null
      if (analysisType === 'chart_patterns' && decision.idea && ideaIsBounce(decision.idea)) {
        const atr = averageTrueRange(rows, atrPeriodFromSettings(settings))
        const offsetStopPrice = bounceOffsetStop(primary.analysis, decision.idea, rows, atr, settings)
        if (offsetStopPrice) {
          bounceLineStop = offsetStopPrice
          if (!book.position && applyBounceStop(decision.idea, offsetStopPrice, lastClose, 'ATR offset') && decision.decision === 'open') {
            entry = ideaEntryPrice(decision.idea)
          }
        }
      }
      let sweepOpened = false
      let sweepWaiting = false
      let sweepNote = ''
      if (mode !== 'backtest') {
        const stateFileEarly = threadStatePath()
        const bounceOpen = ideaIsBounce(decision.idea) && decision.decision === 'open'
        const flagBounce = ideaIsFlagBounce(decision.idea) && decision.decision === 'open'
        const storedSweep = await readSweepEntry(stateFileEarly, keyGen.address, market)
        const flagWait = storedSweep && storedSweep.kind === 'flag-bounce'
        if (book.position || !(reclaimBarCount > 0)) {
          if (storedSweep) await writeSweepEntry(stateFileEarly, keyGen.address, market, null)
        } else if (bounceOpen && !flagBounce) {
          if (storedSweep) await writeSweepEntry(stateFileEarly, keyGen.address, market, null)
        } else if (flagWait || flagBounce) {
          const nowMs = Date.now()
          const intervalMs = intervalMsFromHours(INTERVAL_HOURS[interval]) || ((intervalSecFromRows(rows) || 0) * 1000) || null
          const closed = closedRows(rows, nowMs, intervalMs)
          const mark = leverageRead.markPx > 0
            ? leverageRead.markPx
            : (closed.at(-1) && closed.at(-1).close) || lastClose
          const sweep = resolveFlagBounceWait({
            state: flagWait ? storedSweep : null,
            idea: decision.idea,
            analysis: primary.analysis,
            canArm: flagBounce,
            rows,
            nowMs,
            intervalMs,
            currentPrice: mark,
            atr: averageTrueRange(closed, atrPeriodFromSettings(settings)),
            settings,
            reclaimBars: reclaimBarCount,
          })
          await writeSweepEntry(stateFileEarly, keyGen.address, market, sweep.state)
          if (sweep.action === 'wait' || sweep.action === 'drop') {
            decision = { decision: 'nothing', reason: sweep.reason, idea: decision.idea, side: null }
            sweepWaiting = true
            sweepNote = sweep.reason
          } else if (sweep.action === 'open') {
            decision = {
              decision: 'open',
              reason: sweep.reason,
              idea: sweep.idea || decision.idea,
              side: (sweep.idea && sweep.idea.side) || decision.side,
              candlestickPattern: decision.candlestickPattern,
            }
            entry = ideaEntryPrice(decision.idea)
            sweepOpened = true
            sweepNote = sweep.reason
          } else if (storedSweep && !flagWait) {
            await writeSweepEntry(stateFileEarly, keyGen.address, market, null)
          }
        } else if (bounceOpen) {
          if (storedSweep) await writeSweepEntry(stateFileEarly, keyGen.address, market, null)
        } else {
          const heldRetest = mode === 'live' && analysisType === 'chart_patterns'
            ? await readRetestHold(stateFileEarly, keyGen.address, market)
            : null
          if (!heldRetest) {
            const nowMs = Date.now()
            const intervalMs = intervalMsFromHours(INTERVAL_HOURS[interval]) || ((intervalSecFromRows(rows) || 0) * 1000) || null
            const closed = closedRows(rows, nowMs, intervalMs)
            const mark = leverageRead.markPx > 0
              ? leverageRead.markPx
              : (closed.at(-1) && closed.at(-1).close) || lastClose
            const sweep = resolveSweepOpen({
              state: storedSweep,
              idea: decision.idea,
              canArm: decision.decision === 'open',
              rows,
              nowMs,
              intervalMs,
              currentPrice: mark,
              atr: averageTrueRange(closed, atrPeriodFromSettings(settings)),
              settings,
              reclaimBars: reclaimBarCount,
            })
            await writeSweepEntry(stateFileEarly, keyGen.address, market, sweep.state)
            if (sweep.action === 'wait' || sweep.action === 'drop') {
              decision = { decision: 'nothing', reason: sweep.reason, idea: decision.idea, side: null }
              sweepWaiting = true
              sweepNote = sweep.reason
            } else if (sweep.action === 'open') {
              const nextIdea = { ...decision.idea, ...sweep.idea }
              if (!sweep.idea.target) delete nextIdea.target
              decision = {
                decision: 'open',
                reason: sweep.reason,
                idea: nextIdea,
                side: sweep.idea.side,
                candlestickPattern: decision.candlestickPattern,
              }
              entry = sweep.entry
              sweepOpened = true
              sweepNote = sweep.reason
            }
          }
        }
      }
      let liveDecision = decision.decision
      let liveReason = decision.reason
      let payload = {}
      let entryNote = ''
      let entryBlocked = false
      const readEntryOffer = async (side, limitPx, orderSize) => {
        if (mode === 'backtest' || book.position) return { block: false, reason: '' }
        try {
          const data = await fetchL2Book(hl, chainId, market)
          return entryOfferBlock({ side, limitPx, orderSize, book: l2BookSides(data) })
        } catch {
          return entryOfferBlock({ side, limitPx, orderSize, readError: true })
        }
      }
      const readMarkStop = async (side, stop) => {
        if (mode === 'backtest' || book.position) return { block: false, reason: '' }
        if (!(Number(stop) > 0)) return { block: false, reason: '' }
        try {
          const again = await readKeyGenLeverage(hl, chainId, market, keyGen.address)
          if (again.error) return markStopBlock({ side, stop, readError: true })
          return markStopBlock({ side, mark: again.markPx, stop })
        } catch {
          return markStopBlock({ side, stop, readError: true })
        }
      }
      let restingPlan = null
      let levelChange = null
      let pictureStopReason = ''
      let patternTargetReason = ''
      let orderUpdate = null
      const pendingClose = mode === 'live' ? await readPendingClose(keyGen.address, market) : null
      let switchHeld = false
      const stateFile = threadStatePath()
      let bounceWatch = mode === 'live' && analysisType === 'chart_patterns'
        ? await readBounceWatch(stateFile, keyGen.address, market)
        : null
      let bounceTurnClose = false
      let earlyStop = null
      let earlySpent = false
      if (bounceWatch && book.position && book.position !== bounceWatch.side) {
        await writeBounceWatch(stateFile, keyGen.address, market, null)
        bounceWatch = null
      }
      if (bounceWatch && book.position === bounceWatch.side) {
        let openSec = 0
        try {
          const fills = await fetchUserFills(hl, chainId, keyGen.address)
          const openMs = positionOpenTimeMs(fills, market, book.position)
          openSec = openMs > 1e12 ? openMs / 1000 : openMs
        } catch {
          openSec = 0
        }
        const turn = bounceFarTurn(
          bounceWatch,
          rows,
          averageTrueRange(rows, atrPeriodFromSettings(settings)),
          openSec,
        )
        if (turn) {
          decision = {
            decision: 'close',
            reason: 'Price turned on the far side of the bounce.',
            idea: decision.idea,
            side: null,
          }
          bounceTurnClose = true
          await writeBounceWatch(stateFile, keyGen.address, market, null)
          bounceWatch = null
        }
      }
      if (bounceWatch && bounceWatch.early && !bounceTurnClose) {
        const atr = averageTrueRange(rows, atrPeriodFromSettings(settings))
        if (book.position === bounceWatch.side) {
          const projected = earlyBounceStop(bounceWatch, rows, last, intervalSecFromRows(rows), atr)
          const protective = projected && book.entry > 0 && (
            book.position === 'long' ? projected.stop < book.entry : projected.stop > book.entry
          )
          if (protective) {
            earlyStop = projected
            bounceWatch = { ...bounceWatch, entryLine: projected.entryLine }
            await writeBounceWatch(stateFile, keyGen.address, market, bounceWatch)
          } else if (!projected && earlyBounceStopHit(bounceWatch, rows)) {
            decision = {
              decision: 'close',
              reason: 'Price traded through the early bounce stop.',
              idea: decision.idea,
              side: null,
            }
            bounceTurnClose = true
            await writeBounceWatch(stateFile, keyGen.address, market, null)
            bounceWatch = null
          }
        } else if (!book.position && earlyBounceStopHit(bounceWatch, rows)) {
          earlySpent = true
          decision = {
            decision: 'nothing',
            reason: 'Price traded through the early bounce stop.',
            idea: decision.idea,
            side: null,
          }
          await writeBounceWatch(stateFile, keyGen.address, market, null)
          bounceWatch = null
        }
      }
      if (mode === 'live' && !bounceTurnClose && noSaleCandles > 0 && book.position && (decision.decision === 'close' || pendingClose)) {
        const since = await liveCandlesSinceOpen(hl, chainId, keyGen.address, market, book.position, rows)
        if (since == null || since < noSaleCandles) {
          switchHeld = true
          if (decision.decision === 'close') {
            decision = applyNoSaleCandles(decision, since, noSaleCandles).decision
          }
        }
      }
      const retryClose = mode === 'live'
        && !switchHeld
        && decision.decision !== 'close'
        && shouldRetryUnfilledClose(pendingClose, book.position, decision.side)
      let retestHold = mode === 'live' && analysisType === 'chart_patterns'
        ? await readRetestHold(stateFile, keyGen.address, market)
        : null
      if (retestHold && book.position) {
        await writeRetestHold(stateFile, keyGen.address, market, null)
        retestHold = null
      }
      if (mode === 'live' && !book.position) {
        const openOrders = await restingOpenOrders(hl, chainId, keyGen.address)
        if (!openOrders.known) {
          if (retestHold || decision.decision === 'open') {
            return finish({ error: 'Open orders could not be read, so no new order was sent.' })
          }
        } else if (retestHold && cancelUnfilledEntries(openOrders.orders, market).length === 0) {
          await writeRetestHold(stateFile, keyGen.address, market, null)
          retestHold = null
        }
        if (openOrders.known && earlySpent) {
          restingPlan = {
            hold: null,
            cancel: cancelUnfilledEntries(openOrders.orders, market),
            replace: null,
            reason: 'Price traded through the early bounce stop.',
          }
          decision = { decision: 'nothing', reason: restingPlan.reason, idea: decision.idea, side: null }
        } else if (openOrders.known && sweepWaiting) {
          const cancel = cancelUnfilledEntries(openOrders.orders, market)
          if (cancel.length) {
            restingPlan = {
              hold: null,
              cancel,
              replace: null,
              reason: decision.reason,
            }
          }
        } else if (openOrders.known && retestHold) {
          const projected = projectRetestHold(retestHold, last, intervalSecFromRows(rows), averageTrueRange(rows, atrPeriodFromSettings(settings)), rows)
          if (projected.action === 'end') {
            restingPlan = {
              hold: null,
              cancel: cancelUnfilledEntries(openOrders.orders, market),
              replace: null,
              reason: projected.reason,
            }
            decision = { decision: 'nothing', reason: projected.reason, idea: decision.idea, side: null }
            await writeRetestHold(stateFile, keyGen.address, market, null)
          } else if (projected.action === 'update') {
            restingPlan = planUnfilledEntries(
              openOrders.orders,
              market,
              retestIdea(retestHold, projected.entry, projected.stop),
              resolved.szDecimals,
            )
            restingPlan.reason = restingPlan.replace
              ? 'The retest is still working. The entry and stop are the broken line on the next candle.'
              : restingPlan.reason
            decision = { decision: 'nothing', reason: restingPlan.reason, idea: decision.idea, side: null }
          } else {
            restingPlan = planUnfilledEntries(openOrders.orders, market, null, resolved.szDecimals)
            restingPlan.reason = projected.reason
            decision = { decision: 'nothing', reason: projected.reason, idea: decision.idea, side: null }
          }
        } else if (openOrders.known) {
          const built = analysisType === 'chart_patterns' && decision.decision === 'open' && !sweepOpened
            ? buildRetestHold(primary.analysis, decision.idea, settings, last, intervalSecFromRows(rows), averageTrueRange(rows, atrPeriodFromSettings(settings)))
            : null
          if (built && built.blocked) {
            decision = { decision: 'nothing', reason: built.reason, idea: decision.idea, side: null }
          } else if (built) {
            decision.idea.entry = { ...(decision.idea.entry || {}), price: built.entry }
            decision.idea.invalidation = { ...(decision.idea.invalidation || {}), price: built.stop, label: 'next candle slope' }
            entry = built.entry
            await writeRetestHold(stateFile, keyGen.address, market, built.hold)
          }
          const orderIdea = decision.idea
          const bounceBuilt = analysisType === 'chart_patterns' && decision.decision === 'open'
            ? buildBounceWatch(primary.analysis, orderIdea, settings, last)
            : null
          if (bounceBuilt) {
            await writeBounceWatch(stateFile, keyGen.address, market, bounceBuilt)
          } else if (bounceWatch && cancelUnfilledEntries(openOrders.orders, market).length === 0) {
            await writeBounceWatch(stateFile, keyGen.address, market, null)
            bounceWatch = null
          }
          if (!built || !built.blocked) {
            const ideaForBook = isClearSide(orderIdea) ? orderIdea : null
            restingPlan = planUnfilledEntries(openOrders.orders, market, ideaForBook, resolved.szDecimals)
          }
        }
      }
      if (mode === 'live' && pictureTighten && book.position && decision.decision !== 'close') {
        const mark = leverageRead.markPx > 0 ? leverageRead.markPx : 0
        const proposed = pictureStopBeyondPrice(
          book.position,
          mark,
          averageTrueRange(rows, atrPeriodFromSettings(settings)),
        )
        if (proposed) {
          const resting = await restingTriggers(hl, chainId, keyGen.address, market, book.position === 'long', book.entry)
          if (resting.known && stopTightens(book.position, proposed, resting.stop) && !pricesMatch(proposed, resting.stop)) {
            levelChange = { stop: proposed, target: null }
            pictureStopReason = pictureTighten.reason
          }
        }
      }
      if (
        mode === 'live'
        && bounceLineStop
        && book.position
        && decision.side === book.position
        && decision.decision !== 'close'
        && !pictureStopReason
      ) {
        const mark = leverageRead.markPx > 0 ? leverageRead.markPx : lastClose
        const beyondMark = book.position === 'long' ? bounceLineStop < mark : bounceLineStop > mark
        if (beyondMark) {
          const resting = await restingTriggers(hl, chainId, keyGen.address, market, book.position === 'long', book.entry)
          if (resting.known && stopTightens(book.position, bounceLineStop, resting.stop) && !pricesMatch(bounceLineStop, resting.stop)) {
            levelChange = { stop: bounceLineStop, target: null }
            pictureStopReason = 'The bounce stop sits the desk invalidation offset beyond the trendline.'
          }
        }
      }
      if (mode === 'live' && book.position && earlyStop && decision.decision !== 'close' && !pictureStopReason) {
        const resting = await restingTriggers(hl, chainId, keyGen.address, market, book.position === 'long', book.entry)
        if (resting.known && !pricesMatch(earlyStop.stop, resting.stop)) {
          levelChange = { stop: earlyStop.stop, target: null }
        }
      } else if (
        mode === 'live'
        && !pictureStopReason
        && decision.decision === 'nothing'
        && book.position
        && decision.side === book.position
        && !(bounceWatch && bounceWatch.early)
      ) {
        const resting = await restingTriggers(hl, chainId, keyGen.address, market, book.position === 'long', book.entry)
        const levelIdea = decision.idea
        const ideaBars = ideaBarCount(levelIdea)
        const storedBars = await readPatternBarCount(keyGen.address, market)
        const openedBars = storedBars || ideaBars
        if (resting.known) levelChange = ideaLevelChange(book.position, book.entry, levelIdea, resting, openedBars)
        if (storedContext && levelChange && levelChange.target != null) {
          levelChange = levelChange.stop != null ? { stop: levelChange.stop, target: null } : null
        }
        if (levelChange && levelChange.target != null && ideaBars) {
          await writePatternBarCount(keyGen.address, market, ideaBars)
        } else if (!storedBars && ideaBars) {
          await writePatternBarCount(keyGen.address, market, ideaBars)
        }
      }
      if (
        mode === 'live'
        && book.position
        && decision.decision !== 'close'
        && (patternRetarget || storedContext)
      ) {
        const wanted = Number(
          (patternRetarget && patternRetarget.context && patternRetarget.context.target)
          || (storedContext && storedContext.target),
        )
        if (targetBeyondEntry(book.position, book.entry, wanted)) {
          const resting = await restingTriggers(hl, chainId, keyGen.address, market, book.position === 'long', book.entry)
          if (resting.known && !pricesMatch(wanted, resting.target)) {
            levelChange = {
              stop: levelChange && levelChange.stop != null ? levelChange.stop : null,
              target: wanted,
            }
            patternTargetReason = patternRetarget
              ? patternRetarget.reason
              : (targetIsFurther(book.position, wanted, resting.target)
                ? LARGE_PATTERN_TARGET_OUT
                : LARGE_PATTERN_TARGET_FOLLOW)
          }
        }
      }
      const managed = !switchHeld && !retryClose && !levelChange && decision.decision !== 'close' && book.position && managementActive(management)
        ? await liveManagement({
          pi,
          hl,
          chainId,
          book,
          rows,
          rules: management,
          leverage: leverageRead.leverage,
          withdrawable: leverageRead.withdrawable,
          market,
          address: keyGen.address,
          szDecimals: resolved.szDecimals,
          idea: decision.idea,
        })
        : null
      if (restingPlan && restingPlan.replace) {
        const offer = await readEntryOffer(
          decision.idea && decision.idea.side,
          Number(restingPlan.replace.limitPxHuman),
          Number(restingPlan.replace.szHuman),
        )
        if (offer.block) {
          entryBlocked = true
          entryNote = `${offer.reason} The resting order stays.`
          liveDecision = 'nothing'
          liveReason = sweepNote ? `${sweepNote} ${entryNote}` : entryNote
          payload = {}
        } else {
          liveDecision = 'cancel'
          liveReason = 'The resting order is cancelled. The new order is placed on the next run, after this cancel is on the chain.'
          payload = signaturePayload(restingPlan.cancel)
        }
      } else if (restingPlan && restingPlan.cancel.length) {
        const actions = restingPlan.cancel
        liveDecision = 'cancel'
        liveReason = restingPlan.reason
        payload = signaturePayload(actions)
      } else if (restingPlan && restingPlan.hold) {
        liveDecision = 'resting'
        liveReason = restingPlan.reason
        payload = {}
      } else if (levelChange) {
        const action = levelUpdateAction(market, book.position, levelChange)
        liveDecision = 'update-levels'
        liveReason = pictureStopReason && levelChange.stop != null && levelChange.target == null
          ? pictureStopReason
          : levelChange.target != null && levelChange.stop != null
          ? (patternTargetReason
            ? 'The open perpetual stays in this direction. The stop tightens and the target moves with the large pattern.'
            : 'The open perpetual stays in this direction. The stop tightens and the target moves out with a larger pattern.')
          : levelChange.target != null
            ? (patternTargetReason || 'The open perpetual stays in this direction. The target moves out with a larger pattern.')
            : 'The open perpetual stays in this direction. The stop tightens.'
        payload = { actions: [action], ...action }
      } else if (managed && managed.actions.length) {
        const first = managed.actions[0]
        liveDecision = first.action
        liveReason = managed.reason
        payload = signaturePayload([first])
      } else if (decision.decision === 'open') {
        const collateral = mode === 'live' ? leverageRead.accountValue : book.paperUsdc
        const notional = tradableNotional(collateral, percent, leverageRead.leverage)
        if (!(entry > 0)) return finish({ error: 'The trade idea has no entry price.' })
        if (mode === 'live' && !(collateral > 0)) {
          return finish({ error: 'The KeyGen perp account has no collateral for this order.' })
        }
        if (mode === 'live' && notional / leverageRead.leverage > collateral) {
          return finish({ error: 'The KeyGen perp collateral is below the sized order.' })
        }
        const orderSize = Number(roundTo(notional / entry, resolved.szDecimals))
        const offer = await readEntryOffer(decision.idea && decision.idea.side, entry, orderSize)
        if (offer.block) {
          entryBlocked = true
          entryNote = offer.reason
          liveDecision = 'nothing'
          liveReason = sweepNote ? `${sweepNote} ${entryNote}` : entryNote
          payload = {}
        } else {
          const orderIdea = decision.idea
          const levels = protectiveLevels(orderIdea && orderIdea.side, entry, orderIdea)
          const markStop = await readMarkStop(orderIdea && orderIdea.side, levels.invalidation)
          if (markStop.block) {
            entryBlocked = true
            entryNote = markStop.reason
            liveDecision = 'nothing'
            liveReason = sweepNote ? `${sweepNote} ${entryNote}` : entryNote
            payload = {}
          } else {
            payload = openOrderFromIdea(market, orderIdea, notional / entry, resolved.szDecimals)
          }
        }
      } else if ((decision.decision === 'close' || retryClose) && book.position) {
        const openOrders = await restingOpenOrders(hl, chainId, keyGen.address)
        const mark = leverageRead.markPx > 0 ? leverageRead.markPx : lastClose
        const planned = planThesisClose({
          coin: market,
          positionSide: book.position,
          positionSize: book.positionSize,
          mark,
          orders: openOrders.known ? openOrders.orders : [],
          szDecimals: resolved.szDecimals,
        })
        if (!(num(planned.close.limitPxHuman) > 0) || !(num(planned.close.szHuman) > 0)) {
          return finish({ error: 'No mark price for the close.' })
        }
        const actions = planned.actions
        liveDecision = 'close'
        liveReason = retryClose
          ? 'The previous close did not fill. The position is still open.'
          : decision.reason
        payload = signaturePayload(actions)
      }
      let venueCloses = []
      let fillMark = null
      if (mode === 'live') {
        const found = await readVenueCloseReport(hl, chainId, keyGen.address, market)
        venueCloses = found.closes
        fillMark = found.mark
      }
      if (messageOn) {
        const events = positionEvents({
          market,
          positionSide: book.position,
          decisionSide: decision.side,
          decision: liveDecision,
          entry: book.entry,
          payload,
          ideaLabel: tradeIdeaLabel(decision.idea),
          resting: restingPlan && restingPlan.replace ? null : restingHoldNote(restingPlan && restingPlan.hold),
          orderUpdate,
          venueCloses,
        })
        let body = decisionNoteBody(events, primary.analysis, {
          idea: decision.idea,
        })
        if (sweepNote && body) body = `${body}\n${sweepNote}`
        if (entryNote && entryBlocked && body) body = `${body}\n${entryNote}`
        if (body) {
          const posted = await postPositionNote(pi, body, keyGen.address, keyGen.keyGenId, {
            telegram: true,
          })
          if (posted.error) return finish({ error: posted.error })
          accountNotice = { ...(accountNotice || {}), ...posted.notice }
        } else if (mode !== 'backtest') {
          const posted = await postNoTradeNote(pi, keyGen.address, keyGen.keyGenId, {
            idea: decision.idea,
            reason: liveReason,
            preferReason: Boolean(sweepNote || (entryNote && entryBlocked)),
            position: book.position,
          }, primary.analysis)
          if (posted.error) return finish({ error: posted.error })
          accountNotice = { ...(accountNotice || {}), ...posted.notice }
        }
      } else if (mode !== 'backtest' && ((entryNote && entryBlocked) || sweepNote)) {
        const note = [sweepNote, entryNote && entryBlocked ? entryNote : ''].filter(Boolean).join(' ')
        const posted = await postPositionNote(pi, pluginMessage(note), keyGen.address, keyGen.keyGenId, {
          telegram: true,
        })
        if (posted.error) return finish({ error: posted.error })
        accountNotice = { ...(accountNotice || {}), ...posted.notice }
      }
      if (mode === 'live') {
        const pendingBotClose = book.position && liveDecision === 'close'
          ? { side: book.position, atMs: Date.now() }
          : null
        if ((fillMark && (venueCloses.length === 0 || messageOn)) || pendingBotClose || pendingClose) {
          await saveFillMark(keyGen.address, market, fillMark, pendingBotClose)
        }
        if (liveDecision === 'open') {
          const bars = ideaBarCount(decision.idea)
          if (bars) await writePatternBarCount(keyGen.address, market, bars)
          await writePatternContext(
            keyGen.address,
            market,
            governingContextFromIdea(decision.idea, primary.analysis && primary.analysis.largePatternPicture),
          )
        } else if (liveDecision === 'close') {
          await writePatternBarCount(keyGen.address, market, 0)
          await writePatternContext(keyGen.address, market, null)
        } else if (patternRetarget) {
          await writePatternContext(keyGen.address, market, patternRetarget.context)
        }
      }
      return finish({
        mode,
        decision: liveDecision,
        reason: liveReason,
        market,
        candleCount: candles.length,
        analysisType,
        analysisSettings: settings,
        leverage: leverageRead.leverage,
        balanceRead: book.balanceRead,
        ...(mode === 'live' ? { spotUsdc: String(book.spot), perpAccountValue: String(leverageRead.accountValue) } : {}),
        side: (liveDecision === 'close' || (managed && managed.actions.length) ? book.position : decision.side) || null,
        confidence: decision.idea ? decision.idea.confidence : null,
        position: book.position,
        ...payload,
      })
    },
  })
}

async function sendTelegramStatus(pi, body) {
  if (!pi || typeof pi.sendTelegram !== 'function') return { sent: false }
  try {
    await pi.sendTelegram(body)
    return { sent: true }
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err)
    if (telegramIsUnconfigured(text)) return { sent: false }
    return { sent: false, error: text }
  }
}

async function postAccountStatus(pi, hl, chainId, address, keyGenId, perpAccountUsd, market, markPx) {
  let balances
  let positions
  let orders = []
  try {
    const jobs = [
      hl.hyperliquidFetchUsdClassBalancesSummary({ chainId, executorAddress: address }),
      hl.hyperliquidFetchPositionsForExecutor({ chainId, executorAddress: address }),
    ]
    if (typeof hl.hyperliquidFetchOrdersForExecutor === 'function') {
      jobs.push(hl.hyperliquidFetchOrdersForExecutor({ chainId, executorAddress: address }).catch(() => ({ orders: [] })))
    }
    const fetched = await Promise.all(jobs)
    balances = fetched[0]
    positions = fetched[1]
    orders = fetched[2] && fetched[2].orders ? fetched[2].orders : []
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
  const spot = num(balances && balances.balances && balances.balances.spotUsdcAvailable) || 0
  const unrealised = sumUnrealisedPnl(positions && positions.positions)
  const position = openPositionSnapshot(market, positions && positions.positions, orders, markPx, hl)
  const body = accountStatusMessage(spot, perpAccountUsd, unrealised, position)
  const sent = await sendAccountThread(pi, address, body, keyGenId)
  if (sent.error) return sent
  const telegram = await sendTelegramStatus(pi, body)
  return {
    notice: {
      accountMessage: body,
      ...(sent.posted && sent.posted.id ? { keyGenMessageId: sent.posted.id } : {}),
      ...(sent.threadId ? { keyGenThreadId: sent.threadId } : {}),
      telegramSent: telegram.sent,
      ...(telegram.error ? { telegramError: telegram.error } : {}),
      ...(sent.threadError ? { threadError: sent.threadError } : {}),
    },
  }
}

async function postNoTradeNote(pi, address, keyGenId, decision, analysis) {
  const body = noTradeNote(decision, analysis)
  const sent = await sendAccountThread(pi, address, body, keyGenId)
  if (sent.error) return sent
  const telegram = await sendTelegramStatus(pi, body)
  return {
    notice: {
      positionMessage: body,
      ...(sent.posted && sent.posted.id ? { positionMessageId: sent.posted.id } : {}),
      ...(sent.threadId ? { keyGenThreadId: sent.threadId } : {}),
      ...(sent.threadError ? { threadError: sent.threadError } : {}),
      ...(telegram.error ? { telegramSent: false, telegramError: telegram.error } : {}),
    },
  }
}

async function postPositionNote(pi, body, address, keyGenId, options) {
  const sent = await sendAccountThread(pi, address, body, keyGenId)
  if (sent.error) return sent
  const telegram = options && options.telegram ? await sendTelegramStatus(pi, body) : null
  return {
    notice: {
      positionMessage: body,
      ...(sent.posted && sent.posted.id ? { positionMessageId: sent.posted.id } : {}),
      ...(sent.threadId ? { keyGenThreadId: sent.threadId } : {}),
      ...(sent.threadError ? { threadError: sent.threadError } : {}),
      ...(telegram ? { telegramSent: telegram.sent } : {}),
      ...(telegram && telegram.error ? { telegramError: telegram.error } : {}),
    },
  }
}

async function sendAccountThread(pi, address, body, keyGenId) {
  const file = threadStatePath()
  const rootId = await readKeyGenThreadId(file, address)
  let posted
  let savedRoot = rootId
  try {
    posted = await pi.sendKeyGenMessage(keyGenPostForThread(rootId, body, keyGenId))
  } catch (err) {
    if (!rootId || !replyTargetMissing(err)) {
      return { error: err instanceof Error ? err.message : String(err) }
    }
    try {
      posted = await pi.sendKeyGenMessage(keyGenPostForThread('', body, keyGenId))
    } catch (err2) {
      return { error: err2 instanceof Error ? err2.message : String(err2) }
    }
    savedRoot = ''
  }
  const threadId = savedRoot || (posted && posted.id) || ''
  let threadError = ''
  if (threadId && threadId !== rootId) {
    const wrote = await writeKeyGenThreadId(file, address, threadId)
    if (!wrote.ok) threadError = wrote.error || 'The KeyGen thread id was not saved.'
  }
  return { posted, threadId, ...(threadError ? { threadError } : {}) }
}

async function readKeyGenLeverage(hl, chainId, market, address) {
  const fetched = await hl.hyperliquidFetchOpenMarketContext({
    chainId,
    executorAddress: String(address).trim(),
    coin: market,
  })
  const context = fetched && fetched.context
  const label = context && context.activeAsset && context.activeAsset.leverageLabel
  const leverage = parseLeverageLabel(label)
  if (leverage == null) {
    return { error: 'Hyperliquid did not return leverage for this KeyGen and market.' }
  }
  const accountValue = num(context && context.account && context.account.accountValueUsd) || 0
  const withdrawable = num(context && context.account && context.account.withdrawableUsd) || 0
  const markPx = num(context && context.activeAsset && context.activeAsset.markPx) || 0
  return { leverage, accountValue, withdrawable, markPx }
}

async function readBook(hl, chainId, market, mode, address) {
  if (mode !== 'live') {
    return { position: null, paperUsdc: 1000, balanceRead: false }
  }
  const balances = await hl.hyperliquidFetchUsdClassBalancesSummary({ chainId, executorAddress: address })
  const spot = num(balances.balances && balances.balances.spotUsdcAvailable) || 0
  const positions = await hl.hyperliquidFetchPositionsForExecutor({ chainId, executorAddress: address })
  const row = (positions.positions || []).find((item) => String(item.coin || '').toLowerCase() === market.toLowerCase())
  return {
    position: row ? (row.isLong ? 'long' : 'short') : null,
    positionSize: row && num(row.size) ? num(row.size) : 0,
    entry: row ? num(row.entryPx) || 0 : 0,
    margin: row ? num(row.marginUsedUsd) || 0 : 0,
    paperUsdc: spot,
    balanceRead: true,
    spot,
  }
}

function restingHoldNote(entry) {
  if (!entry) return null
  const note = {
    action: 'resting',
    side: entry.side,
    limitPxHuman: roundTo(entry.limit, 6),
  }
  if (entry.stop != null) note.stopLossTriggerPxHuman = roundTo(entry.stop, 6)
  if (entry.target != null) note.takeProfitTriggerPxHuman = roundTo(entry.target, 6)
  return note
}

async function restingOpenOrders(hl, chainId, address) {
  if (!hl || typeof hl.hyperliquidFetchOrdersForExecutor !== 'function') {
    return { orders: [], known: false }
  }
  try {
    const fetched = await hl.hyperliquidFetchOrdersForExecutor({ chainId, executorAddress: address })
    return { orders: fetched && fetched.orders ? fetched.orders : [], known: true }
  } catch {
    return { orders: [], known: false }
  }
}

async function restingTriggers(hl, chainId, address, market, isLong, entry) {
  if (!hl || typeof hl.hyperliquidFetchOrdersForExecutor !== 'function') {
    return { stop: null, target: null, known: false }
  }
  try {
    const fetched = await hl.hyperliquidFetchOrdersForExecutor({ chainId, executorAddress: address })
    return {
      ...positionTriggers(hl, fetched && fetched.orders, market, isLong, entry),
      known: true,
    }
  } catch {
    return { stop: null, target: null, known: false }
  }
}

function protectiveKind(order, classify, hint) {
  if (!order || order.trailingStop) return null
  const type = String(order.orderType || '').toLowerCase()
  if (type.includes('trailing')) return null
  if (type.includes('take profit')) return 'tp'
  if (type.includes('stop')) return 'sl'
  if (typeof classify !== 'function') return null
  try {
    const kind = classify(order, hint)
    return kind === 'tp' || kind === 'sl' ? kind : null
  } catch {
    return null
  }
}

// A triggered stop-limit clears triggerPx and rests at limitPx. That limit is the invalidation.
function protectivePrice(order) {
  const trigger = num(order && order.triggerPx)
  if (trigger > 0) return trigger
  const limit = num(order && order.limitPx)
  if (!(limit > 0)) return null
  return String(order.triggerCondition || '').trim().toLowerCase() === 'triggered' ? limit : null
}

function positionTriggers(hl, orders, coin, isLong, entry) {
  const classify = hl && hl.hyperliquidOpenOrderTpslKind
  const hint = { isLong, referencePx: entry }
  let stop = null
  let target = null
  const name = String(coin).toLowerCase()
  const rows = []
  for (const order of orders || []) {
    rows.push(order)
    if (Array.isArray(order && order.children)) rows.push(...order.children)
  }
  for (const order of rows) {
    if (String(order && order.coin || '').toLowerCase() !== name) continue
    const kind = protectiveKind(order, classify, hint)
    const px = protectivePrice(order)
    if (!(px > 0)) continue
    if (kind === 'sl') stop = px
    if (kind === 'tp') target = px
  }
  return { stop, target }
}

function managementAction(body) {
  return { payload: body, ...body }
}

function attachMarketStop(body) {
  if (body && body.stopLossTriggerPxHuman) body.tpslExecMode = 'market'
  return body
}

function levelUpdateAction(coin, side, change) {
  const body = {
    kind: 'hyperliquid-perp',
    action: 'update-levels',
    tool: 'ctm_hyperliquid_build_update_position_tpsl_multisign',
    coin,
    side,
  }
  if (change.stop != null) body.stopLossTriggerPxHuman = roundTo(change.stop, 6)
  if (change.target != null) body.takeProfitTriggerPxHuman = roundTo(change.target, 6)
  return managementAction(attachMarketStop(body))
}

function managementActions(planned, coin, side, szDecimals) {
  const actions = []
  const reasons = []
  const stopPx = planned.trailChange != null ? planned.trailChange : planned.stopChange
  if (stopPx != null) {
    const stopLossTriggerPxHuman = roundTo(stopPx, 6)
    const rule = planned.trailChange != null ? 'trailing-stop' : 'stop-to-entry'
    actions.push(managementAction({
      kind: 'hyperliquid-perp',
      action: 'update-stop',
      rule,
      tool: 'ctm_hyperliquid_build_update_position_tpsl_multisign',
      coin,
      side,
      stopLossTriggerPxHuman,
      tpslExecMode: 'market',
    }))
    reasons.push(planned.trailChange != null
      ? `Previous close reached trailing-stop. The stop moves to ${stopLossTriggerPxHuman}.`
      : `Previous close reached stop-to-entry. The stop moves to ${stopLossTriggerPxHuman}.`)
  }
  if (planned.remove) {
    const limitPxHuman = roundTo(planned.remove.price, 6)
    const szHuman = roundTo(planned.remove.qty, szDecimals)
    actions.push(managementAction({
      kind: 'hyperliquid-perp',
      action: 'remove',
      tool: 'ctm_hyperliquid_build_close_multisign',
      coin,
      side,
      isLong: side === 'long',
      limitPxHuman,
      szHuman,
      reduceOnly: true,
    }))
    reasons.push('Previous close reached remove-from-position.')
  }
  if (planned.add) {
    const limitPxHuman = roundTo(planned.add.price, 6)
    const szHuman = roundTo(planned.add.qty, szDecimals)
    actions.push(managementAction({
      kind: 'hyperliquid-perp',
      action: 'add',
      tool: 'ctm_hyperliquid_build_limit_order_multisign',
      coin,
      side,
      isBuy: side === 'long',
      limitPxHuman,
      szHuman,
      tif: 'ioc',
      reduceOnly: false,
    }))
    reasons.push('Previous close reached add-to-position.')
  }
  if (actions.length > 1) return { actions: [actions[0]], reason: reasons[0] }
  return { actions, reason: reasons.join(' ') }
}

async function liveManagement(input) {
  const book = input.book
  const rows = input.rows || []
  const prev = rows.length >= 2 ? rows[rows.length - 2] : null
  const last = rows.length ? rows[rows.length - 1] : null
  const prevClose = prev && prev.close
  const fillPrice = last && last.close
  const entry = book.entry
  const qty = book.positionSize
  if (!(prevClose > 0) || !(fillPrice > 0) || !(entry > 0) || !(qty > 0)) {
    return { actions: [], reason: '' }
  }
  const triggers = await restingTriggers(
    input.hl,
    input.chainId,
    input.address,
    input.market,
    book.position === 'long',
    entry,
  )
  const fromIdea = protectiveLevels(book.position, entry, input.idea).target
  const target = triggers.target || fromIdea
  const margin = book.margin > 0 ? book.margin : qty * entry / input.leverage
  const planned = planManagement({
    side: book.position,
    entry,
    qty,
    margin,
    freeUsdc: input.withdrawable || 0,
    collateralIsWithdrawable: true,
    leverage: input.leverage,
    stop: triggers.stop,
    target,
    prevClose,
    fillPrice,
    rules: input.rules,
    done: { stop: false, add: false, remove: false },
  })
  return managementActions(planned, input.market, book.position, input.szDecimals)
}

async function confirmationIdea(input, analysisType) {
  if (input.analysisType === analysisType) return { idea: input.primary }
  return runAnalysis(
    input.pi,
    input.ideas,
    analysisType,
    input.candles,
    input.settings,
    input.minConfidenceCandles,
  )
}

export async function decide(input) {
  const idea = input.primary
  if (ideaIsLargeContext(idea)) {
    return {
      decision: 'nothing',
      reason: 'The large pattern is registered. A smaller pattern sets the entry.',
      idea,
      side: null,
    }
  }
  if (!isClearSide(idea)) {
    return { decision: 'nothing', reason: 'No clear trade idea.', idea, side: null }
  }
  const side = idea.side
  if (!input.position && input.momentumOn) {
    const momentum = await confirmationIdea(input, 'momentum')
    if (momentum.error) return { error: momentum.error }
    if (!confirms(momentum.idea, side)) {
      return { decision: 'nothing', reason: 'Momentum is on and does not confirm the open.', idea, side }
    }
  }
  let confirmingPattern = null
  if (!input.position && input.candlestickOn) {
    const candles = await confirmationIdea(input, 'candlestick_patterns')
    if (candles.error) return { error: candles.error }
    if (!confirms(candles.idea, side)) {
      return { decision: 'nothing', reason: 'Candlestick is on and does not confirm the open.', idea, side }
    }
    confirmingPattern = candles.idea && candles.idea.candlestickPattern
  }
  if (!input.position && input.macdOn) {
    const macd = await confirmationIdea(input, 'macd_crossover')
    if (macd.error) return { error: macd.error }
    if (!confirms(macd.idea, side)) {
      return { decision: 'nothing', reason: 'MACD is on and does not confirm the open.', idea, side }
    }
  }
  const candlestickPattern = confirmingPattern || idea.candlestickPattern || null
  if (!input.position) {
    return { decision: 'open', reason: 'No open perpetual and a clear idea.', idea, side, candlestickPattern }
  }
  if (input.position === side) {
    return { decision: 'nothing', reason: 'The open perpetual is already in this direction.', idea, side }
  }
  return { decision: 'close', reason: 'The open perpetual is in the opposite direction.', idea, side, candlestickPattern }
}

export async function backtest(input) {
  const initial = num(input.initialBalanceUsdc) || 1000
  const leverage = input.leverage >= 1 ? input.leverage : 1
  let usdc = initial
  let position = null
  let qty = 0
  let entry = 0
  let margin = 0
  let levels = null
  let openedAt = -1
  const balanceSeries = []
  const ledger = []
  let openFill = null
  let walked = 0
  let analysisErrors = 0
  let analysisError = ''
  const reasonCounts = new Map()
  const rows = candleRows(input.candles)
  const minBars = Math.min(40, Math.max(10, Math.floor(rows.length / 5)))
  const rules = input.management
  let managed = { stop: false, add: false, remove: false }
  function markedEquity(mark) {
    const openPnl = position && qty && mark
      ? (position === 'long' ? (mark - entry) * qty : (entry - mark) * qty)
      : 0
    return usdc + (position && qty ? margin + openPnl : 0)
  }
  function candleNumber(barIndex) {
    return barIndex + 1
  }
  function pushOpened(barIndex, pattern) {
    const at = rows[barIndex]
    ledger.push({
      status: 'opened',
      candle: candleNumber(barIndex),
      side: position,
      reason: 'open',
      entryPrice: Number(entry.toFixed(6)),
      exitPrice: null,
      entryTimeMs: at && at.timestampMs != null ? at.timestampMs : null,
      exitTimeMs: null,
      barsHeld: 0,
      qty: Number(qty.toFixed(8)),
      margin: Number(margin.toFixed(6)),
      pnl: 0,
      balanceUsdc: Number(markedEquity(entry).toFixed(6)),
      fillPrice: Number(entry.toFixed(6)),
      ...(pattern ? { candlestickPattern: pattern } : {}),
    })
  }
  function pushAdjusted(reason, barIndex, extra) {
    const at = rows[barIndex]
    ledger.push({
      status: 'adjusted',
      candle: candleNumber(barIndex),
      side: position,
      reason,
      entryPrice: Number(entry.toFixed(6)),
      exitPrice: null,
      entryTimeMs: openFill ? openFill.entryTimeMs : null,
      exitTimeMs: at && at.timestampMs != null ? at.timestampMs : null,
      barsHeld: barIndex - openedAt,
      qty: Number(qty.toFixed(8)),
      margin: Number(margin.toFixed(6)),
      pnl: Number((extra.pnl || 0).toFixed(6)),
      balanceUsdc: Number(markedEquity(extra.mark).toFixed(6)),
      ...(extra.stopPrice != null ? { stopPrice: Number(extra.stopPrice.toFixed(6)) } : {}),
      ...(extra.targetPrice != null ? { targetPrice: Number(extra.targetPrice.toFixed(6)) } : {}),
      ...(extra.fillPrice != null ? { fillPrice: Number(extra.fillPrice.toFixed(6)) } : {}),
    })
  }
  function noteAnalysisError(reason) {
    analysisErrors += 1
    if (!analysisError) analysisError = String(reason || 'Analysis failed.')
  }
  function noteSkip(reason) {
    const text = String(reason || 'No clear trade idea.')
    reasonCounts.set(text, (reasonCounts.get(text) || 0) + 1)
  }
  let bounceWatch = null
  let sweepHold = null
  let openedBars = 0
  let openedContext = null
  function closeBook(exitPrice, exitTimeMs, reason, exitPattern, exitIndex) {
    const cash = usdc
    const posted = margin
    const closed = closePaperPosition({ usdc, qty, entry, margin, position, levels, openedAt }, exitPrice)
    const entryPattern = openFill && openFill.candlestickPattern
    ledger.push({
      status: 'closed',
      candle: candleNumber(exitIndex),
      side: position,
      reason,
      entryPrice: Number(entry.toFixed(6)),
      exitPrice: Number(exitPrice.toFixed(6)),
      entryTimeMs: openFill ? openFill.entryTimeMs : null,
      exitTimeMs: exitTimeMs ?? null,
      barsHeld: exitIndex - openedAt,
      qty: Number(qty.toFixed(8)),
      margin: Number(posted.toFixed(6)),
      pnl: Number((closed.usdc - cash - posted).toFixed(6)),
      balanceUsdc: Number(closed.usdc.toFixed(6)),
      ...(entryPattern ? { candlestickPattern: entryPattern } : {}),
      ...(exitPattern ? { exitCandlestickPattern: exitPattern } : {}),
    })
    usdc = closed.usdc
    qty = closed.qty
    entry = closed.entry
    margin = closed.margin
    position = closed.position
    levels = closed.levels
    openedAt = closed.openedAt
    openFill = null
    bounceWatch = null
    sweepHold = null
    openedBars = 0
    openedContext = null
    managed = { stop: false, add: false, remove: false }
  }
  const configuredWindow = input.candleCount > 1 ? Math.floor(input.candleCount) : input.candles.length
  const earlierCandles = Array.isArray(input.earlierCandles) ? input.earlierCandles : []
  for (let i = minBars; i < input.candles.length; i += 1) {
    let slice = analysisCandleSlice(input.candles, earlierCandles, i, configuredWindow, 0)
    let primary = typeof input.ideaAt === 'function'
      ? await input.ideaAt(i, slice)
      : await runAnalysis(
        input.pi,
        input.ideas,
        input.analysisType,
        slice,
        input.settings,
        input.minConfidenceCandles,
      )
    if (
      typeof input.ideaAt !== 'function'
      && input.analysisType === 'chart_patterns'
      && primary
      && !primary.error
    ) {
      while (largePatternTouchesWindowEdge(primary.analysis, slice.length)) {
        const next = nextPatternWindowCount(configuredWindow, slice.length)
        if (next <= slice.length) break
        const widened = analysisCandleSlice(input.candles, earlierCandles, i, configuredWindow, next)
        if (widened.length <= slice.length) break
        slice = widened
        primary = await runAnalysis(
          input.pi,
          input.ideas,
          input.analysisType,
          slice,
          input.settings,
          input.minConfidenceCandles,
        )
        if (!primary || primary.error) break
      }
    }
    const bar = rows[i]
    const price = bar && bar.close
    const flatAtStart = !position
    if (input.analysisType === 'chart_patterns' && primary && primary.idea && !primary.error) {
      if (ideaIsBounce(primary.idea)) {
        const atr = averageTrueRange(slice, atrPeriodFromSettings(input.settings))
        const lineStop = bounceOffsetStop(primary.analysis, primary.idea, slice, atr, input.settings)
        if (lineStop && !position) applyBounceStop(primary.idea, lineStop, price, 'ATR offset')
        if (lineStop && position && qty > 0 && primary.idea.side === position && levels) {
          const beyondPrice = position === 'long' ? lineStop < price : lineStop > price
          if (beyondPrice && stopTightens(position, lineStop, levels.invalidation)) {
            levels.invalidation = lineStop
          }
        }
      }
    }
    walked += 1
    let adoptedLevels = false
    if (position && qty > 0 && i > openedAt && primary && isClearSide(primary.idea) && primary.idea.side === position) {
      const levelIdea = primary.idea
      const change = ideaLevelChange(position, entry, levelIdea, {
        stop: levels && levels.invalidation,
        target: levels && levels.target,
      }, openedBars)
      if (change && levels) {
        if (change.stop != null) levels.invalidation = change.stop
        const targetChange = change.target != null && !openedContext
        if (targetChange) {
          levels.target = change.target
          const nextBars = ideaBarCount(levelIdea)
          if (nextBars) openedBars = nextBars
        }
        if (change.stop != null || targetChange) {
          adoptedLevels = true
          pushAdjusted('idea-levels', i, {
            mark: price,
            ...(change.stop != null ? { stopPrice: change.stop } : {}),
            ...(targetChange ? { targetPrice: change.target } : {}),
          })
        }
      }
    }
    if (position && qty > 0 && i > openedAt && managementActive(rules) && !adoptedLevels) {
      const prevClose = rows[i - 1] && rows[i - 1].close
      const fillPrice = bar && (bar.open != null ? bar.open : bar.close)
      const planned = planManagement({
        side: position,
        entry,
        qty,
        margin,
        freeUsdc: usdc,
        leverage,
        stop: levels && levels.invalidation,
        target: levels && levels.target,
        prevClose,
        fillPrice,
        rules,
        done: managed,
      })
      managed = planned.done
      if (planned.stopChange != null && levels) {
        levels.invalidation = planned.stopChange
        pushAdjusted('stop-to-entry', i, { mark: prevClose, stopPrice: planned.stopChange })
      }
      if (planned.trailChange != null && levels) {
        levels.invalidation = planned.trailChange
        pushAdjusted('trailing-stop', i, { mark: prevClose, stopPrice: planned.trailChange })
      }
      const throughStop = levels && levels.invalidation != null && fillPrice > 0
        && (position === 'long' ? fillPrice <= levels.invalidation : fillPrice >= levels.invalidation)
      if (!throughStop && planned.remove) {
        if (planned.remove.full) {
          closeBook(planned.remove.price, bar && bar.timestampMs, 'remove', null, i)
        } else {
          usdc += planned.remove.margin + planned.remove.pnl
          qty -= planned.remove.qty
          margin -= planned.remove.margin
          if (levels) levels.liquidation = liquidationPrice(position, entry, leverage)
          pushAdjusted('remove', i, {
            mark: planned.remove.price,
            fillPrice: planned.remove.price,
            pnl: planned.remove.pnl,
          })
        }
      }
      if (position && qty > 0 && planned.add) {
        const addQty = planned.add.qty
        entry = (entry * qty + planned.add.price * addQty) / (qty + addQty)
        qty += addQty
        margin += planned.add.margin
        usdc -= planned.add.margin
        if (levels) levels.liquidation = liquidationPrice(position, entry, leverage)
        pushAdjusted('add', i, { mark: planned.add.price, fillPrice: planned.add.price, pnl: 0 })
      }
    }
    if (position && qty > 0 && i > openedAt) {
      const exitPrice = levelExitPrice(position, levels, bar)
      if (exitPrice != null) closeBook(exitPrice, bar && bar.timestampMs, exitReason(levels, exitPrice) || 'invalidation', null, i)
    }
    if (position && qty > 0 && bounceWatch && bounceWatch.side === position && i > openedAt) {
      const turn = bounceFarTurn(
        bounceWatch,
        rows.slice(0, i + 1),
        averageTrueRange(rows.slice(0, i + 1), atrPeriodFromSettings(input.settings)),
        barTimeSec(rows[openedAt]),
      )
      if (turn) closeBook(price, bar && bar.timestampMs, 'far-turn', null, i)
    }
    if (position && qty > 0 && bounceWatch && bounceWatch.early && bounceWatch.side === position) {
      const slice = rows.slice(0, i + 1)
      const projected = earlyBounceStop(
        bounceWatch,
        slice,
        bar,
        intervalSecFromRows(slice),
        averageTrueRange(slice, atrPeriodFromSettings(input.settings)),
      )
      const protective = projected && (position === 'long' ? projected.stop < entry : projected.stop > entry)
      if (protective && levels) {
        levels.invalidation = projected.stop
        bounceWatch = { ...bounceWatch, entryLine: projected.entryLine }
      } else if (!projected && earlyBounceStopHit(bounceWatch, slice)) {
        closeBook(bounceWatch.fixedStop, bar && bar.timestampMs, 'invalidation', null, i)
      }
    }
    if (primary.error) {
      if (flatAtStart) noteAnalysisError(primary.error)
    } else if (price) {
      let decision = await decide({
        ...input,
        primary: primary.idea,
        candles: slice,
        position,
      })
      const pictureExit = position && openedContext
        ? largePatternPositionExit(
          position,
          price,
          openedContext,
          primary.analysis && primary.analysis.largePatternPicture,
          entry,
        )
        : null
      if (pictureExit && pictureExit.action === 'update-target' && position && qty > 0) {
        const nextTarget = Number(pictureExit.context && pictureExit.context.target)
        if (levels && nextTarget > 0 && !pricesMatch(nextTarget, levels.target)) {
          levels.target = nextTarget
          pushAdjusted('idea-levels', i, { mark: price, targetPrice: nextTarget })
        }
        openedContext = pictureExit.context
        if (decision.decision === 'close') {
          decision = { decision: 'nothing', reason: pictureExit.reason, idea: decision.idea, side: position }
        }
      } else if (pictureExit && pictureExit.action === 'tighten-stop' && position && qty > 0) {
        const proposed = pictureStopBeyondPrice(
          position,
          price,
          averageTrueRange(rows.slice(0, i + 1), atrPeriodFromSettings(input.settings)),
        )
        if (proposed && levels && stopTightens(position, proposed, levels.invalidation)) {
          levels.invalidation = proposed
          pushAdjusted('idea-levels', i, { mark: price, stopPrice: proposed })
        }
        if (decision.decision === 'close') {
          decision = { decision: 'nothing', reason: pictureExit.reason, idea: decision.idea, side: position }
        }
      } else if (pictureExit && pictureExit.action === 'close') {
        decision = { decision: 'close', reason: pictureExit.reason, idea: decision.idea, side: position }
      }
      if (decision.error) {
        if (flatAtStart && !position) noteAnalysisError(decision.error)
      } else if (!position && input.reclaimBars > 0 && ideaIsBounce(decision.idea) && decision.decision === 'open' && !ideaIsFlagBounce(decision.idea)) {
        sweepHold = null
      } else if (!position && input.reclaimBars > 0 && (ideaIsFlagBounce(decision.idea) || (sweepHold && sweepHold.kind === 'flag-bounce'))) {
        const intervalMs = intervalMsFromHours(INTERVAL_HOURS[input.interval]) || ((intervalSecFromRows(rows.slice(0, i + 1)) || 0) * 1000) || null
        const barStart = bar && bar.timestampMs
        const nowMs = barStart > 0 && intervalMs > 0 ? barStart + intervalMs : null
        const sliceRows = rows.slice(0, i + 1)
        const closed = closedRows(sliceRows, nowMs, intervalMs)
        const sweep = resolveFlagBounceWait({
          state: sweepHold && sweepHold.kind === 'flag-bounce' ? sweepHold : null,
          idea: decision.idea,
          analysis: primary.analysis,
          canArm: decision.decision === 'open' && ideaIsFlagBounce(decision.idea),
          rows: sliceRows,
          nowMs,
          intervalMs,
          currentPrice: price,
          atr: averageTrueRange(closed, atrPeriodFromSettings(input.settings)),
          settings: input.settings,
          reclaimBars: input.reclaimBars,
        })
        sweepHold = sweep.state
        if (sweep.action === 'open') {
          decision = {
            decision: 'open',
            reason: sweep.reason,
            idea: sweep.idea || decision.idea,
            side: (sweep.idea && sweep.idea.side) || decision.side,
            candlestickPattern: decision.candlestickPattern,
          }
        } else if (sweep.action === 'wait' || sweep.action === 'drop') {
          decision = { decision: 'nothing', reason: sweep.reason || decision.reason, idea: decision.idea, side: null }
        } else if (decision.decision === 'open' && ideaIsFlagBounce(decision.idea)) {
          sweepHold = null
        }
      } else if (!position && input.reclaimBars > 0) {
        const intervalMs = intervalMsFromHours(INTERVAL_HOURS[input.interval]) || ((intervalSecFromRows(rows.slice(0, i + 1)) || 0) * 1000) || null
        const barStart = bar && bar.timestampMs
        const nowMs = barStart > 0 && intervalMs > 0 ? barStart + intervalMs : null
        const sliceRows = rows.slice(0, i + 1)
        const closed = closedRows(sliceRows, nowMs, intervalMs)
        const sweep = resolveSweepOpen({
          state: sweepHold,
          idea: decision.idea,
          canArm: decision.decision === 'open',
          rows: sliceRows,
          nowMs,
          intervalMs,
          currentPrice: price,
          atr: averageTrueRange(closed, atrPeriodFromSettings(input.settings)),
          settings: input.settings,
          reclaimBars: input.reclaimBars,
        })
        sweepHold = sweep.state
        if (sweep.action === 'open') {
          decision = {
            decision: 'open',
            reason: sweep.reason,
            idea: { ...decision.idea, ...sweep.idea },
            side: sweep.idea.side,
            candlestickPattern: decision.candlestickPattern,
          }
          if (!sweep.idea.target) delete decision.idea.target
        } else if (sweep.action === 'wait' || sweep.action === 'drop') {
          decision = { decision: 'nothing', reason: sweep.reason || decision.reason, idea: decision.idea, side: null }
        }
      }
      if (decision.decision === 'open' && !position) {
        const fill = ideaEntryPrice(decision.idea)
        if (barIncludesPrice(bar, fill)) {
          const notional = tradableNotional(usdc, input.percent, leverage)
          margin = leverage > 0 ? notional / leverage : 0
          qty = notional / fill
          usdc -= margin
          entry = fill
          position = decision.side
          levels = protectiveLevels(decision.side, fill, decision.idea)
          levels.liquidation = liquidationPrice(decision.side, fill, leverage)
          bounceWatch = input.analysisType === 'chart_patterns'
            ? buildBounceWatch(primary.analysis, decision.idea, input.settings, bar)
            : null
          openedAt = i
          openedBars = ideaBarCount(decision.idea) || 0
          openedContext = governingContextFromIdea(
            decision.idea,
            primary.analysis && primary.analysis.largePatternPicture,
          )
          openFill = {
            entryTimeMs: bar.timestampMs ?? null,
            candlestickPattern: decision.candlestickPattern || null,
          }
          pushOpened(i, openFill.candlestickPattern)
          sweepHold = null
        } else if (flatAtStart) {
          noteSkip(CLEAR_ENTRY_MISSED)
        }
      } else if (decision.decision === 'close' && position && qty > 0) {
        const guard = Number.isInteger(input.noSaleCandles) && input.noSaleCandles >= 0
          ? input.noSaleCandles
          : DEFAULT_NO_SALE_CANDLES
        if (i - openedAt >= guard) {
          closeBook(price, bar && bar.timestampMs, 'signal', decision.candlestickPattern, i)
        }
      } else if (flatAtStart && !position) {
        noteSkip(
          input.reclaimBars > 0 && decision.decision === 'nothing' && decision.reason
            ? decision.reason
            : ((decision.idea && decision.idea.unclearReason) || decision.reason),
        )
      }
    }
    const mark = price || entry
    const pnl = position && qty && mark
      ? (position === 'long' ? (mark - entry) * qty : (entry - mark) * qty)
      : 0
    const equity = usdc + (position && qty ? margin + pnl : 0)
    balanceSeries.push(Number(equity.toFixed(6)))
  }
  if (position && qty > 0 && openFill) {
    const last = rows[rows.length - 1]
    const mark = last && last.close
    const openPnl = mark
      ? (position === 'long' ? (mark - entry) * qty : (entry - mark) * qty)
      : 0
    ledger.push({
      status: 'open',
      candle: rows.length,
      side: position,
      reason: null,
      entryPrice: Number(entry.toFixed(6)),
      exitPrice: null,
      entryTimeMs: openFill.entryTimeMs,
      exitTimeMs: null,
      barsHeld: rows.length - 1 - openedAt,
      qty: Number(qty.toFixed(8)),
      margin: Number(margin.toFixed(6)),
      pnl: Number(openPnl.toFixed(6)),
      balanceUsdc: Number(usdc.toFixed(6)),
      ...(openFill.candlestickPattern ? { candlestickPattern: openFill.candlestickPattern } : {}),
    })
  }
  const capped = downsample(balanceSeries, input.maxSeriesPoints)
  const finalBalance = capped.length ? capped[capped.length - 1] : initial
  return {
    mode: 'backtest',
    market: input.market,
    candleCount: input.candleCount,
    analysisType: input.analysisType,
    analysisSettings: input.settings,
    leverage,
    balanceRead: false,
    initialBalanceUsdc: String(input.initialBalanceUsdc || initial),
    ...(managementActive(rules) ? { management: rules } : {}),
    ledger,
    skipped: skippedSummary(walked, analysisErrors, analysisError, reasonCounts),
    balanceSeries: capped,
    finalBalanceUsdc: String(finalBalance),
    finalBalanceRatioPct: initial > 0 ? Number(((finalBalance / initial) * 100).toFixed(4)) : null,
    pctProfit: initial > 0 ? Number((((finalBalance - initial) / initial) * 100).toFixed(4)) : null,
  }
}

function downsample(series, maxPoints) {
  if (series.length <= maxPoints) return series
  const step = Math.ceil(series.length / maxPoints)
  const out = []
  for (let i = 0; i < series.length; i += step) out.push(series[i])
  if (out[out.length - 1] !== series[series.length - 1]) out.push(series[series.length - 1])
  return out
}
