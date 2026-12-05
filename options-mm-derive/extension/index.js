import { spendableCollateral, tradingSubaccount } from './account.js'
import { composeSignatures } from './compose.js'
import { fetchDeriveInstrumentTick } from './derivePublic.js'
import { snapLiveLimits } from './price.js'
import { decideUnderlying, payloadsFor, PAPER_COLLATERAL, TARGET_DELTA } from './decide.js'
import { replayBook } from './backtest.js'
import { fetchChain, storedChain } from './chain.js'
import { messageRequested, passNote, publishPassNote, threadStatePath } from './notify.js'
import { registrationPending } from './register.js'
import { dryRunFigure } from './dryRunFigure.js'
import { userFolderFromEntrypoint } from './userFolder.js'

function finite(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function namesOf(value) {
  const raw = Array.isArray(value) ? value : String(value ?? '').split(',')
  return raw.map((item) => String(item).trim().toUpperCase()).filter(Boolean)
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
  return { pending: registrationPending(status, keyGen) }
}

async function readAccount(derive, wallet, tradingAccount) {
  if (typeof derive.deriveFetchSubaccountsSummary !== 'function') {
    return { error: 'This node cannot read a Derive subaccount. Update the DeFi library.' }
  }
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
    return { collateral: spendableCollateral(desk && desk.margin), subaccountId }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
}

async function liveBook(derive, wallet, subaccountId) {
  if (typeof derive.deriveFetchOpenOrdersSummary !== 'function' || typeof derive.deriveFetchPositionsSummary !== 'function') {
    return { error: 'This node cannot read the Derive book. Update the DeFi library.' }
  }
  const args = { wallet, subaccountId: Number(subaccountId), chainId: 1 }
  try {
    const orders = await derive.deriveFetchOpenOrdersSummary(args)
    const positions = await derive.deriveFetchPositionsSummary(args)
    return {
      orders: orders && (orders.orders ?? orders),
      positions: positions && (positions.positions ?? positions),
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { error: `Resting orders cannot be read, so this pass would sign the book again. ${message}` }
  }
}

async function rowsFor(mode, userFolder, currency, now, window) {
  if (userFolder && (mode === 'backtest' || mode === 'dry-run')) {
    try {
      const stored = storedChain(userFolder, currency, mode)
      if (mode === 'backtest') return { documents: stored.documents }
      const tickers = stored.document && stored.document.tickers
      if (Array.isArray(tickers) && tickers.length) {
        return { rows: tickers, now: stored.document.ts ?? now }
      }
    } catch (err) {
      if (mode === 'backtest') return { error: err instanceof Error ? err.message : String(err) }
    }
  }
  if (mode === 'backtest') return { error: 'Backtest needs stored Derive snapshots in options.sqlite.' }
  const rows = await fetchChain(currency, now, window)
  return { rows, now }
}

export default async function plugin(pi) {
  const userFolder = userFolderFromEntrypoint(import.meta.url)
  const derive = await pi.importDefi('protocols/evm/derive')

  pi.registerTool({
    name: 'options_mm_decision',
    description: 'Quote Derive options from a tested volatility surface and hedge net delta with the same-currency perpetual. The default quotes one contract from 7 days out, the name whose absolute delta is closest to targetDelta, default 0.25, and which can carry both a bid and an offer. A strike that cannot do both is skipped for the next name, and an expiry where none can is skipped for the next expiry in the window. A fair inside a tighter book improves the touch by one tick. A resting order already behind the touch is replaced. A resting quote still at the touch and inside the half-spread is left unsigned. fullBook quotes every passing contract, up to 10 signatures, and expiryStartDays 1 includes the near book. message posts one KeyGen note and the same text to Telegram on dry-run and live. Backtest does not post. Dry-run and live check Derive registration. Backtest does not. An unregistered address returns a login signature. Wait 1 minute and call again. A saved login returns the registration signature. Wait 1 minute and call again. Dry-run and backtest are paper. Live returns one unsigned EIP-712 compose batch and does not sign.',
    parameters: {
      underlyings: { type: 'string', description: 'Derive underlyings in order, such as ETH, SOL.' },
      mode: { type: 'string', description: 'dry-run, backtest, or live. Default dry-run.' },
      halfSpread: { type: 'number', description: 'Option price points around fair. Default 1.' },
      percent: { type: 'number', description: 'Percent of free collateral for the quoted contracts. Default 5.' },
      quoteNames: { type: 'number', description: 'How many contracts to quote, both sides. The search starts at the nearest expiry in the window and continues through the window. Default 1. Ignored when fullBook is set.' },
      fullBook: { type: 'boolean', description: 'Quote every contract that passes, split the budget across them, and sign at most 10 orders. Set expiryStartDays to 1 to include near expiries.' },
      minDelta: { type: 'number', description: 'Absolute delta floor. Default 0.05.' },
      maxDelta: { type: 'number', description: 'Absolute delta cap. Default 0.95.' },
      targetDelta: { type: 'number', description: 'Absolute delta the quoted contract should be closest to. Default 0.25. The perpetual hedge stays at zero.' },
      expiryStartDays: { type: 'number', description: 'Nearest expiry, in days. Default 7, so the one-day book is left alone.' },
      expiryDurationDays: { type: 'number', description: 'Length of the expiry window after the start. Default 179.' },
      minResidual: { type: 'number', description: 'Perp dead-band. Inside it, no hedge.' },
      outerResidual: { type: 'number', description: 'Above this residual the hedge is a TWAP.' },
      message: { type: 'boolean', description: 'When true, dry-run and live post one note on the KeyGen thread and send the same text to Telegram. Backtest does not post. Omit it and nothing is posted.' },
      keygen: { type: 'string', description: 'KeyGen id. Omit it for the preferred KeyGen.' },
      perpLimitPrice: { type: 'number', description: 'Public perpetual bid for a buy hedge, or ask for a sell hedge. Pass it on the second live call when the first result has no signatures.' },
      tradingAccount: { type: 'number', description: 'Derive subaccount id the live pass reads and trades. Omit it and the pass uses the first subaccount, which is the empty fallback when a trading account also exists.' },
      positions: { type: 'array', description: 'Option and perp positions. Live uses these when the DeFi library does not return them.' },
      openOrders: { type: 'array', description: 'Resting orders for this underlying.' },
    },
    async execute(args) {
      const underlyings = namesOf(args.underlyings ?? args.asset)
      if (!underlyings.length) return { error: 'Pass a market name, such as ETH. Several names keep their order, such as ETH, SOL.' }
      const mode = String(args.mode || 'dry-run')
      if (mode !== 'dry-run' && mode !== 'backtest' && mode !== 'live') {
        return { error: 'mode must be dry-run, backtest, or live.' }
      }
      const window = {
        expiryStartDays: finite(args.expiryStartDays) ?? 7,
        expiryDurationDays: finite(args.expiryDurationDays) ?? 179,
      }
      const shared = {
        halfSpread: finite(args.halfSpread) ?? 1,
        percent: finite(args.percent) ?? 5,
        quoteNames: finite(args.quoteNames) ?? 1,
        fullBook: args.fullBook === true || ['true', 'yes', '1'].includes(String(args.fullBook ?? '').trim().toLowerCase()),
        minDelta: finite(args.minDelta) ?? 0.05,
        maxDelta: finite(args.maxDelta) ?? 0.95,
        targetDelta: Math.abs(finite(args.targetDelta) ?? TARGET_DELTA),
        minResidual: finite(args.minResidual) ?? 0,
        outerResidual: finite(args.outerResidual) ?? Infinity,
        expiryStartDays: window.expiryStartDays,
        expiryDurationDays: window.expiryDurationDays,
        openOrders: Array.isArray(args.openOrders) ? args.openOrders : [],
        positions: Array.isArray(args.positions) ? args.positions : [],
      }
      const messageOn = messageRequested(args.message)
      const tradingAccount = finite(args.tradingAccount ?? args['trading-account'])
      const perpLimitPrice = finite(args.perpLimitPrice)
      if (perpLimitPrice != null && underlyings.length !== 1) {
        return { error: 'Pass perpLimitPrice with one underlying.' }
      }
      let collateral = PAPER_COLLATERAL
      let subaccountId = null
      let keyGen = { wallet: '', keyGenId: '' }
      if (mode !== 'backtest') {
        keyGen = await resolveKeyGen(pi, args.keygen, mode)
        if (keyGen.error) return { error: keyGen.error }
        if (keyGen.wallet) {
          const registration = await registrationFor(derive, keyGen)
          if (registration.error) return { error: registration.error }
          if (registration.pending) return registration.pending
          if (mode === 'live') {
            const account = await readAccount(derive, keyGen.wallet, tradingAccount)
            if (account.error) return tradingAccount != null ? { error: account.error } : { decision: 'nothing', reason: account.error }
            collateral = account.collateral
            subaccountId = account.subaccountId
            const book = await liveBook(derive, keyGen.wallet, subaccountId)
            if (book.error) return { error: book.error }
            shared.positions = book.positions
            shared.openOrders = book.orders
          }
        } else if (mode === 'live') {
          return { decision: 'nothing', reason: 'Collateral cannot be read without a KeyGen address.' }
        }
      }
      const now = Math.floor(Date.now() / 1000)
      const results = []
      let figure = null
      for (const currency of underlyings) {
        const loaded = await rowsFor(mode, userFolder, currency, now, window)
        if (loaded.error) return { error: loaded.error }
        if (mode === 'backtest') {
          const documents = (loaded.documents ?? []).map((row) => ({
            ts: row.ts,
            index: row.document && row.document.index,
            rows: row.document && row.document.tickers,
          }))
          results.push({ currency, ledger: replayBook(documents, { ...shared, currency, collateral }) })
          continue
        }
        const decision = decideUnderlying(loaded.rows, { ...shared, currency, collateral, now: loaded.now ?? now })
        if (mode === 'dry-run' && !figure) figure = dryRunFigure(currency, loaded.rows, decision)
        if (mode !== 'live') {
          results.push(decision)
          continue
        }
        const perp = await snapLiveLimits(decision, perpLimitPrice, fetchDeriveInstrumentTick)
        const payloads = payloadsFor(decision, subaccountId, perp)
        const batch = payloads.find((row) => row.kind === 'batch')
        const orders = batch && batch.toolArguments.orders
        if (orders && orders.length && orders.every((row) => row.limitPrice != null)) {
          let signatures
          try {
            signatures = await composeSignatures(derive, keyGen.wallet, orders)
          } catch (err) {
            return { error: err instanceof Error ? err.message : String(err) }
          }
          batch.toolArguments = {
            ...(keyGen.keyGenId ? { keyGenId: keyGen.keyGenId } : {}),
            chainId: 1,
            purpose: 'Derive options quotes',
            signatures,
          }
        }
        results.push({ ...decision, payloads, signed: false })
      }
      const out = { mode, cadenceMinutes: 30, signatureCap: 10, results, ...(subaccountId != null ? { subaccountId } : {}), ...(figure ? { figure } : {}) }
      if (messageOn && mode !== 'backtest') {
        const note = await publishPassNote(pi, threadStatePath(), keyGen.wallet, keyGen.keyGenId, passNote(mode, collateral, results, subaccountId))
        return { ...out, ...note }
      }
      return out
    },
  })
}
