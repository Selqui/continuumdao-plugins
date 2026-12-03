import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { planOhlcvSources } from './sources.js'

export function sourcesYamlPath(entrypointUrl) {
  return join(dirname(fileURLToPath(entrypointUrl)), '..', 'skills', 'fetch-ohlcv-candles', 'ohlcv-sources.yaml')
}

async function fetchVenue(series, window, libs) {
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

export async function runOhlcvSync({ hl, derive, arcus, gmx, uniswap, yamlText }) {
  const plan = planOhlcvSources(yamlText)
  const seriesList = plan.series
  await hl.ensureOhlcvCandleDatabase()
  const results = []
  const failures = []
  const sourceFailure = new Map()
  const noteFailure = (series, reason) => {
    const name = label(series)
    const existing = failures.find((row) => row.source === series.source && row.reason === reason)
    if (existing) existing.series.push(name)
    else failures.push({ source: series.source, reason, series: [name] })
    results.push({ series: name, ok: false, reason, gaps: [] })
  }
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
        liveFetch: (window) => fetchVenue(series, window, { hl, derive, arcus, gmx, uniswap }),
      })
      results.push({
        series: label(series),
        ok: true,
        pages: report.pages,
        gaps: report.gaps,
      })
    } catch (err) {
      const reason = errorMessage(err)
      noteFailure(series, reason)
      if (isSourceWideFailure(reason)) sourceFailure.set(series.source, reason)
    }
  }
  const gaps = results.flatMap((row) =>
    (row.gaps ?? []).map((gap) => ({ series: row.series, ...gap })),
  )
  return {
    file: 'data/databases/ohlcv.sqlite',
    series: results.length,
    disabled: plan.disabled,
    failures,
    results,
    gaps,
  }
}

export function readSourcesYaml(entrypointUrl) {
  return readFileSync(sourcesYamlPath(entrypointUrl), 'utf8')
}
