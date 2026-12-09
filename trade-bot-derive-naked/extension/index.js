/**
 * trade-bot-derive-naked
 *
 * One tool, derive_naked_decision. Cron is every 30 minutes.
 * Each run checks the index, the hedge, and the sell day.
 * The analysis runs only when a new analysis-period candle has closed.
 * The plugin never signs.
 */

import { tradingSubaccount } from './account.js'
import { walkBacktest } from './backtest.js'
import { fetchDeriveOptionBook, fetchDerivePerp, fetchDeriveSettlementPrice } from './deriveBook.js'
import { perpInitialMargin } from './margin.js'
import { messageRequested, publishTradeNotes, tradeNotices } from './notify.js'
import { priceSnapshotChain, realizedVol, valueAtSpot } from './price.js'
import {
  ANALYSIS_PERIODS,
  ANALYSIS_TYPES,
  DAY_SECONDS,
  MANAGE_SECONDS,
  PAPER_COLLATERAL,
  accountBook,
  analysisDue,
  managementBars,
  bookEntries,
  closeIsFavourable,
  competitionAllows,
  deltaAllowed,
  episodeKey,
  coverageFees,
  fitPackage,
  hedgeCoinSize,
  intrinsicValue,
  legIsPriced,
  insertOpeningPerp,
  netPerpOrder,
  perpOrderReduces,
  reconcileOpen,
  num,
  parseModel,
  parseUnderlyings,
  pathHitsInvalidation,
  priceThroughStrike,
  flatThroughOpen,
  registrationStep,
  replayPath,
  routeStructure,
  selectExpiry,
  selectLongLeg,
  snapshotAt,
} from './select.js'
import {
  positionStateFile,
  readPositionState,
  readSnapshots,
  userFolderFromEntrypoint,
  writePositionState,
} from './store.js'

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

const PERIOD_HOURS = { '1h': 1, '4h': 4, '1d': 24, '1w': 168 }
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

function lookbackDays(period, candleCount) {
  const hours = PERIOD_HOURS[period] || 4
  return Math.max(2, Math.ceil((candleCount * hours) / 24) + 2)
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

async function fetchCandles(derive, ohlcv, market, interval, count) {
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

function optionPayload(direction, leg, quantity, limitPrice, subaccountId) {
  return {
    kind: 'derive-spread',
    action: direction === 'sell' ? 'close' : 'open',
    ...(subaccountId != null ? { subaccountId } : {}),
    legs: [{
      instrumentName: leg.instrumentName,
      direction,
      amount: String(quantity),
      limitPrice: String(limitPrice),
      ...(subaccountId != null ? { subaccountId } : {}),
    }],
  }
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
      ...(order.reduceOnly ? { reduceOnly: true } : {}),
      ...(subaccountId != null ? { subaccountId } : {}),
    }],
  }
}

function reservedTotal(state) {
  let total = 0
  for (const book of Object.values(state || {})) {
    if (!book || typeof book !== 'object') continue
    for (const slot of ['call', 'put']) {
      const open = book[slot] && book[slot].open
      const reserved = num(open && open.reserved)
      if (reserved > 0) total += reserved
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

function quoteOpen(open, rows) {
  const row = (rows || []).find((item) => item.instrumentName === open.leg.instrumentName
    || (item.type === open.leg.type && num(item.strike) === num(open.strike) && num(item.expiry) === num(open.expiry)))
  if (!row) return { ...open.leg, bid: null, ask: null, modelPrice: null, mark: null }
  return {
    ...open.leg,
    bid: num(row.bid),
    ask: num(row.ask),
    mark: num(row.mark),
    modelPrice: num(row.modelPrice),
    iv: num(row.iv) ?? open.leg.iv,
    index: num(row.index) ?? open.leg.index,
    takerFeeRate: num(row.takerFeeRate) ?? open.leg.takerFeeRate,
    baseFee: num(row.baseFee) ?? open.leg.baseFee,
    markPriceFeeRateCap: num(row.markPriceFeeRateCap) ?? open.leg.markPriceFeeRateCap,
  }
}

export default async function plugin(pi) {
  const userFolder = userFolderFromEntrypoint(import.meta.url)
  if (userFolder && !(process.env.MPC_AUTH_USER_FOLDER || '').trim()) {
    process.env.MPC_AUTH_USER_FOLDER = userFolder
  }
  const derive = await pi.importDefi('protocols/evm/derive')
  const ideas = await pi.importMarket('trade-ideas')
  const ohlcv = await pi.importMarket('ohlcv')
  const stateFile = positionStateFile(import.meta.url)

  pi.registerTool({
    name: 'derive_naked_decision',
    description: 'Decide a long Derive call or put plus a perpetual hedge. The cron is every 30 minutes and is not an argument. Each run checks price, invalidation, the strike, a hedge reopen, and the sell day. Analysis runs only when a new analysis-period candle has closed. A bullish idea buys a call above the entry and shorts the perpetual at the touch. A bearish idea buys a put below the entry and buys the perpetual. The target does not sell the option. percent covers the option premium and the perpetual margin. Backtest uses stored bid and ask only. Live is unsigned.',
    parameters: {
      underlyings: { type: 'string', description: 'Derive underlyings in order, such as ETH, BTC. A contract address is rejected.' },
      asset: { type: 'string', description: 'One Derive underlying, or several separated by commas.' },
      analysisType: { type: 'string', description: 'Library analysis id, underscores.' },
      analysisPeriod: { type: 'string', description: 'Longer candle for the analysis. 1h, 4h, 1d, or 1w.' },
      candleCount: { type: 'number', description: 'Closed analysis-period candles. At least 2.' },
      mode: { type: 'string', description: 'dry-run, backtest, or live. Default dry-run.' },
      competition: { type: 'boolean', description: 'When true, only RWA underlyings and absolute delta 0.10 to 0.60.' },
      buyDeltaDays: { type: 'number', description: 'Expiry is the listed date this many UTC days from today.' },
      sellDeltaDays: { type: 'number', description: 'Sell this many UTC days after entry. Must be below buyDeltaDays.' },
      model: { type: 'string', description: 'Black-Scholes, Binomial, or Heston. Default Black-Scholes. Not the backtest fill.' },
      percent: { type: 'number', description: 'Percent of free collateral for a new option plus its perpetual. Default 5.' },
      startDays: { type: 'number', description: 'Backtest only. Start this many days before the run. Clamped to the first snapshot.' },
      analysisSettings: { type: 'object', description: 'Desk settings passed in by the caller. This plugin does not read trade-desk.yaml.' },
      message: { type: 'boolean', description: 'When true, and mode is not backtest, post the note to Telegram and to one KeyGen thread.' },
      keygen: { type: 'string', description: 'KeyGen id. Omit it for the preferred KeyGen.' },
      tradingAccount: { type: 'number', description: 'Derive subaccount id. Omit it for the first subaccount.' },
      initialBalanceUsdc: { type: 'string', description: 'Paper collateral for dry-run and backtest. Default 1000.' },
    },
    async execute(args) {
      const markets = parseUnderlyings(args.underlyings ?? args.assets ?? args.asset ?? args.market)
      if (!markets.length) return { error: 'Pass a market name, such as ETH or NVDA. Several names keep their order, such as ETH, BTC.' }
      if (markets.some((market) => isAddress(market))) {
        return { error: 'A contract address is rejected. Pass the market name, such as ETH or NVDA.' }
      }
      const analysisPeriod = String(args.analysisPeriod || '')
      if (!ANALYSIS_PERIODS[analysisPeriod]) {
        return { error: `analysisPeriod must be a candle longer than the 30-minute cron: ${Object.keys(ANALYSIS_PERIODS).join(', ')}.` }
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
      if (args.startDays != null && args.startDays !== '' && mode !== 'backtest') {
        return { error: 'start is only for a backtest.' }
      }
      const startDays = args.startDays == null || args.startDays === '' ? null : Math.floor(Number(args.startDays))
      if (startDays != null && (!Number.isInteger(startDays) || startDays < 1)) {
        return { error: 'startDays must be a whole number of days, such as 30.' }
      }
      const buyDeltaDays = Math.floor(Number(args.buyDeltaDays))
      const sellDeltaDays = Math.floor(Number(args.sellDeltaDays))
      if (!Number.isInteger(buyDeltaDays) || buyDeltaDays < 1) return { error: 'buyDeltaDays must be a whole number of at least 1.' }
      if (!Number.isInteger(sellDeltaDays) || sellDeltaDays < 0) return { error: 'sellDeltaDays must be a whole number of at least 0.' }
      if (!(sellDeltaDays < buyDeltaDays)) return { error: 'sellDeltaDays must be below buyDeltaDays.' }
      const parsedModel = parseModel(args.model)
      if (parsedModel.error) return { error: parsedModel.error }
      const competition = asBool(args.competition)
      const messageOn = messageRequested(args.message) && mode !== 'backtest'
      const percent = Number(args.percent) > 0 ? Number(args.percent) : 5
      const tradingAccount = args.tradingAccount == null || args.tradingAccount === '' ? null : Number(args.tradingAccount)
      const settings = args.analysisSettings && typeof args.analysisSettings === 'object' ? { ...args.analysisSettings } : {}
      const state = mode === 'backtest' ? {} : await readPositionState(stateFile)
      let collateral = Number(args.initialBalanceUsdc) > 0 ? Number(args.initialBalanceUsdc) : PAPER_COLLATERAL
      let subaccountId = null
      let keyGen = { wallet: '', keyGenId: '' }
      let liveBook = null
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
        liveBook = account.book
        desk = { subaccountId, balance: account.collateral }
      } else if (mode === 'dry-run') {
        collateral = Math.max(0, collateral - reservedTotal(state))
        if (messageOn && keyGen.wallet) {
          const account = await readLiveCollateral(derive, keyGen.wallet, tradingAccount)
          if (!account.error) {
            subaccountId = account.subaccountId
            desk = { subaccountId, balance: account.collateral }
          }
        }
      }
      const budget = { collateral }
      const results = []
      for (const market of markets) {
        results.push(await decideMarket({
          market,
          analysisPeriod,
          candleCount,
          analysisType,
          mode,
          buyDeltaDays,
          sellDeltaDays,
          model: parsedModel.model,
          competition,
          percent,
          startDays,
          settings,
          state,
          stateFile,
          userFolder,
          budget,
          subaccountId,
          liveBook,
          pi,
          ideas,
          ohlcv,
          derive,
          initialBalanceUsdc: Number(args.initialBalanceUsdc) > 0 ? Number(args.initialBalanceUsdc) : PAPER_COLLATERAL,
        }))
      }
      if (mode !== 'backtest') await writePositionState(stateFile, state)
      if (!messageOn) return { mode, analysisType, competition, markets, results }
      const notes = await publishTradeNotes(
        pi,
        stateFile,
        keyGen.wallet,
        keyGen.keyGenId,
        tradeNotices(results, { subaccountId: desk.subaccountId, balance: desk.balance }),
      )
      return {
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
      }
    },
  })
}

async function decideMarket(input) {
  const {
    market, analysisPeriod, candleCount, analysisType, mode, buyDeltaDays, sellDeltaDays, model,
    competition, percent, startDays, settings, state, userFolder, budget, subaccountId, liveBook,
    pi, ideas, ohlcv, derive,
  } = input
  if (competition && !competitionAllows(market)) {
    return { market, error: `competition only trades ${['NVDA', 'US100', 'US500', 'WTI', 'ANT', 'GOLD', 'XAU'].join(', ')}.` }
  }
  const periodSec = ANALYSIS_PERIODS[analysisPeriod]
  let analysisCandles
  let manageBars
  try {
    analysisCandles = await fetchCandles(derive, ohlcv, market, analysisPeriod, candleCount + 1)
    manageBars = await fetchCandles(derive, ohlcv, market, '30m', 48 * 2)
  } catch (err) {
    return { market, error: err instanceof Error ? err.message : String(err) }
  }
  if (analysisCandles.length < 2) {
    return { market, error: `Derive returned ${analysisCandles.length} ${analysisPeriod} candles. At least 2 are required.` }
  }
  const nowSec = analysisCandles[analysisCandles.length - 1].timestampMs != null
    ? analysisCandles[analysisCandles.length - 1].timestampMs / 1000
    : Date.now() / 1000

  if (mode === 'backtest') {
    const stored = readSnapshots(userFolder, market)
    if (!stored) return { market, error: 'Backtest needs stored Derive snapshots, and the options database is missing.' }
    const walked = await walkBacktest({
      snapshots: stored,
      bars: manageBars,
      analysisCandles,
      analysisPeriodSec: periodSec,
      candleCount,
      buyDeltaDays,
      sellDeltaDays,
      percent,
      model,
      competition,
      underlying: market,
      analysisType,
      startDays,
      nowSec: Date.now() / 1000,
      initialBalanceUsdc: input.initialBalanceUsdc,
      analysisAt: async (slice) => {
        const ran = await runAnalysis(pi, ideas, analysisType, slice, settings)
        if (ran.error) return ran
        const spot = num(slice[slice.length - 1] && slice[slice.length - 1].close)
        return { route: routeStructure({ analysisType, analysis: ran.analysis, idea: ran.idea, spot }) }
      },
    })
    if (walked.error) return { market, error: walked.error, span: walked.span, ...(walked.spanNote ? { spanNote: walked.spanNote } : {}) }
    return { market, analysisType, ...walked }
  }

  const book = bookEntries(state[market])
  state[market] = book
  let actions = []
  let chain = null
  try {
    const live = await fetchDeriveOptionBook(market)
    chain = { snapshot: live, priced: null }
  } catch (err) {
    const stored = readSnapshots(userFolder, market)
    if (!stored || !stored.length) {
      return { market, error: err instanceof Error ? err.message : String(err) }
    }
    chain = { snapshot: snapshotAt(stored, Number.POSITIVE_INFINITY), bookNote: 'The live Derive book was not read. The stored snapshots were used.' }
  }
  let perp = null
  let perpNote = ''
  try {
    perp = await fetchDerivePerp(market)
  } catch (err) {
    perpNote = err instanceof Error ? err.message : String(err)
  }
  const spot = manageBars.length ? manageBars[manageBars.length - 1].close : 0
  const fresh = managementBars(manageBars, book.lastManagedAt, MANAGE_SECONDS, Date.now() / 1000)
  const vol = realizedVol(analysisCandles.map((bar) => bar.close), (365.25 * 24) / (PERIOD_HOURS[analysisPeriod] || 4))

  function rowsFor(expiry) {
    if (!chain || !chain.snapshot) return []
    if (!chain.priced || chain.priced.expiry !== expiry) {
      const priced = priceSnapshotChain(chain.snapshot, model, expiry)
      chain.priced = { expiry, ...priced }
    }
    return chain.priced.rows || []
  }

  function touch(side) {
    if (!perp) return spot > 0 ? { price: spot, synthetic: true } : null
    const price = side === 'short' ? perp.bid : perp.ask
    return price > 0 ? { price, synthetic: false } : null
  }

  const waiting = new Set()
  if (mode === 'live' && liveBook) {
    for (const slot of ['call', 'put']) {
      const entry = book[slot]
      const open = entry && entry.open
      if (!open) continue
      const seen = reconcileOpen(open, liveBook)
      if (seen.status === 'unread') continue
      if (seen.status === 'held') {
        entry.open.qty = seen.qty
        if (open.episode) entry.consumedEpisode = open.episode
        continue
      }
      if (seen.status === 'working') {
        waiting.add(slot)
        continue
      }
      const instrumentName = open.leg && open.leg.instrumentName
      entry.open = null
      entry.consumedEpisode = null
      actions.push({
        market,
        decision: 'nothing',
        reason: 'The option is not on the account.',
        slot,
        instrumentName,
      })
    }
  }

  for (const slot of ['call', 'put']) {
    if (waiting.has(slot)) continue
    const entry = book[slot]
    const open = entry && entry.open
    if (!open) continue
    const rows = rowsFor(open.expiry)
    const leg = quoteOpen(open, rows)
    const intrinsic = intrinsicValue(open.leg.type, open.strike, spot)
    if (num(open.expiry) > 0 && Date.now() / 1000 >= num(open.expiry)) {
      let settlementPrice = null
      try {
        settlementPrice = await fetchDeriveSettlementPrice(market, open.expiry)
      } catch (err) {
        actions.push({ market, decision: 'nothing', reason: err instanceof Error ? err.message : String(err), slot })
        continue
      }
      if (!(settlementPrice > 0)) {
        actions.push({ market, decision: 'nothing', reason: 'The settlement price is not published yet.', slot })
        continue
      }
      const settled = intrinsicValue(open.leg.type, open.strike, settlementPrice)
      actions.push({
        market,
        decision: 'close',
        reason: 'settlement',
        slot,
        structure: open.structure,
        qty: open.qty,
        instrumentName: open.leg.instrumentName,
        price: settled,
        settlementPrice,
        optionFill: 'settlement',
      })
      if (open.hedge && open.hedge.size > 0) budget.collateral += open.hedge.margin || 0
      budget.collateral += open.premium || 0
      open.hedge = { ...(open.hedge || {}), size: 0, suspended: true, margin: 0 }
      entry.open = null
      entry.consumedEpisode = open.episode
      continue
    }
    if (leg.bid > 0) {
      open.lastBid = leg.bid
      open.lastBidTs = nowSec
      open.awaitingSettlement = false
    } else if (open.lastBid > 0 && open.lastBid >= intrinsic) {
      actions.push({
        market,
        decision: 'close',
        reason: 'no-bid',
        slot,
        structure: open.structure,
        qty: open.qty,
        instrumentName: open.leg.instrumentName,
        price: open.lastBid,
        optionFill: 'last-bid',
        optionFillTs: open.lastBidTs,
        ...(mode === 'live' ? { payload: optionPayload('sell', open.leg, open.qty, open.lastBid, subaccountId), subaccountId } : {}),
      })
      if (open.hedge && open.hedge.size > 0) budget.collateral += open.hedge.margin || 0
      budget.collateral += open.premium || 0
      entry.open = null
      entry.consumedEpisode = open.episode
      continue
    } else if (intrinsic > 0) {
      open.awaitingSettlement = true
    }
    if (open.invalidated) continue
    if (flatThroughOpen(open, spot)) {
      const hedgeSide = open.side === 'long' ? 'short' : 'long'
      const fill = touch(hedgeSide)
      const reference = num(leg.mark) ?? num(leg.bid)
      const atStop = valueAtSpot({
        type: open.leg.type,
        strike: open.strike,
        expiry: open.expiry,
        nowSec,
        spot: open.invalidation,
        iv: leg.iv,
      })
      const lossPer = reference == null || atStop == null ? null : Math.max(0, reference - atStop)
      const distance = fill ? (hedgeSide === 'short' ? fill.price - open.invalidation : open.invalidation - fill.price) : 0
      const fees = coverageFees({
        option: leg,
        perp,
        index: num(leg.index) ?? spot,
        mark: reference,
        invalidation: open.invalidation,
        valueAtInvalidation: atStop,
        perpIndex: num(perp && perp.index) ?? spot,
        perpMark: num(perp && perp.mark) ?? (fill && fill.price),
        includeBuy: false,
      })
      const size = lossPer == null ? 0 : hedgeCoinSize({ lossPerContract: lossPer, contracts: open.qty, distance, ...fees })
      const margin = size > 0 && spot > 0 ? perpInitialMargin(market, size, spot) : Infinity
      if (!(size > 0) || !(margin <= budget.collateral) || !fill) {
        actions.push({
          market,
          decision: 'nothing',
          reason: size > 0 ? 'Free collateral cannot reopen the perpetual.' : 'The hedge size is zero.',
          slot,
        })
      } else {
        budget.collateral -= margin
        open.reserved = (open.reserved || 0) + margin
        open.hedge = { side: hedgeSide, size, fill: fill.price, suspended: false, margin, synthetic: fill.synthetic, untilClose: true }
        actions.push({
          market,
          decision: 'open',
          reason: 'hedge',
          slot,
          instrumentName: `${market}-PERP`,
          direction: hedgeSide === 'short' ? 'sell' : 'buy',
          amount: size,
          price: fill.price,
          ...(fill.synthetic ? { perpFill: 'index' } : {}),
        })
      }
    }
    const events = replayPath(open, fresh, (bar) => closeIsFavourable(quoteOpen(open, rows)))
    for (const event of events) {
      if (event.action === 'close') {
        if (open.awaitingSettlement && !(leg.bid > 0)) {
          if (event.reason === 'invalidation') {
            const closing = open.hedge && open.hedge.size > 0 ? open.hedge : null
            if (closing) budget.collateral += closing.margin || 0
            open.hedge = { ...(open.hedge || {}), size: 0, suspended: true, margin: 0 }
            open.invalidated = true
            actions.push({
              market,
              decision: 'close',
              reason: 'invalidation',
              slot,
              instrumentName: `${market}-PERP`,
              hedge: 'flat',
              ...(closing ? { amount: closing.size, direction: closing.side === 'short' ? 'buy' : 'sell' } : {}),
            })
          }
          break
        }
        if (!(leg.bid > 0)) {
          actions.push({ market, decision: 'nothing', reason: 'The option bid is missing.', slot })
          break
        }
        actions.push({
          market,
          decision: 'close',
          reason: event.reason,
          slot,
          structure: open.structure,
          qty: open.qty,
          instrumentName: open.leg.instrumentName,
          price: leg.bid,
          ...(mode === 'live' ? { payload: optionPayload('sell', open.leg, open.qty, leg.bid, subaccountId), subaccountId } : {}),
        })
        if (open.hedge && open.hedge.size > 0) {
          budget.collateral += open.hedge.margin || 0
        }
        budget.collateral += open.premium || 0
        entry.open = null
        entry.consumedEpisode = open.episode
        break
      }
      if (event.action === 'suspend') {
        const closing = open.hedge && open.hedge.size > 0 ? open.hedge : null
        if (closing) budget.collateral += closing.margin || 0
        open.hedge = { ...(open.hedge || {}), size: 0, suspended: true, margin: 0 }
        actions.push({
          market,
          decision: 'close',
          reason: 'strike',
          slot,
          instrumentName: `${market}-PERP`,
          hedge: 'flat',
          ...(closing ? { amount: closing.size, direction: closing.side === 'short' ? 'buy' : 'sell' } : {}),
        })
      }
      if (event.action === 'reopen') {
        if (open.hedge && open.hedge.size > 0) {
          budget.collateral += open.hedge.margin || 0
          open.reserved = Math.max(0, (open.reserved || 0) - (open.hedge.margin || 0))
        }
        const reference = num(leg.mark) ?? num(leg.bid)
        const atStop = valueAtSpot({
          type: open.leg.type,
          strike: open.strike,
          expiry: open.expiry,
          nowSec,
          spot: open.invalidation,
          iv: leg.iv,
        })
        const lossPer = reference == null || atStop == null ? null : Math.max(0, reference - atStop)
        const hedgeSide = open.side === 'long' ? 'short' : 'long'
        const fill = touch(hedgeSide)
        const distance = fill ? (hedgeSide === 'short' ? fill.price - open.invalidation : open.invalidation - fill.price) : 0
        const fees = coverageFees({
          option: leg,
          perp,
          index: num(leg.index) ?? spot,
          mark: reference,
          invalidation: open.invalidation,
          valueAtInvalidation: atStop,
          perpIndex: num(perp && perp.index) ?? spot,
          perpMark: num(perp && perp.mark) ?? (fill && fill.price),
          includeBuy: false,
        })
        const size = lossPer == null ? 0 : hedgeCoinSize({ lossPerContract: lossPer, contracts: open.qty, distance, ...fees })
        const margin = size > 0 && spot > 0 ? perpInitialMargin(market, size, spot) : Infinity
        if (!(size > 0) || !(margin <= budget.collateral)) {
          actions.push({
            market,
            decision: 'nothing',
            reason: size > 0 ? 'Free collateral cannot reopen the perpetual.' : 'The hedge size is zero.',
            slot,
          })
          open.hedge = { ...(open.hedge || {}), suspended: true, size: 0 }
          continue
        }
        budget.collateral -= margin
        open.reserved = (open.reserved || 0) + margin
        open.hedge = { side: hedgeSide, size, fill: fill.price, suspended: false, margin, synthetic: fill.synthetic }
        actions.push({
          market,
          decision: 'open',
          reason: 'entry',
          slot,
          instrumentName: `${market}-PERP`,
          direction: hedgeSide === 'short' ? 'sell' : 'buy',
          amount: size,
          price: fill.price,
          ...(fill.synthetic ? { perpFill: 'index' } : {}),
        })
      }
    }
  }
  if (fresh.length) {
    const last = fresh[fresh.length - 1]
    book.lastManagedAt = last.timestampMs != null ? last.timestampMs / 1000 : nowSec
  }

  const due = analysisDue(analysisCandles, periodSec, nowSec, book.lastAnalysisOpen)
  let analysisRan = false
  if (due.due) {
    analysisRan = true
    const slice = due.closed.slice(-candleCount)
    const ran = await runAnalysis(pi, ideas, analysisType, slice, settings)
    book.lastAnalysisOpen = due.open
    if (!ran.error) {
      const route = routeStructure({
        analysisType,
        analysis: ran.analysis,
        idea: ran.idea,
        spot: num(slice[slice.length - 1] && slice[slice.length - 1].close) || spot,
      })
      if (route.skip) {
        for (const slot of ['call', 'put']) {
          if (!book[slot].open) book[slot].consumedEpisode = null
        }
        actions.push({ market, decision: 'nothing', reason: route.reason, pattern: route.pattern })
      } else {
        const slot = route.slot
        const entry = book[slot]
        if (entry.open) {
          if (route.entry > 0) entry.open.entry = route.entry
          if (route.invalidation != null) entry.open.invalidation = route.invalidation
          if (route.target != null) entry.open.target = route.target
          actions.push({ market, decision: 'nothing', reason: 'The open option stays. The entry and invalidation move to the new idea.', slot })
        } else {
          const key = episodeKey({ analysisType, pattern: route.pattern, side: route.side })
          if (entry.consumedEpisode === key) {
            actions.push({ market, decision: 'nothing', reason: 'This pattern episode was already traded.', slot })
          } else if (pathHitsInvalidation(route, fresh)) {
            actions.push({ market, decision: 'nothing', reason: 'The path has already traded through the invalidation.', slot })
          } else {
            const expiryPick = selectExpiry(chain.snapshot.tickers || [], nowSec, buyDeltaDays)
            const pricedRows = expiryPick ? rowsFor(expiryPick.expiry) : []
            const pricedBook = chain.priced
            const picked = expiryPick && !pricedBook.error && selectLongLeg({ ...route, expiry: expiryPick.expiry }, pricedRows)
            const priced = picked && picked.leg && legIsPriced(picked.leg)
            if (!expiryPick) actions.push({ market, decision: 'nothing', reason: 'No listed expiry on or after the buy date.' })
            else if (pricedBook && pricedBook.error) actions.push({ market, decision: 'nothing', reason: pricedBook.error })
            else if (picked.error) actions.push({ market, decision: 'nothing', reason: picked.error })
            else if (!priced.ok) actions.push({ market, decision: 'nothing', reason: priced.reason })
            else if (!deltaAllowed(picked.leg, competition)) actions.push({ market, decision: 'nothing', reason: 'The option is outside the competition delta band.' })
            else {
              const through = priceThroughStrike(route.side, picked.leg.strike, spot)
              const iv = picked.leg.iv > 0 ? picked.leg.iv : vol
              const atStop = valueAtSpot({
                type: picked.leg.type,
                strike: picked.leg.strike,
                expiry: picked.leg.expiry,
                nowSec,
                spot: route.invalidation,
                iv,
              })
              const lossPer = atStop == null ? 0 : Math.max(0, picked.leg.ask - atStop)
              const hedgeSide = route.side === 'long' ? 'short' : 'long'
              const fill = touch(hedgeSide)
              const distance = !fill ? 0 : (hedgeSide === 'short' ? fill.price - route.invalidation : route.invalidation - fill.price)
              const fees = coverageFees({
                option: picked.leg,
                perp,
                index: num(picked.leg.index) ?? spot,
                mark: num(picked.leg.mark) ?? picked.leg.ask,
                invalidation: route.invalidation,
                valueAtInvalidation: atStop,
                perpIndex: num(perp && perp.index) ?? spot,
                perpMark: num(perp && perp.mark) ?? (fill && fill.price),
                includeBuy: true,
              })
              const fitted = fitPackage({
                currency: market,
                ask: picked.leg.ask,
                lossPerContract: lossPer,
                distance,
                spot,
                budget: budget.collateral * (percent / 100),
                hedgeRequired: true,
                amountStep: picked.leg.amountStep,
                minimumAmount: picked.leg.minimumAmount,
                ...fees,
              })
              if (!(fitted.qty > 0)) {
                actions.push({ market, decision: 'nothing', reason: fitted.reason })
              } else {
                const hedge = {
                  side: hedgeSide,
                  size: fitted.hedgeSize,
                  fill: fill.price,
                  suspended: false,
                  margin: fitted.margin,
                  synthetic: fill.synthetic,
                  ...(through ? { untilClose: true } : {}),
                }
                entry.open = {
                  ...route,
                  analysisType,
                  leg: { ...picked.leg, iv, fill: picked.leg.ask },
                  strike: picked.leg.strike,
                  expiry: picked.leg.expiry,
                  qty: fitted.qty,
                  premium: fitted.premium,
                  reserved: fitted.used,
                  openedAtSec: nowSec,
                  sellDeltaDays,
                  lastBid: picked.leg.bid > 0 ? picked.leg.bid : null,
                  lastBidTs: picked.leg.bid > 0 ? nowSec : null,
                  episode: key,
                  hedge,
                  expiryShifted: expiryPick.shifted,
                }
                if (mode !== 'live') entry.consumedEpisode = key
                budget.collateral = Math.max(0, budget.collateral - fitted.used)
                actions.push({
                  market,
                  decision: 'open',
                  reason: 'A new analysis candle is clear.',
                  slot,
                  structure: route.structure,
                  side: route.side,
                  entry: route.entry,
                  invalidation: route.invalidation,
                  target: route.target,
                  strike: picked.leg.strike,
                  qty: fitted.qty,
                  price: picked.leg.ask,
                  ...(route.pattern ? { pattern: route.pattern } : {}),
                  ...(mode === 'live' ? { payload: optionPayload('buy', picked.leg, fitted.qty, picked.leg.ask, subaccountId), subaccountId } : {}),
                })
                if (hedge.size > 0) {
                  actions.push({
                    market,
                    decision: 'open',
                    reason: 'hedge',
                    slot,
                    instrumentName: `${market}-PERP`,
                    direction: hedgeSide === 'short' ? 'sell' : 'buy',
                    amount: hedge.size,
                    price: fill.price,
                  ...(fill.synthetic ? { perpFill: 'index' } : {}),
                })
                }
              }
            }
          }
        }
      }
    } else {
      actions.push({ market, decision: 'nothing', reason: ran.error })
    }
  }

  let optionValue = 0
  for (const slot of ['call', 'put']) {
    const open = book[slot] && book[slot].open
    if (!open) continue
    const leg = quoteOpen(open, rowsFor(open.expiry))
    const intrinsic = intrinsicValue(open.leg.type, open.strike, spot)
    const mark = leg.bid > 0 ? leg.bid : (intrinsic > 0 ? intrinsic : (open.lastBid > 0 ? open.lastBid : 0))
    optionValue += (open.qty || 0) * mark
  }

  const liveSigned = liveBook ? (liveBook.held.get(`${market}-PERP`) || 0) : signedFromBook(book)
  const callOpen = waiting.has('call') ? null : book.call.open
  const putOpen = waiting.has('put') ? null : book.put.open
  const net = netPerpOrder(market, callOpen, putOpen, liveSigned)
  if (net && mode === 'live') {
    const limit = net.direction === 'sell' ? (perp && perp.bid) : (perp && perp.ask)
    if (limit > 0) {
      const reduces = perpOrderReduces(liveSigned, net.direction)
      const perpAction = {
        market,
        decision: net.desired === 0 ? 'close' : 'open',
        reason: 'net',
        instrumentName: net.instrumentName,
        direction: net.direction,
        amount: net.amount,
        price: limit,
        payload: perpPayload({ ...net, reduceOnly: reduces }, limit, subaccountId),
        subaccountId,
      }
      actions = reduces ? [...actions, perpAction] : insertOpeningPerp(actions, perpAction)
    }
  }

  return {
    market,
    analysisType,
    spot,
    analysisRan,
    ...(due.open != null ? { analysisCandleOpen: due.open } : {}),
    ...(chain && chain.bookNote ? { bookNote: chain.bookNote } : {}),
    ...(perpNote ? { perpNote } : {}),
    actions,
    optionValue,
    live: ['call', 'put'].filter((slot) => book[slot].open).map((slot) => ({
      slot,
      structure: book[slot].open.structure,
      side: book[slot].open.side,
      strike: book[slot].open.strike,
      entry: book[slot].open.entry,
      invalidation: book[slot].open.invalidation,
      qty: book[slot].open.qty,
      hedge: book[slot].open.hedge,
    })),
  }
}

function signedFromBook(book) {
  const call = book.call.open && book.call.open.hedge && book.call.open.hedge.side === 'short' ? book.call.open.hedge.size : 0
  const put = book.put.open && book.put.open.hedge && book.put.open.hedge.side === 'long' ? book.put.open.hedge.size : 0
  return (put || 0) - (call || 0)
}

export { ANALYSIS_TYPES, ANALYSIS_PERIODS }
