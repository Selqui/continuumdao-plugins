/*
 * trade-bot-derive-analysis-options
 *
 * One tool, derive_options_decision. A clear idea opens at its entry.
 * A target becomes a bull call or a bear put. Without a target the open is
 * a long call or a long put. A stop or a target is kept when the idea has it.
 * Only chart_patterns may open an iron condor, a long straddle, or a long strangle.
 * The plugin never signs and does not check instant auto-broadcast.
 * Dry-run and live check Derive registration. Backtest does not. Login is one signature.
 * Register is the next signature, after that login has been saved.
 */

import { tradingSubaccount } from './account.js'
import { fetchDeriveOptionBook, fetchDerivePerp, fetchDeriveSettlementPrice } from './deriveBook.js'
import { perpInitialMargin } from './margin.js'
import { fallbackChain, packageCoverageFees, packageMove, priceSnapshotChain, priceSurfaceChain, realizedVol, surfaceRequested, venueRows } from './price.js'
import { tryOpen, walkBacktest } from './backtest.js'
import {
  positionStateFile,
  readPositionState,
  readSnapshots,
  userFolderFromEntrypoint,
  writePositionState,
} from './store.js'
import { attachDryRunFigure, dryRunFigure } from './dryRunFigure.js'
import { messageRequested, publishTradeNotes, tradeNotices } from './notify.js'
import {
  ANALYSIS_PERIODS,
  ANALYSIS_TYPES,
  DAY_SECONDS,
  PAPER_COLLATERAL,
  bookEntries,
  snapshotAt,
  analysisDue,
  managementBars,
  calendarExit,
  exitPrice,
  hedgeBar,
  hedgeCoinSize,
  intrinsicValue,
  closeIsFavourable,
  competitionAllows,
  accountBook,
  entrySlot,
  episodeKey,
  legsOnTheBook,
  accountExposureBlock,
  legsToClose,
  legsToOpen,
  unexplainedOptions,
  num,
  applySameDirection,
  positionConflict,
  positionIsInside,
  parseModel,
  parseTargetRangePercent,
  parseUnderlyings,
  directionalLongStrike,
  perpStop,
  stoppedHedge,
  registrationStep,
  routeStructure,
  underlyingExit,
  utcDayStart,
} from './select.js'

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
}

const INTERVALS = ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w']

const INTERVAL_HOURS = {
  '1m': 1 / 60,
  '5m': 5 / 60,
  '15m': 15 / 60,
  '30m': 0.5,
  '1h': 1,
  '4h': 4,
  '1d': 24,
  '1w': 168,
}

const loaders = new Map()

function isAddress(value) {
  return typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value.trim())
}

function asBool(value) {
  return value === true || value === 'true' || value === 1 || value === '1'
}

function candleRows(candles) {
  return (candles || []).map((bar) => ({
    timestampMs: num(bar.timestampMs ?? bar.t ?? bar.time),
    open: num(bar.open ?? bar.o),
    high: num(bar.high ?? bar.h),
    low: num(bar.low ?? bar.l),
    close: num(bar.close ?? bar.c),
  })).filter((bar) => bar.close != null && bar.high != null && bar.low != null)
}

function lookbackDays(interval, candleCount) {
  const hours = INTERVAL_HOURS[interval] || 4
  return Math.max(1, Math.ceil((candleCount * hours) / 24) + 1)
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
  if (typeof fn !== 'function') throw new Error(`Market module ${specifier} has no ${exportName}.`)
  const loaded = { fn, toolName }
  loaders.set(analysisType, loaded)
  return loaded
}

async function runAnalysis(pi, ideas, analysisType, candles, settings) {
  const loaded = await loadAnalysis(pi, analysisType)
  const rows = candleRows(candles)
  const input = {
    toolResult: { ohlcv: { candles } },
    rows,
    allowRowsOnly: true,
    mergeLive: false,
    ...(settings && typeof settings === 'object' ? settings : {}),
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
    protocolId: 'derive',
  })
  return { idea, analysis }
}

function periodsPerYear(interval) {
  const hours = INTERVAL_HOURS[interval] || 4
  return (365.25 * 24) / hours
}

function decisionChain(snapshots, model, underlying, spot, nowSec, buyDeltaDays, closes, interval, surface) {
  const latest = snapshotAt(snapshots, Number.POSITIVE_INFINITY)
  const fromLive = latest && latest.source === 'live'
  if (surface) {
    if (!latest || !(latest.tickers || []).length) return { error: 'The surface needs a Derive option book.' }
    return { snapshot: latest, priceSource: 'surface', sourceNote: fromLive ? 'live Derive book' : 'volatility surface' }
  }
  if (latest) {
    const pick = latest.tickers || []
    const expiries = [...new Set(pick.map((row) => num(row.expiry)).filter((expiry) => expiry != null))]
    if (expiries.length) {
      return {
        snapshot: latest,
        priceSource: fromLive ? 'live' : 'snapshot',
        sourceNote: fromLive ? 'live Derive book' : 'stored snapshot',
      }
    }
  }
  const vol = realizedVol(closes, periodsPerYear(interval))
  if (!(vol > 0) || !(spot > 0)) return { error: 'No stored snapshot and no realized vol for a Black-Scholes fallback.' }
  const expiry = utcDayStart(nowSec) + buyDeltaDays * DAY_SECONDS + 8 * 3600
  const fallback = fallbackChain({ underlying, spot, nowSec, expiry, vol })
  return {
    snapshot: { ts: nowSec, venue: 'derive', underlying, tickers: fallback.rows, spot },
    pricedRows: fallback.rows,
    priceSource: 'black-scholes-fallback',
    sourceNote: 'Black-Scholes fallback',
  }
}

function optionList(legs, quantity, priceOf) {
  return legs.filter((leg) => priceOf(leg) != null).map((leg) => ({
    instrumentName: leg.instrumentName,
    type: leg.type,
    strike: leg.strike,
    expiry: leg.expiry,
    quantity,
    price: Number(priceOf(leg).toFixed(6)),
  }))
}

function finiteAccount(value) {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : value
}

function payloadFor(action, built, quantity, subaccountId) {
  const legs = built.legs.map((leg) => ({
    instrumentName: leg.instrumentName,
    direction: action === 'close' ? (leg.action === 'buy' ? 'sell' : 'buy') : leg.action,
    amount: String(quantity),
    limitPrice: String(action === 'close'
      ? (leg.action === 'buy' ? leg.bid : leg.ask)
      : (leg.action === 'buy' ? leg.ask : leg.bid)),
    ...(subaccountId != null ? { subaccountId } : {}),
  }))
  return {
    kind: 'derive-spread',
    action,
    structure: built.structure,
    ...(subaccountId != null ? { subaccountId } : {}),
    legs,
  }
}

function reservedOf(open) {
  const stored = num(open && open.reserved)
  return stored != null && stored > 0 ? stored : 0
}

function reservedTotal(state) {
  let total = 0
  for (const book of Object.values(state || {})) {
    for (const entry of Object.values(bookEntries(book))) {
      if (entry && entry.open) total += reservedOf(entry.open)
    }
  }
  return total
}

async function resolveKeyGen(pi, keygen, mode) {
  try {
    if (keygen) {
      const resolved = await pi.keyGenEthereumAddress(String(keygen))
      return {
        wallet: String((resolved && resolved.address) || ''),
        keyGenId: String((resolved && resolved.keyGenId) || keygen),
      }
    }
    if (typeof pi.preferredKeyGenAddress === 'function') {
      return { wallet: String(pi.preferredKeyGenAddress() || ''), keyGenId: '' }
    }
    return { wallet: '', keyGenId: '' }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (!keygen && mode !== 'live' && /no preferred KeyGen/i.test(message)) return { wallet: '', keyGenId: '' }
    return { error: message }
  }
}

async function registrationFor(derive, keyGen) {
  if (typeof derive.deriveLoginRegistrationStatus !== 'function') {
    return { error: 'This node cannot check Derive registration. Update the DeFi library.' }
  }
  let status
  try {
    // The plugin host wraps every library export, including this synchronous one, as an async function.
    status = await derive.deriveLoginRegistrationStatus(keyGen.wallet)
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
  const step = registrationStep(status)
  if (!step) return { pending: null }
  return {
    pending: {
      decision: step.decision,
      reason: step.reason,
      wallet: keyGen.wallet,
      ...(keyGen.keyGenId ? { keyGenId: keyGen.keyGenId } : {}),
      tool: step.tool,
      waitSeconds: step.waitSeconds,
      toolArguments: {
        executorAddress: keyGen.wallet,
        purposeText: step.purposeText,
        chainId: 1,
      },
      ...(status && status.ownerLoginExpiresAtMs != null ? { ownerLoginExpiresAtMs: status.ownerLoginExpiresAtMs } : {}),
    },
  }
}

async function readLiveCollateral(derive, wallet, tradingAccount) {
  let subs
  try {
    subs = await derive.deriveFetchSubaccountsSummary({ wallet })
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
  const chosen = tradingSubaccount(subs && subs.subaccounts, tradingAccount)
  if (chosen.error) return chosen
  const subaccountId = chosen.subaccountId
  try {
    const desk = await derive.deriveFetchAccountDeskSummary({ wallet, subaccountId })
    const margin = desk && desk.margin
    const deposit = num(margin && margin.collateralsValue) ?? num(desk && desk.collateralsValue)
    const book = accountBook(margin && margin.positions, desk && desk.orders)
    return { collateral: deposit != null ? deposit : 0, subaccountId, book }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
}

export default async function plugin(pi) {
  const userFolder = userFolderFromEntrypoint(import.meta.url)
  // Same as fetch-ohlcv-candles: the candle loader then checks data/databases/ohlcv.sqlite.
  // A missing file fetches the venue and does not create the database.
  if (userFolder && !(process.env.MPC_AUTH_USER_FOLDER || '').trim()) {
    process.env.MPC_AUTH_USER_FOLDER = userFolder
  }
  const derive = await pi.importDefi('protocols/evm/derive')
  const ideas = await pi.importMarket('trade-ideas')
  const ohlcv = await pi.importMarket('ohlcv')
  const stateFile = positionStateFile(import.meta.url)

  pi.registerTool({
    name: 'derive_options_decision',
    description: 'Decide Derive option spreads for one or more underlyings, in the order supplied. Dry-run and live check that the KeyGen address is registered with Derive. Backtest does not. An unregistered address returns a login signature. Wait 1 minute and call again. A saved login returns the registration signature. Wait 1 minute and call again. That call continues the analysis. An opposite direction closes the open options. A new pattern in the same direction keeps them and can move the stop and target. A breakout closes the inside spread and opens the new one. A clear idea opens at its entry. A target becomes a bull call or a bear put. Without a target the open is a long call or a long put. A stop or a target is included when the idea has it. chart_patterns may also open an iron condor, a long straddle, or a long strangle. Dry-run and backtest are paper. Live buys the longs before it sells, and a short waits until those longs are positions. A close buys the shorts back first. After that decision, a held option it does not use is closed. A planned long stays. A short stays when its long is on the account or this run is buying that long. surface prices the spread from the tested volatility surface and chooses the long strike inside the delta band. Omit surface and the nearest listed strikes are used. When message is on, and mode is not backtest, posts the subaccount balance, the open options value and unrealised PnL, and each open, close, or no-trade note to Telegram and to one KeyGen thread named trade-bot-derive-analysis-options. Omit message and nothing is posted. Does not sign and does not draw a chart.',
    parameters: {
      underlyings: { type: 'string', description: 'Derive underlyings in order, such as ETH, BTC or ["ETH", "BTC"]. A contract address is rejected.' },
      asset: { type: 'string', description: 'One Derive underlying, or several separated by commas. A contract address is rejected.' },
      analysisPeriod: { type: 'string', description: 'Analysis candle. 1h, 4h, 1d, or 1w. Management stays on the 30-minute index.' },
      interval: { type: 'string', description: 'Alias of analysisPeriod when it is 1h, 4h, 1d, or 1w.' },
      candleCount: { type: 'number', description: 'Number of candles to keep. At least 2. A shorter Derive history is used and reported.' },
      analysisType: { type: 'string', description: 'Library analysis id, underscores.' },
      mode: { type: 'string', description: 'dry-run, backtest, or live. Default dry-run.' },
      competition: { type: 'boolean', description: 'When true, only RWA underlyings and absolute delta 0.10 to 0.60.' },
      buyDeltaDays: { type: 'number', description: 'Expiry is the listed date this many UTC days from today. Both legs share it.' },
      sellDeltaDays: { type: 'number', description: 'On this UTC day after entry, close only when the quote is favourable. A long with no bid is held when the last bid is below intrinsic. Must be below buyDeltaDays.' },
      model: { type: 'string', description: 'Black-Scholes, Binomial, or Heston. Default Black-Scholes. Ignored for pricing when surface is on.' },
      surface: { type: 'boolean', description: 'When true, price from the tested volatility surface. The short strike stays on the target or the channel. The long strike is the best one inside the delta band. A failed surface refuses the trade. On the sell day the close uses that same fair price. Omit it for the nearest listed strikes.' },
      percent: { type: 'number', description: 'Percent of Derive collateral the structure may use. Default 5.' },
      targetRangePercent: { type: 'string', description: 'Percentage of the distance from the entry to the analysis target. The short strike uses that price, and the spread closes when spot trades through it. 80 is eighty percent of the way. Default 100.' },
      analysisSettings: { type: 'object', description: 'Desk settings passed in by the caller. This plugin does not read trade-desk.yaml.' },
      message: { type: 'boolean', description: 'When true, and mode is not backtest, post the subaccount balance and each open, close, or no-trade note to Telegram and to one KeyGen thread. Omit it and nothing is posted.' },
      keygen: { type: 'string', description: 'KeyGen id whose Ethereum address is checked for Derive registration. Omit it for the preferred KeyGen. Live also reads that address for collateral.' },
      tradingAccount: { type: 'number', description: 'Derive subaccount id the live pass reads and trades. Omit it and the pass uses the first subaccount, which is the empty fallback when a trading account also exists.' },
      initialBalanceUsdc: { type: 'string', description: 'Paper collateral for dry-run and backtest. Default 1000.' },
    },
    async execute(args) {
      const markets = parseUnderlyings(args.underlyings ?? args.assets ?? args.asset ?? args.market)
      if (!markets.length) return { error: 'Pass a market name, such as ETH or NVDA. Several names keep their order, such as ETH, BTC.' }
      if (markets.some((market) => isAddress(market))) {
        return { error: 'A contract address is rejected. Pass the market name, such as ETH or NVDA.' }
      }
      const analysisPeriod = String(args.analysisPeriod || args['analysis-period'] || args.interval || '4h')
      if (!ANALYSIS_PERIODS.includes(analysisPeriod)) {
        return { error: 'analysisPeriod must be 1h, 4h, 1d, or 1w.' }
      }
      const candleCount = Math.floor(Number(args.candleCount))
      if (!Number.isFinite(candleCount) || candleCount < 2) return { error: 'candleCount must be a number of candles.' }
      const analysisType = String(args.analysisType || '')
      if (!ANALYSIS_TYPES.includes(analysisType)) {
        return { error: `analysisType must be one of: ${ANALYSIS_TYPES.join(', ')}.` }
      }
      const mode = String(args.mode || 'dry-run')
      if (mode !== 'dry-run' && mode !== 'backtest' && mode !== 'live') {
        return { error: 'mode must be dry-run, backtest, or live.' }
      }
      const buyDeltaDays = Math.floor(Number(args.buyDeltaDays))
      const sellDeltaDays = Math.floor(Number(args.sellDeltaDays))
      if (!Number.isInteger(buyDeltaDays) || buyDeltaDays < 1) return { error: 'buyDeltaDays must be a whole number of at least 1.' }
      if (!Number.isInteger(sellDeltaDays) || sellDeltaDays < 0) return { error: 'sellDeltaDays must be a whole number of at least 0.' }
      if (!(sellDeltaDays < buyDeltaDays)) return { error: 'sellDeltaDays must be below buyDeltaDays.' }
      const parsedModel = parseModel(args.model)
      if (parsedModel.error) return { error: parsedModel.error }
      const competition = asBool(args.competition)
      const surfaceOn = surfaceRequested(args.surface)
      const messageOn = messageRequested(args.message) && mode !== 'backtest'
      const parsedRange = parseTargetRangePercent(args.targetRangePercent)
      if (parsedRange.error) return { error: parsedRange.error }
      const percent = Number(args.percent) > 0 ? Number(args.percent) : 5
      const tradingAccount = finiteAccount(args.tradingAccount ?? args['trading-account'] ?? args.subaccount)
      const settings = args.analysisSettings && typeof args.analysisSettings === 'object' ? { ...args.analysisSettings } : {}
      const state = mode === 'backtest' ? {} : await readPositionState(stateFile)
      let collateral = Number(args.initialBalanceUsdc) > 0 ? Number(args.initialBalanceUsdc) : PAPER_COLLATERAL
      let subaccountId = null
      let keyGen = { wallet: '', keyGenId: '' }
      if (mode !== 'backtest') {
        keyGen = await resolveKeyGen(pi, args.keygen, mode)
        if (keyGen.error) return { error: keyGen.error }
        if (keyGen.wallet) {
          const registration = await registrationFor(derive, keyGen)
          if (registration.error) return { error: registration.error }
          if (registration.pending) return registration.pending
        } else if (mode === 'live') {
          return { decision: 'nothing', reason: 'Collateral cannot be read without a KeyGen address.' }
        }
      }
      let desk = { subaccountId: null, balance: null }
      if (mode === 'live') {
        const account = await readLiveCollateral(derive, keyGen.wallet, tradingAccount)
        if (account.error) return tradingAccount != null ? { error: account.error } : { decision: 'nothing', reason: account.error }
        collateral = account.collateral
        subaccountId = account.subaccountId
        desk = { subaccountId: account.subaccountId, balance: account.collateral, book: account.book }
      } else if (mode === 'dry-run') {
        collateral = Math.max(0, collateral - reservedTotal(state))
        if (messageOn && keyGen.wallet) {
          const account = await readLiveCollateral(derive, keyGen.wallet, tradingAccount)
          if (account.error && tradingAccount != null) return { error: account.error }
          if (!account.error) {
            subaccountId = account.subaccountId
            desk = { subaccountId: account.subaccountId, balance: account.collateral }
          }
        }
      }

      const budget = { collateral }
      const results = []
      for (const market of markets) {
        results.push(await decideMarket({
          market,
          interval: analysisPeriod,
          candleCount,
          analysisType,
          mode,
          buyDeltaDays,
          sellDeltaDays,
          model: parsedModel.model,
          competition,
          surface: surfaceOn,
          targetRangePercent: parsedRange.percent,
          percent,
          settings,
          state,
          stateFile,
          userFolder,
          budget,
          subaccountId,
          accountBook: mode === 'live' ? desk.book : null,
          pi,
          ideas,
          ohlcv,
          derive,
          initialBalanceUsdc: args.initialBalanceUsdc || String(PAPER_COLLATERAL),
        }))
      }
      if (!messageOn) return attachDryRunFigure(mode, { mode, analysisType, competition, markets, results })
      let balanceAfter = desk.balance
      const closed = results.some((row) => row && Array.isArray(row.actions) && row.actions.some((action) => action && action.decision === 'close'))
      if (closed && keyGen.wallet) {
        const again = await readLiveCollateral(derive, keyGen.wallet, tradingAccount)
        if (!again.error) {
          balanceAfter = again.collateral
          if (again.subaccountId != null) desk.subaccountId = again.subaccountId
        }
      }
      const notes = await publishTradeNotes(
        pi,
        stateFile,
        keyGen.wallet,
        keyGen.keyGenId,
        tradeNotices(results, { subaccountId: desk.subaccountId, balance: desk.balance, balanceAfter }),
      )
      return attachDryRunFigure(mode, {
        mode,
        analysisType,
        competition,
        markets,
        results,
        messages: notes.messages,
        telegramSent: notes.telegramSent,
        ...(notes.threadId ? { keyGenThreadId: notes.threadId } : {}),
        ...(notes.telegramError ? { telegramError: notes.telegramError } : {}),
        ...(notes.keyGenError ? { keyGenError: notes.keyGenError } : {}),
        ...(notes.threadError ? { threadError: notes.threadError } : {}),
      })
    },
  })
}

function perpPayload(order, limitPrice, subaccountId) {
  return {
    kind: 'derive-perp',
    ...(subaccountId != null ? { subaccountId } : {}),
    legs: [{
      instrumentName: order.instrumentName,
      direction: order.direction,
      amount: String(order.amount),
      limitPrice: String(limitPrice),
      ...(order.stopLoss != null ? { stopLoss: String(order.stopLoss) } : {}),
      ...(order.reduceOnly ? { reduceOnly: true } : {}),
      ...(subaccountId != null ? { subaccountId } : {}),
    }],
  }
}

async function loadCandles(derive, ohlcv, market, interval, count) {
  const fetched = await derive.deriveFetchOhlcvSummary({
    currency: market,
    marketKind: 'index',
    interval,
    lookbackDays: lookbackDays(interval, count),
  })
  const extracted = typeof ohlcv.extractOhlcvBarsFromUnknown === 'function'
    ? ohlcv.extractOhlcvBarsFromUnknown(fetched)
    : null
  const raw = Array.isArray(extracted) && extracted.length
    ? extracted
    : (fetched && fetched.ohlcv && fetched.ohlcv.candles)
  return candleRows(raw).slice(-count)
}

async function decideMarket(input) {
  const {
    market, interval, candleCount, analysisType, mode, buyDeltaDays, sellDeltaDays, model,
    competition, surface: surfaceOn, targetRangePercent, percent, settings, state, stateFile, userFolder, budget, subaccountId, accountBook: account, pi, ideas, ohlcv, derive,
  } = input
  if (competition && !competitionAllows(market)) {
    return { market, error: `competition only trades ${['NVDA', 'US100', 'US500', 'WTI', 'ANT', 'GOLD', 'XAU'].join(', ')}.` }
  }
  let candles
  try {
    candles = await loadCandles(derive, ohlcv, market, interval, candleCount)
  } catch (err) {
    return { market, error: err instanceof Error ? err.message : String(err) }
  }
  if (candles.length < 2) {
    return { market, error: `Derive returned ${candles.length} candles. At least 2 are required.` }
  }
  const candleNote = candles.length < candleCount
    ? `Requested ${candleCount} ${interval} candles. Derive has ${candles.length}. The decision uses ${candles.length}.`
    : ''
  let spot = 0
  let nowSec = 0
  let bookNote = ''
  function withLevels(result, route) {
    const levels = { ...result }
    if (spot > 0) levels.spot = spot
    let held = null
    for (const entry of Object.values(entries)) {
      const open = entry && entry.open
      if (!open) continue
      const target = open.optionTarget != null ? open.optionTarget : open.target
      if (target == null && open.invalidation == null) continue
      held = { target: target ?? null, invalidation: open.invalidation ?? null }
      break
    }
    if (held) {
      levels.target = held.target
      levels.invalidation = held.invalidation
    } else if (route) {
      const statedTarget = route.statedTarget !== undefined ? route.statedTarget : route.target
      const statedInvalidation = route.statedInvalidation !== undefined ? route.statedInvalidation : route.invalidation
      levels.target = statedTarget ?? null
      levels.invalidation = statedInvalidation ?? null
    }
    return levels
  }
  const finish = (result) => {
    const noted = candleNote
      ? { ...result, candlesRequested: candleCount, candlesUsed: candles.length, candleNote }
      : result
    const withBook = bookNote ? { ...noted, bookNote } : noted
    const clocked = mode === 'backtest' || !state[market]
      ? withBook
      : {
        ...withBook,
        analysisRan: Boolean(state[market].analysisRan),
        analysisCandleOpen: state[market].lastAnalysisOpen,
      }
    if (mode !== 'dry-run' || !(spot > 0) || !Array.isArray(clocked.actions)) return clocked
    const figure = dryRunFigure(market, spot, clocked.actions, nowSec)
    return figure ? { ...clocked, figure } : clocked
  }
  const stored = readSnapshots(userFolder, market)
  if (mode === 'backtest') {
    if (!stored) return { market, error: 'Backtest needs stored Derive snapshots, and the options database is missing.' }
    const result = await walkBacktest({
      snapshots: stored,
      candles,
      buyDeltaDays,
      sellDeltaDays,
      percent,
      model,
      competition,
      analysisType,
      surface: surfaceOn,
      targetRangePercent,
      underlying: market,
      initialBalanceUsdc: input.initialBalanceUsdc,
      analysisAt: async (_index, slice) => runAnalysis(pi, ideas, analysisType, slice, settings),
    })
    if (result.error) return finish({ market, error: result.error, span: result.span, analysisType })
    return finish({ ...result, market, analysisType, competition })
  }

  let snapshots = stored
  try {
    snapshots = [await fetchDeriveOptionBook(market)]
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    bookNote = `The live Derive book was not read (${reason}). The stored snapshots were used.`
  }
  const priorBook = state[market] && typeof state[market] === 'object' ? state[market] : {}
  const entries = bookEntries(priorBook)
  state[market] = {
    entries,
    lastAnalysisOpen: priorBook.lastAnalysisOpen ?? null,
    lastManagedAt: priorBook.lastManagedAt ?? null,
    analysisRan: false,
  }
  let manageBars = []
  try {
    manageBars = await loadCandles(derive, ohlcv, market, '30m', 96)
  } catch {
    manageBars = []
  }
  let perp = null
  if (mode === 'live' || mode === 'dry-run') {
    try {
      perp = await fetchDerivePerp(market)
    } catch {
      perp = null
    }
  }
  function heldLevelFields(open) {
    if (!open) return {}
    return {
      ...(open.entry != null ? { entry: open.entry } : {}),
      target: open.optionTarget != null ? open.optionTarget : (open.target ?? null),
      invalidation: open.invalidation ?? null,
    }
  }
  function listedOpen(book, actions) {
    const sending = new Set()
    if (account) {
      for (const action of actions || []) {
        if (!action || action.decision !== 'open' || !action.payload) continue
        for (const leg of action.payload.legs || []) {
          if (leg.instrumentName) sending.add(String(leg.instrumentName).toUpperCase())
        }
      }
    }
    const live = []
    for (const entry of Object.values(book || {})) {
      const open = entry && entry.open
      if (!open || !Array.isArray(open.legs) || !open.legs.length) continue
      const visible = account
        ? open.legs.filter((leg) => sending.has(String(leg.instrumentName || '').toUpperCase())
          || legsOnTheBook([leg], open.qty, account).length)
        : open.legs
      if (!visible.length) continue
      live.push({
        qty: open.qty,
        entry: open.entry ?? null,
        target: open.optionTarget != null ? open.optionTarget : (open.target ?? null),
        invalidation: open.invalidation ?? null,
        rangeLow: open.rangeLow ?? null,
        rangeHigh: open.rangeHigh ?? null,
        legs: visible.map((leg) => ({
          action: leg.action,
          type: leg.type,
          strike: leg.strike,
          instrumentName: leg.instrumentName ?? null,
          mark: legMark(leg),
          fill: num(leg.fill) ?? (leg.action === 'buy' ? num(leg.ask) : num(leg.bid)),
        })),
      })
    }
    return live
  }
  function closeLeftover(row) {
    const tickers = (chain && chain.snapshot && chain.snapshot.tickers) || []
    const name = String(row.instrumentName || '').trim().toUpperCase()
    const ticker = tickers.find((item) => String(item.instrumentName || '').trim().toUpperCase() === name)
    const bid = num(ticker && ticker.bid)
    const ask = num(ticker && ticker.ask)
    const abs = Math.abs(row.amount)
    const qty = Math.abs(abs - Math.round(abs)) < 1e-6 ? Math.round(abs) : abs
    const price = row.amount > 0 ? bid : ask
    if (!(qty > 0) || !(price > 0)) {
      return {
        market,
        decision: 'nothing',
        reason: 'The leftover option has no quote.',
        instrumentName: row.instrumentName,
        model,
      }
    }
    const leg = {
      instrumentName: row.instrumentName,
      action: row.amount > 0 ? 'buy' : 'sell',
      bid,
      ask,
    }
    const reason = row.amount < 0
      ? 'The short option has no covering long.'
      : 'The option is not part of the open structure.'
    return {
      market,
      decision: 'close',
      reason,
      qty,
      instrumentName: row.instrumentName,
      ...(row.amount > 0
        ? { sold: optionList([leg], qty, () => bid) }
        : { bought: optionList([leg], qty, () => ask) }),
      model,
      priceSource: chain.priceSource,
      payload: payloadFor('close', { structure: row.side, legs: [leg] }, qty, subaccountId),
      subaccountId,
    }
  }
  function withLive(result, route) {
    if (mode === 'live' && account && chain && !chain.error && result && Array.isArray(result.actions)) {
      const plans = Object.values(entries).map((entry) => entry && entry.open).filter(Boolean)
      for (const row of unexplainedOptions(account, plans, result.actions, market)) {
        result.actions.push(closeLeftover(row))
      }
    }
    return { ...withLevels(result, route), live: listedOpen(entries, result.actions) }
  }
  const last = candles[candles.length - 1]
  const clock = manageBars.length ? manageBars[manageBars.length - 1] : last
  spot = num(clock.close)
  nowSec = clock.timestampMs != null ? clock.timestampMs / 1000 : Date.now() / 1000
  const chain = decisionChain(
    snapshots,
    model,
    market,
    spot,
    nowSec,
    buyDeltaDays,
    candles.map((bar) => bar.close),
    interval,
    surfaceOn,
  )
  if (chain.error) return finish(withLive({ market, error: chain.error }))

  const actions = []
  let dirty = false
  function pricedFor(open, reason) {
    return surfaceOn && reason !== 'sell-delta'
      ? { rows: venueRows(chain.snapshot, open.expiry), source: 'venue' }
      : surfaceOn
        ? priceSurfaceChain(chain.snapshot, nowSec, open.expiry, { buyDeltaDays })
        : chain.pricedRows
          ? { rows: chain.pricedRows, source: chain.priceSource }
          : priceSnapshotChain(chain.snapshot, model, open.expiry)
  }
  function legMark(leg) {
    const tickers = (chain && chain.snapshot && chain.snapshot.tickers) || []
    const name = String(leg && leg.instrumentName || '').trim().toUpperCase()
    const ticker = tickers.find((row) => {
      if (name && String(row.instrumentName || '').trim().toUpperCase() === name) return true
      return row.type === leg.type && num(row.strike) === num(leg.strike) && num(row.expiry) === num(leg.expiry)
    })
    return num(ticker && ticker.mark)
  }
  function quoteLegs(open, rows) {
    return (open.legs || []).map((leg) => {
      const fill = num(leg.fill) ?? (leg.action === 'buy' ? num(leg.ask) : num(leg.bid))
      const quote = (rows || []).find((row) => row.instrumentName === leg.instrumentName
        || (row.type === leg.type && num(row.strike) === num(leg.strike) && num(row.expiry) === num(leg.expiry)))
      const priced = quote
        ? { ...leg, bid: num(quote.bid), ask: num(quote.ask), modelPrice: num(quote.modelPrice), side: quote.side }
        : { ...leg, bid: null, ask: null, modelPrice: null }
      return fill == null ? priced : { ...priced, fill }
    })
  }
  function closeEntry(slot, entry, reason) {
    if (!entry || !entry.open) return 'failed'
    if (reason === 'settlement') {
      if (entry.open.hedge && entry.open.hedge.size > 0) flattenHedge(entry, 'settlement')
      budget.collateral += reservedOf(entry.open)
      const closed = entry.open
      entry.open = null
      dirty = true
      actions.push({
        market,
        decision: 'close',
        reason: 'settlement',
        structure: closed.structure,
        pattern: closed.pattern || null,
        slot,
        qty: closed.qty,
      })
      return 'closed'
    }
    const priced = pricedFor(entry.open, reason)
    if (priced.error) return 'failed'
    const liveLegs = quoteLegs(entry.open, priced.rows)
    if (mode !== 'live') {
      const closed = { ...entry.open, legs: liveLegs }
      budget.collateral += reservedOf(entry.open)
      dirty = true
      actions.push({
        market,
        decision: 'close',
        reason,
        structure: closed.structure,
        pattern: closed.pattern || null,
        slot,
        qty: closed.qty,
        legs: closed.legs.map((leg) => ({
          action: leg.action,
          type: leg.type,
          strike: leg.strike,
          expiry: leg.expiry,
          price: leg.action === 'buy' ? leg.bid : leg.ask,
        })),
        model,
        priceSource: priced.source || chain.priceSource,
      })
      if (entry.open.hedge && entry.open.hedge.size > 0) flattenHedge(entry, reason)
      entry.open = null
      return 'closed'
    }
    const step = legsToClose(liveLegs, entry.open.qty, account)
    entry.open.legs = liveLegs
    entry.open.closing = reason
    dirty = true
    if (step.done) {
      budget.collateral += reservedOf(entry.open)
      if (entry.open.hedge && entry.open.hedge.size > 0) flattenHedge(entry, reason)
      entry.open = null
      return 'closed'
    }
    const ready = step.legs.filter((leg) => (leg.action === 'buy' ? leg.bid : leg.ask) > 0)
    if (!ready.length) {
      actions.push({
        market,
        decision: 'nothing',
        reason: step.waiting || 'The closing option has no quote.',
        pattern: entry.open.pattern || null,
        model,
      })
      return 'staged'
    }
    const closing = { ...entry.open, legs: ready }
    actions.push({
      market,
      decision: 'close',
      reason,
      structure: closing.structure,
      pattern: closing.pattern || null,
      slot,
      qty: closing.qty,
      legs: ready.map((leg) => ({
        action: leg.action,
        type: leg.type,
        strike: leg.strike,
        expiry: leg.expiry,
        price: leg.action === 'buy' ? leg.bid : leg.ask,
      })),
      model,
      priceSource: priced.source || chain.priceSource,
      payload: payloadFor('close', closing, closing.qty, subaccountId),
      subaccountId,
    })
    if (entry.open.hedge && entry.open.hedge.size > 0) flattenHedge(entry, reason)
    return 'staged'
  }
  function rememberQuotes(open, rows) {
    open.legs = (open.legs || []).map((leg) => {
      const quote = (rows || []).find((row) => row.instrumentName === leg.instrumentName
        || (row.type === leg.type && num(row.strike) === num(leg.strike) && num(row.expiry) === num(leg.expiry)))
      const bid = quote ? num(quote.bid) : null
      const ask = quote ? num(quote.ask) : null
      const next = quote
        ? {
          ...leg,
          bid,
          ask,
          mark: num(quote.mark) ?? num(leg.mark),
          modelPrice: num(quote.modelPrice),
          side: quote.side,
          iv: num(quote.iv) ?? num(leg.iv),
          index: num(quote.index) ?? num(leg.index),
          takerFeeRate: num(quote.takerFeeRate) ?? num(leg.takerFeeRate),
          baseFee: num(quote.baseFee) ?? num(leg.baseFee),
          markPriceFeeRateCap: num(quote.markPriceFeeRateCap) ?? num(leg.markPriceFeeRateCap),
        }
        : { ...leg, bid: null, ask: null, modelPrice: null }
      if (leg.action === 'buy' && bid > 0) next.lastBid = bid
      if (leg.action === 'sell' && ask > 0) next.lastAsk = ask
      return next
    })
  }
  function flattenHedge(entry, reason) {
    const hedge = entry.open && entry.open.hedge
    if (!hedge || !(hedge.size > 0)) return
    const limit = hedge.side === 'short' ? (perp && perp.ask) : (perp && perp.bid)
    if (mode === 'live' && limit > 0) {
      actions.push({
        market,
        decision: 'close',
        reason,
        structure: 'perpetual',
        hedge: 'flatten',
        qty: hedge.size,
        payload: perpPayload({
          instrumentName: perp.instrumentName,
          direction: hedge.side === 'short' ? 'buy' : 'sell',
          amount: hedge.size,
          reduceOnly: true,
        }, limit, subaccountId),
        subaccountId,
      })
    } else if (mode !== 'live') {
      actions.push({ market, decision: 'close', reason, structure: 'perpetual', hedge: 'flatten', qty: hedge.size })
    }
    budget.collateral += num(hedge.margin) || 0
    entry.open.hedge = { ...hedge, size: 0, margin: 0, suspended: true }
    dirty = true
  }
  function reopenHedge(entry, reason = 'entry') {
    const open = entry.open
    const hedge = open && open.hedge
    if (!hedge || !hedge.suspended) return
    const move = packageMove(open.legs, open.invalidation, nowSec)
    const stop = num(open.invalidation)
    const touch = hedge.side === 'short' ? (perp && perp.bid) || spot : (perp && perp.ask) || spot
    const distance = hedge.side === 'short' ? touch - stop : stop - touch
    const fees = move == null ? { optionFeePerContract: 0, perpFeePerCoin: 0 } : packageCoverageFees({
      legs: open.legs,
      perp,
      spot,
      invalidation: open.invalidation,
      nowSec,
      includeOpen: false,
    })
    const optionFee = fees.optionFeePerContract > 0 ? fees.optionFeePerContract : 0
    const perpFee = fees.perpFeePerCoin > 0 ? fees.perpFeePerCoin : 0
    const loss = move > 0 ? move : 0
    let size = 0
    let blocked = null
    if (move != null && (loss > 0 || optionFee > 0) && distance > 0 && !(distance > perpFee)) {
      blocked = 'The perpetual fees are larger than the move to the invalidation.'
    } else if (move != null) {
      size = hedgeCoinSize({
        lossPerContract: loss,
        contracts: open.qty,
        distance,
        optionFeePerContract: optionFee,
        perpFeePerCoin: perpFee,
      })
    }
    if (!(size > 0)) {
      actions.push({ market, decision: 'nothing', reason: blocked || 'The hedge size is zero.', structure: 'perpetual' })
      return
    }
    const margin = perpInitialMargin(market, size, spot)
    if (!(margin > 0) || margin > budget.collateral + 1e-8) {
      actions.push({ market, decision: 'nothing', reason: 'Free collateral cannot reopen the perpetual.', structure: 'perpetual' })
      return
    }
    const limit = hedge.side === 'short' ? (perp && perp.bid) : (perp && perp.ask)
    const direction = hedge.side === 'short' ? 'sell' : 'buy'
    const strikeStop = perpStop(direction, limit || touch, directionalLongStrike(open))
    if (mode === 'live' && !(limit > 0)) {
      actions.push({ market, decision: 'nothing', reason: 'The perpetual has no quote.', structure: 'perpetual' })
      return
    }
    if (mode === 'live' && strikeStop == null) {
      actions.push({ market, decision: 'nothing', reason: 'The perpetual stop is already through the strike.', structure: 'perpetual' })
      return
    }
    budget.collateral -= margin
    open.hedge = { ...hedge, size, margin, suspended: false, reopenSize: size, reopenMargin: margin, ...(strikeStop != null ? { stop: strikeStop } : {}) }
    dirty = true
    actions.push({
      market,
      decision: 'open',
      reason,
      structure: 'perpetual',
      hedge: 'reopen',
      qty: size,
      ...(mode === 'live' ? {
        payload: perpPayload({
          instrumentName: perp.instrumentName,
          direction,
          amount: size,
          stopLoss: strikeStop,
        }, limit, subaccountId),
        subaccountId,
      } : {}),
    })
  }
  if (mode === 'live' && account && account.held) {
    const signed = account.held.get(`${market}-PERP`) || 0
    for (const entry of Object.values(entries)) {
      if (!entry || !entry.open || !stoppedHedge(entry.open, signed, spot)) continue
      budget.collateral += num(entry.open.hedge.margin) || 0
      entry.open.hedge = { ...entry.open.hedge, size: 0, margin: 0, suspended: true }
      dirty = true
    }
  }
  const fresh = managementBars(manageBars.length ? manageBars : [last], state[market].lastManagedAt, 30 * 60, Date.now() / 1000)
  for (const bar of fresh) {
    const barTs = bar.timestampMs != null ? bar.timestampMs / 1000 : nowSec
    for (const [slot, entry] of Object.entries(entries)) {
      if (!entry || !entry.open) continue
      if (mode === 'live' && entry.open.closing) {
        closeEntry(slot, entry, entry.open.closing)
        continue
      }
      if (num(entry.open.expiry) > 0 && barTs >= num(entry.open.expiry)) {
        let settleSpot = null
        if (mode === 'live') {
          try {
            settleSpot = await fetchDeriveSettlementPrice(market, entry.open.expiry)
          } catch {
            settleSpot = null
          }
        }
        if (!(settleSpot > 0) && barTs > num(entry.open.expiry)) settleSpot = num(bar.close)
        if (settleSpot > 0) {
          flattenHedge(entry, 'settlement')
          const legs = entry.open.legs.map((leg) => {
            const price = intrinsicValue(leg.type, leg.strike, settleSpot)
            return { ...leg, bid: price, ask: price }
          })
          entry.open.legs = legs
          closeEntry(slot, entry, 'settlement')
          continue
        }
        actions.push({ market, decision: 'nothing', reason: 'The settlement price is not published yet.' })
        continue
      }
      const mark = surfaceOn
        ? priceSurfaceChain(chain.snapshot, barTs, entry.open.expiry, { buyDeltaDays })
        : chain.pricedRows
          ? { rows: chain.pricedRows }
          : priceSnapshotChain(chain.snapshot, model, entry.open.expiry)
      if (!mark.error) rememberQuotes(entry.open, mark.rows)
      const level = underlyingExit({ ...entry.open, ...liveBook(entry.open) }, bar)
      const favourable = !level && closeIsFavourable(entry.open.legs)
      const timed = calendarExit(entry.open, barTs, favourable)
      const reason = level || timed
      if (reason) {
        const exits = (entry.open.legs || []).map((leg) => exitPrice(leg, num(bar.close)))
        if (exits.some((row) => row.held)) entry.open.awaitingSettlement = true
        else closeEntry(slot, entry, reason)
        if (!entry.open) continue
      }
      const move = hedgeBar(entry.open, bar)
      if (move && move.action === 'suspend') flattenHedge(entry, 'strike')
      else if (move && move.action === 'reopen') reopenHedge(entry)
    }
    state[market].lastManagedAt = barTs
    dirty = true
  }

  const due = analysisDue(candles, (INTERVAL_HOURS[interval] || 4) * 3600, nowSec, state[market].lastAnalysisOpen)
  if (!due.due) {
    if (dirty) await writePositionState(stateFile, state)
    return finish(withLive({ market, actions, analysisRan: false, analysisCandleOpen: state[market].lastAnalysisOpen }))
  }
  state[market].lastAnalysisOpen = due.open
  state[market].analysisRan = true
  const primary = await runAnalysis(pi, ideas, analysisType, due.closed.slice(-candleCount), settings)
  if (primary.error) {
    if (dirty) await writePositionState(stateFile, state)
    return finish(withLive({ market, error: primary.error, actions }))
  }
  const route = routeStructure({ analysisType, analysis: primary.analysis, idea: primary.idea, spot })
  const slot = entrySlot({ analysisType, pattern: route.pattern })
  const current = entries[slot] || { open: null, consumedEpisode: null }
  if (route.phase === 'breakout' && positionIsInside(current.open)) {
    const closed = closeEntry(slot, current, 'breakout')
    if (closed !== 'closed') {
      if (dirty) await writePositionState(stateFile, state)
      if (closed === 'failed') {
        actions.push({
          market,
          decision: 'nothing',
          reason: 'The inside spread could not be priced for the breakout close.',
          pattern: route.pattern,
          model,
        })
      }
      return finish(withLive({ market, actions }, route))
    }
  }
  if (!route.skip) {
    for (const [heldSlot, entry] of Object.entries(entries)) {
      const reason = positionConflict(entry && entry.open, route)
      if (!reason) continue
      closeEntry(heldSlot, entry, reason)
    }
  }
  if (route.skip) {
    for (const entry of Object.values(entries)) {
      if (entry && !entry.open && entry.consumedEpisode) {
        entry.consumedEpisode = null
        dirty = true
      }
    }
    if (dirty) await writePositionState(stateFile, state)
    if (!actions.length || actions.some((row) => row.reason === 'breakout')) {
      actions.push({ market, decision: 'nothing', reason: route.reason, pattern: route.pattern, model })
    }
    return finish(withLive({ market, actions }, route))
  }
  const key = episodeKey({ analysisType, pattern: route.pattern, side: route.side })
  if (current.open) {
    const moved = applySameDirection(current.open, route)
    if (moved) dirty = true
    if (current.open.closing) {
      if (dirty) await writePositionState(stateFile, state)
      return finish(withLive({ market, actions }, route))
    }
    if (mode === 'live') {
      const priced = pricedFor(current.open)
      if (priced.error) {
        if (dirty) await writePositionState(stateFile, state)
        actions.push({
          market,
          decision: 'nothing',
          reason: 'The option could not be priced.',
          structure: current.open.structure,
          pattern: current.open.pattern || route.pattern,
          model,
        })
        return finish(withLive({ market, actions }, route))
      }
      {
        const liveLegs = quoteLegs(current.open, priced.rows)
        const step = legsToOpen(liveLegs, current.open.qty, account)
        const ready = step.legs.filter((leg) => (leg.action === 'buy' ? leg.ask : leg.bid) > 0)
        if (ready.length) {
          current.open.legs = liveLegs
          dirty = true
          await writePositionState(stateFile, state)
          const sent = { ...current.open, legs: ready }
          actions.push({
            market,
            decision: 'open',
            reason: ready.some((leg) => leg.action === 'sell')
              ? 'The long option is on the account.'
              : 'The long option is not on the account yet.',
            structure: sent.structure,
            side: sent.side,
            ...(sent.entry != null ? { entry: sent.entry } : {}),
            pattern: sent.pattern || route.pattern,
            qty: sent.qty,
            bought: optionList(ready.filter((leg) => leg.action === 'buy'), sent.qty, (leg) => leg.ask),
            sold: optionList(ready.filter((leg) => leg.action === 'sell'), sent.qty, (leg) => leg.bid),
            model,
            priceSource: priced.source || chain.priceSource,
            payload: payloadFor('open', sent, sent.qty, subaccountId),
            subaccountId,
          })
          return finish(withLive({ market, actions }, route))
        }
        if (step.waiting || (step.legs.length && !ready.length)) {
          if (dirty) await writePositionState(stateFile, state)
          actions.push({
            market,
            decision: 'nothing',
            reason: step.waiting || 'The option has no quote.',
            structure: current.open.structure,
            pattern: current.open.pattern || route.pattern,
            model,
          })
          return finish(withLive({ market, actions }, route))
        }
      }
    }
    if (dirty) await writePositionState(stateFile, state)
    actions.push({
      market,
      decision: 'nothing',
      reason: moved
        ? 'The open options stay in this direction. The stop and target move to the new idea.'
        : (analysisType === 'chart_patterns' ? 'This chart pattern already has an entry.' : 'This analysis already has an entry.'),
      structure: current.open.structure,
      pattern: current.open.pattern || route.pattern,
      ...(moved ? heldLevelFields(current.open) : {}),
      model,
    })
    return finish(withLive({ market, actions }, route))
  }
  if (current.consumedEpisode && current.consumedEpisode !== key) {
    current.consumedEpisode = null
    dirty = true
  }
  if (current.consumedEpisode === key) {
    if (dirty) await writePositionState(stateFile, state)
    actions.push({ market, decision: 'nothing', reason: 'This pattern episode was already traded.', pattern: route.pattern, model })
    return finish(withLive({ market, actions }, route))
  }
  const stillOpen = Object.values(entries).filter((entry) => entry && entry.open)
  const sameSide = stillOpen.filter((entry) => entry.open.side === route.side && (route.side === 'long' || route.side === 'short'))
  if (sameSide.length) {
    let movedOpen = null
    const moved = sameSide.some((entry) => {
      const change = applySameDirection(entry.open, route)
      if (change) movedOpen = entry.open
      return change
    })
    if (moved) dirty = true
    if (dirty) await writePositionState(stateFile, state)
    actions.push({
      market,
      decision: 'nothing',
      reason: moved
        ? 'The open options stay in this direction. The stop and target move to the new idea.'
        : 'The open options are already in this direction.',
      pattern: route.pattern,
      ...(movedOpen ? heldLevelFields(movedOpen) : {}),
      model,
    })
    return finish(withLive({ market, actions }, route))
  }
  if (stillOpen.length) {
    if (dirty) await writePositionState(stateFile, state)
    actions.push({
      market,
      decision: 'nothing',
      reason: 'An open structure is still on this market.',
      pattern: route.pattern,
      model,
    })
    return finish(withLive({ market, actions }, route))
  }
  if (mode === 'live') {
    const exposure = accountExposureBlock(account, market)
    if (exposure) {
      if (dirty) await writePositionState(stateFile, state)
      actions.push({ market, decision: 'nothing', reason: exposure, pattern: route.pattern, model })
      return finish(withLive({ market, actions }, route))
    }
  }
  let opened = tryOpen({
    route,
    snapshot: chain.snapshot,
    perp,
    pricedRows: chain.pricedRows,
    priceSource: chain.priceSource,
    spot,
    nowSec,
    model,
    competition,
    percent,
    collateral: budget.collateral,
    underlying: market,
    buyDeltaDays,
    surface: surfaceOn,
    targetRangePercent,
  })
  if (!surfaceOn && opened.error && chain.priceSource === 'snapshot' && /not listed|No listed expiry|No call|No put|No higher|No lower|wings/i.test(opened.error)) {
    const vol = realizedVol(candles.map((bar) => bar.close), periodsPerYear(interval))
    if (vol > 0 && spot > 0) {
      const expiry = utcDayStart(nowSec) + buyDeltaDays * DAY_SECONDS + 8 * 3600
      const fallback = fallbackChain({ underlying: market, spot, nowSec, expiry, vol })
      opened = tryOpen({
        route,
        snapshot: { ts: nowSec, tickers: fallback.rows },
        perp,
        pricedRows: fallback.rows,
        priceSource: 'black-scholes-fallback',
        spot,
        nowSec,
        model: 'black-scholes',
        competition,
        percent,
        collateral: budget.collateral,
        underlying: market,
        buyDeltaDays,
        targetRangePercent,
      })
    }
  }
  if (opened.error) {
    if (dirty) await writePositionState(stateFile, state)
    actions.push({ market, decision: 'nothing', reason: opened.error, model, priceSource: chain.priceSource })
    return finish(withLive({ market, actions }, route))
  }
  const staged = mode === 'live' ? legsToOpen(opened.legs, opened.qty, account) : { legs: opened.legs }
  const sending = (staged.legs || []).filter((leg) => (leg.action === 'buy' ? leg.ask : leg.bid) > 0)
  if (mode === 'live' && !sending.length) {
    if (dirty) await writePositionState(stateFile, state)
    actions.push({
      market,
      decision: 'nothing',
      reason: staged.waiting || 'The long option has no quote.',
      model,
      priceSource: opened.priceSource,
    })
    return finish(withLive({ market, actions }, route))
  }
  let hedge = opened.hedge || null
  let hedgeStop = null
  if (hedge && hedge.size > 0 && mode === 'live') {
    const limit = hedge.side === 'short' ? perp && perp.bid : perp && perp.ask
    const direction = hedge.side === 'short' ? 'sell' : 'buy'
    hedgeStop = perpStop(direction, limit, directionalLongStrike({ structure: opened.structure, side: opened.side, legs: opened.legs }))
    if (!(limit > 0) || hedgeStop == null) hedge = { ...hedge, size: 0, margin: 0, suspended: true }
  }
  const hedgeMargin = hedge && hedge.size > 0 ? num(hedge.margin) || 0 : 0
  const reserved = opened.risk * opened.qty
  const open = {
    analysisType,
    structure: opened.structure,
    side: opened.side,
    ...(opened.entry != null ? { entry: opened.entry } : {}),
    pattern: opened.pattern,
    phase: opened.phase || null,
    target: opened.target,
    ...(opened.optionTarget != null ? { optionTarget: opened.optionTarget, targetRangePercent: opened.targetRangePercent } : {}),
    invalidation: opened.invalidation,
    rangeLow: opened.rangeLow,
    rangeHigh: opened.rangeHigh,
    expiry: opened.expiry,
    legs: opened.legs.map((leg) => ({
      ...leg,
      ...(num(leg.fill) == null ? { fill: leg.action === 'buy' ? num(leg.ask) : num(leg.bid) } : {}),
    })),
    qty: opened.qty,
    netPremium: opened.netPremium,
    reserved,
    ...(hedge ? { hedge } : {}),
    openedAtSec: nowSec,
    sellDeltaDays,
  }
  entries[slot] = { open, consumedEpisode: key }
  budget.collateral = Math.max(0, budget.collateral - reserved - hedgeMargin)
  await writePositionState(stateFile, state)
  const reported = mode === 'live' ? sending : opened.legs
  const bought = optionList(reported.filter((leg) => leg.action === 'buy'), opened.qty, (leg) => leg.ask)
  const sold = optionList(reported.filter((leg) => leg.action === 'sell'), opened.qty, (leg) => leg.bid)
  const hedgeLimit = hedge && hedge.size > 0
    ? (hedge.side === 'short' ? perp && perp.bid : perp && perp.ask)
    : 0
  const hedgeAction = hedge && hedge.size > 0 ? {
    market,
    decision: 'open',
    reason: 'hedge',
    structure: 'perpetual',
    hedge: 'open',
    qty: hedge.size,
    ...(mode === 'live' && hedgeLimit > 0 ? {
      payload: perpPayload({
        instrumentName: perp.instrumentName,
        direction: hedge.side === 'short' ? 'sell' : 'buy',
        amount: hedge.size,
        stopLoss: hedgeStop,
      }, hedgeLimit, subaccountId),
      subaccountId,
    } : {}),
  } : null
  if (hedgeAction && hedgeAction.payload) actions.push(hedgeAction)
  actions.push({
    market,
    decision: 'open',
    reason: 'A new pattern episode is clear.',
    structure: opened.structure,
    side: opened.side,
    ...(opened.entry != null ? { entry: opened.entry } : {}),
    target: opened.target,
    ...(opened.optionTarget != null ? { optionTarget: opened.optionTarget, targetRangePercent: opened.targetRangePercent } : {}),
    invalidation: opened.invalidation,
    rangeLow: opened.rangeLow,
    rangeHigh: opened.rangeHigh,
    pattern: opened.pattern,
    qty: opened.qty,
    netPremium: opened.netPremium,
    bought,
    sold,
    model: opened.model || model,
    priceSource: opened.priceSource,
    expiryShifted: opened.expiryShifted,
    ...(hedge && hedge.size > 0 ? { hedge: 'open', hedgeQty: hedge.size } : {}),
    ...(mode === 'live' ? { payload: payloadFor('open', { ...opened, legs: sending }, opened.qty, subaccountId), subaccountId } : {}),
  })
  if (hedgeAction && !hedgeAction.payload) actions.push(hedgeAction)
  return finish(withLive({ market, actions }, route))
}

function liveBook(open) {
  return {
    side: open.side,
    invalidation: open.invalidation,
    target: open.target,
  }
}

export {
  ANALYSIS_TYPES,
  INTERVALS,
}
