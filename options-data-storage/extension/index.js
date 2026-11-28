import { buildSnapshot, buildSpreads } from '@continuumdao/quantlib'
import { ryskQuoteRequested, storeOptionsData } from './capture.js'
import { sqliteStore } from './sqliteStore.js'
import { userFolderFromEntrypoint } from './userFolder.js'

export default async function plugin(pi) {
  const derive = await pi.importDefi('protocols/evm/derive')
  const rysk = await pi.importDefi('protocols/evm/rysk')

  pi.registerTool({
    name: 'store_options_data',
    description: 'Store option snapshots for the named venues in one run. The default venue is Derive. Name rysk, or derive and rysk, to store those venues. underlyings accepts several tokens, such as ETH and BTC. expiryStartDays and expiryDurationDays set the expiry window from now. maxDelta is the largest absolute delta kept. A full Derive name stores that contract even outside those arguments. A Rysk strike and expiry also requests one taker quote. pruneBefore deletes snapshots older than a unix time or YYYY-MM-DD date. Does not sign.',
    parameters: {
      type: 'object',
      properties: {
        underlyings: {
          type: 'array',
          description: 'Tokens to store on the named venues in this run, such as ["ETH", "BTC"] or "ETH, BTC". The default venue is derive.',
        },
        venues: {
          type: 'array',
          description: 'Venues to store. Default derive. Pass rysk, or derive and rysk. A venue that is not named is not stored.',
        },
        derive: {
          type: 'array',
          description: 'Extra Derive tokens or instrument names, such as ETH or ETH-20261225-3000-C. A named contract is stored even outside the limits.',
        },
        rysk: {
          type: 'array',
          description: 'Extra Rysk tokens, or a contract with underlying, strike, expiry, and isPut. A token stores inventory and does not request quotes. A contract requests one taker quote. chainId defaults to 1. quantity defaults to 1.',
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
          description: 'Optional spread definitions. Each has name and legs. A leg has instrumentName, or type, strike, and expiry, plus size. Positive size is long. Optional venue and underlying limit which snapshot receives the spread.',
        },
        keygen: {
          type: 'string',
          description: 'KeyGen id whose Ethereum address is the Rysk taker. Omit it to use the preferred KeyGen. Required only when rysk contracts are named.',
        },
      },
    },
    async execute(args) {
      const input = args ?? {}
      const ryskRows = Array.isArray(input.rysk) ? input.rysk : input.rysk == null ? [] : [input.rysk]
      let taker = null
      let takerError = null
      if (ryskQuoteRequested(ryskRows)) {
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
      const store = sqliteStore(userFolderFromEntrypoint(import.meta.url))
      try {
        return await storeOptionsData({
          args: input,
          store,
          taker,
          takerError,
          buildSnapshot,
          buildSpreads,
          fetchDeriveExpiries: (query) => derive.deriveFetchOptionChainSummary(query),
          fetchDeriveTickers: (query) => derive.deriveFetchTickersSummary(query),
          fetchRyskInventory: (underlying) => rysk.ryskFetchInventorySummary({ underlying }),
          fetchRyskAssets: (chainId) => rysk.ryskFetchAssetsSummary({ chainId }),
          requestRyskQuote: (query) => rysk.ryskRequestQuote(query),
        })
      } finally {
        store.close()
      }
    },
  })
}
