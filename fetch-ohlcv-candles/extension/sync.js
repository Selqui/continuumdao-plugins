import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { shareOhlcvDatabase } from './databaseMode.js'
import { planOhlcvSources } from './sources.js'

export function sourcesYamlPath(entrypointUrl) {
  return join(dirname(fileURLToPath(entrypointUrl)), '..', 'skills', 'fetch-ohlcv-candles', 'ohlcv-sources.yaml')
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function fetchVenue(series, window, libs, pace) {
  const seconds = Number(series.pauseSeconds) || 0
  if (seconds > 0) {
    const prior = pace.counts.get(series.source) ?? 0
    pace.counts.set(series.source, prior + 1)
    if (prior > 0) await pace.sleep(seconds * 1000)
  }
  if (series.source === 'hyperliquid') {
    return libs.hl.hyperliquidFetchOhlcvCandlesFromVenue({
      chainId: series.chainId,
      coin: series.coin,
      interval: series.interval,
      startTimeMs: window.startTimeMs,
      endTimeMs: window.endTimeMs,
    })
  }
  if (series.source === 'derive') {
    return libs.derive.deriveFetchOhlcvCandlesFromVenue({
      chainId: series.chainId,
      marketKind: series.marketKind,
      market: series.venueMarket,
      interval: series.interval,
      startTimeMs: window.startTimeMs,
      endTimeMs: window.endTimeMs,
    })
  }
  if (series.source === 'paradex') {
    return libs.paradex.paradexFetchOhlcvCandlesFromVenue({
      chainId: series.chainId,
      market: series.venueMarket,
      interval: series.interval,
      startTimeMs: window.startTimeMs,
      endTimeMs: window.endTimeMs,
    })
  }
  if (series.source === 'arcus') {
    return libs.arcus.arcusFetchOhlcvCandlesFromVenue({
      chainId: series.chainId,
      market: series.venueMarket,
      interval: series.interval,
      startTimeMs: window.startTimeMs,
      endTimeMs: window.endTimeMs,
    })
  }
  if (series.source === 'gmx') {
    return libs.gmx.gmxFetchOhlcvCandlesFromVenue({
      chainId: series.chainId,
      symbol: series.venueMarket,
      interval: series.interval,
      startTimeMs: window.startTimeMs,
      endTimeMs: window.endTimeMs,
    })
  }
  if (series.source === 'the-graph') {
    return libs.uniswap.uniswapV4FetchOhlcvCandlesFromVenue({
      chainId: series.chainId,
      poolPreset: series.venueMarket,
      interval: series.interval,
      startTimeMs: window.startTimeMs,
      endTimeMs: window.endTimeMs,
    })
  }
  throw new Error(`Unknown OHLCV source: ${series.source}`)
}

function label(series) {
  return `${series.source} ${series.market} ${series.interval}`
}

function errorMessage(err) {
  return err instanceof Error ? err.message : String(err)
}

/** A missing key or a down venue will fail every series on that source. */
function isSourceWideFailure(message) {
  return /api key|unauthorized|missing authorization|auth error|\b401\b|\b403\b|\b429\b|rate limit|econnrefused|enotfound|etimedout|econnreset|fetch failed|network|socket|\b502\b|\b503\b|\b504\b/i.test(
    message,
  )
}

export async function runOhlcvSync({
  hl,
  derive,
  paradex,
  arcus,
  gmx,
  uniswap,
  yamlText,
  sleep = defaultSleep,
  userFolder,
}) {
  const plan = planOhlcvSources(yamlText)
  const seriesList = plan.series
  const pace = { counts: new Map(), sleep }
  const share = () => shareDatabase(userFolder)
  // Set the directory group before SQLite creates the file, then again once the file exists.
  let database = share()
  await hl.ensureOhlcvCandleDatabase()
  database = share() ?? database
  const results = []
  const failures = []
  const sourceFailure = new Map()
  const noteFailure = (series, reason) => {
    const name = label(series)
    const existing = failures.find((row) => row.source === series.source && row.reason === reason)
    if (existing) existing.series.push(name)
    else failures.push({ source: series.source, reason, series: [name] })
    results.push({ series: name, ok: false, reason, gaps: summarizeGaps([]) })
  }
  try {
    for (const series of seriesList) {
      const prior = sourceFailure.get(series.source)
      if (prior) {
        noteFailure(series, prior)
        continue
      }
      try {
        // syncOhlcvSeries clamps these. Do not call clampOhlcvSourceLimits here:
        // the plugin host forwards one argument and wraps the export in a promise,
        // so the two-argument call rejects with nothing awaiting it and Node exits.
        const report = await hl.syncOhlcvSeries({
          series: {
            source: series.source,
            chainId: series.chainId,
            market: series.market,
            interval: series.interval,
            intervalMs: series.intervalMs,
          },
          maxCandles: series.maxCandles,
          maxLookbackDays: series.maxLookbackDays,
          liveFetch: (window) => fetchVenue(series, window, { hl, derive, paradex, arcus, gmx, uniswap }, pace),
        })
        results.push({
          series: label(series),
          ok: true,
          pages: report.pages,
          gaps: summarizeGaps(report.gaps),
        })
      } catch (err) {
        const reason = errorMessage(err)
        noteFailure(series, reason)
        if (isSourceWideFailure(reason)) sourceFailure.set(series.source, reason)
      }
    }
  } finally {
    const again = share()
    if (again) database = again
  }
  const ranked = []
  for (const row of results) {
    const largest = row.gaps && row.gaps.largest
    if (largest && largest.fillable) {
      ranked.push({ series: row.series, ...largest })
    }
  }
  ranked.sort((a, b) => b.missingBars - a.missingBars)
  const gapLimit = 40
  return {
    file: 'data/databases/ohlcv.sqlite',
    series: results.length,
    disabled: plan.disabled,
    failures,
    results,
    gaps: ranked.slice(0, gapLimit),
    gapsOmitted: Math.max(0, ranked.length - gapLimit),
    ...(database ? { database } : {}),
  }
}

function shareDatabase(userFolder) {
  const root = String(userFolder ?? '').trim()
  if (!root) return null
  try {
    return shareOhlcvDatabase(root)
  } catch (err) {
    return { error: errorMessage(err) }
  }
}

function summarizeGaps(gaps) {
  const list = Array.isArray(gaps) ? gaps : []
  let missingBars = 0
  let fillable = 0
  let largest = null
  for (const gap of list) {
    const bars = Number(gap.missingBars) || 0
    missingBars += bars
    if (!gap.fillable) continue
    fillable += 1
    if (!largest || bars > largest.missingBars) {
      largest = {
        startTimeMs: gap.startTimeMs,
        endTimeMs: gap.endTimeMs,
        missingBars: bars,
        fillable: true,
      }
    }
  }
  return { count: list.length, fillable, missingBars, largest }
}

export function readSourcesYaml(entrypointUrl) {
  return readFileSync(sourcesYamlPath(entrypointUrl), 'utf8')
}
