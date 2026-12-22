import { buildSnapshot, buildSpreads } from '@continuumdao/quantlib'
import { storeOptionsData } from './capture.js'
import { fetchDeriveExpiries, fetchDeriveTickers } from './derivePublic.js'
import { fetchParadexOptionBook, paradexTickersFor } from './paradexPublic.js'
import { sqliteStore } from './sqliteStore.js'
import { userFolderFromEntrypoint } from './userFolder.js'

const arrayItems = { items: {} }

function needsRysk(input) {
  const venues = input.venues
  const named = Array.isArray(venues) ? venues : venues == null || venues === '' ? [] : [venues]
  if (named.some((item) => String(item).trim().toLowerCase() === 'rysk')) return true
  const extra = input.rysk
  if (Array.isArray(extra)) return extra.length > 0
  return extra != null && extra !== ''
}

export default async function plugin(pi) {
  // Register before any DeFi import. A thrown import used to discard this tool.
  pi.registerTool({
    name: 'store_options_data',
    description: 'Store option snapshots for the named venues in one run. The default venue is Derive. Name rysk, paradex, or a list of those venues to store them. underlyings accepts several tokens, such as ETH and BTC. expiryStartDays and expiryDurationDays set the expiry window from now. maxDelta is the largest absolute delta kept. A full Derive or Paradex name stores that contract even outside those arguments. A Rysk token stores the at-the-money price, then quotes the two put strikes just below it and the two call strikes just above it for each expiry in the window. pruneBefore deletes snapshots older than a unix time or YYYY-MM-DD date. Does not sign.',
    parameters: {
      type: 'object',
      properties: {
        underlyings: {
          type: 'array',
          ...arrayItems,
          description: 'Tokens to store on the named venues in this run, such as ["ETH", "BTC"] or "ETH, BTC". The default venue is derive.',
        },
        venues: {
          type: 'array',
          ...arrayItems,
          description: 'Venues to store. Default derive. Pass rysk, paradex, or a list such as derive, rysk, paradex. A venue that is not named is not stored.',
        },
        derive: {
          type: 'array',
          ...arrayItems,
          description: 'Extra Derive tokens or instrument names, such as ETH or ETH-20261225-3000-C. A named contract is stored even outside the limits.',
        },
        rysk: {
          type: 'array',
          ...arrayItems,
          description: 'Extra Rysk tokens, or a contract with underlying, strike, expiry, and isPut. A token quotes the two puts just below the at-the-money price and the two calls just above it, size 1, for each expiry in the window. A contract quotes that strike. chainId defaults to 1. quantity defaults to 1.',
        },
        paradex: {
          type: 'array',
          ...arrayItems,
          description: 'Extra Paradex tokens or instrument names, such as BTC, ETH, or BTC-USD-1JAN27-30000-C. A named contract is stored even outside the limits.',
        },
        expiryStartDays: {
          type: 'number',
          description: 'Start of the expiry window, in days from now. Default 1. minDays is the same argument.',
        },
        expiryDurationDays: {
          type: 'number',
          description: 'Length of the expiry window, in days after expiryStartDays. Default 179, so the window runs through 180 days from now.',
        },
        maxDelta: {
          type: 'number',
          description: 'Largest absolute delta to keep on Derive. Default 0.95. A named contract is kept anyway.',
        },
        minDelta: {
          type: 'number',
          description: 'Smallest absolute delta to keep on Derive. Default 0.05. A named contract is kept anyway. A row with no delta is kept.',
        },
        minDays: {
          type: 'number',
          description: 'Same as expiryStartDays. Start of the expiry window, in days from now. Default 1.',
        },
        maxDays: {
          type: 'number',
          description: 'Farthest expiry, in days from now, used when expiryDurationDays is omitted. Default 180.',
        },
        pruneBefore: {
          type: 'string',
          description: 'Delete snapshots older than this unix time in seconds, or a UTC date YYYY-MM-DD. The cutoff itself stays. Runs before this capture is written, across every venue and underlying, and compacts the file when any row is removed.',
        },
        spreads: {
          type: 'array',
          ...arrayItems,
          description: 'Optional spread definitions. Each has name and legs. A leg has instrumentName, or type, strike, and expiry, plus size. Positive size is long. Optional venue and underlying limit which snapshot receives the spread.',
        },
        keygen: {
          type: 'string',
          description: 'KeyGen id whose Ethereum address is the Rysk taker. Omit it to use the preferred KeyGen. Required when a Rysk token or contract is stored.',
        },
      },
    },
    async execute(args) {
      const input = args ?? {}
      let taker = null
      let takerError = null
      if (needsRysk(input)) {
        try {
          if (input.keygen) {
            const resolved = await pi.keyGenEthereumAddress(input.keygen)
            taker = resolved?.address ?? null
          } else {
            taker = pi.preferredKeyGenAddress()
          }
        } catch (err) {
          takerError = err instanceof Error ? err.message : String(err)
        }
      }
      let rysk = null
      let ryskError = null
      if (needsRysk(input)) {
        try {
          rysk = await pi.importDefi('protocols/evm/rysk')
        } catch (err) {
          ryskError = err instanceof Error ? err.message : String(err)
        }
      }
      const ryskMissing = () => {
        throw new Error(ryskError || 'Rysk library did not load')
      }
      const store = sqliteStore(userFolderFromEntrypoint(import.meta.url))
      let paradexBook = null
      try {
        return await storeOptionsData({
          args: input,
          store,
          taker,
          takerError,
          buildSnapshot,
          buildSpreads,
          fetchDeriveExpiries,
          fetchDeriveTickers,
          fetchParadexTickers: async ({ currency }) => {
            if (!paradexBook) paradexBook = await fetchParadexOptionBook()
            return paradexTickersFor(paradexBook, currency)
          },
          fetchRyskInventory: (underlying) => (rysk ? rysk.ryskFetchInventorySummary({ underlying }) : ryskMissing()),
          fetchRyskAssets: (chainId) => (rysk ? rysk.ryskFetchAssetsSummary({ chainId }) : ryskMissing()),
          requestRyskQuote: (query) => (rysk ? rysk.ryskRequestQuote(query) : ryskMissing()),
        })
      } finally {
        store.close()
      }
    },
  })
}
