import { readSourcesYaml, runOhlcvSync } from './sync.js'
import { userFolderFromEntrypoint } from './userFolder.js'

export default async function plugin(pi) {
  pi.registerTool({
    name: 'fetch_ohlcv_candles',
    description:
      'Fetch configured OHLCV candles into user_folder/data/databases/ohlcv.sqlite. Reads skills/fetch-ohlcv-candles/ohlcv-sources.yaml. Refreshes each series through now, then fills one venue-sized slice of the oldest gap that is still inside that source limit. A failed fetch is listed under failures and the other sources still run. Returns the gaps still waiting. Does not sign.',
    parameters: { type: 'object', properties: {} },
    async execute() {
      if (!(process.env.MPC_AUTH_USER_FOLDER ?? '').trim()) {
        process.env.MPC_AUTH_USER_FOLDER = userFolderFromEntrypoint(import.meta.url)
      }
      const hl = await pi.importDefi('protocols/evm/hyperliquid')
      const derive = await pi.importDefi('protocols/evm/derive')
      const paradex = await pi.importDefi('protocols/evm/paradex')
      const arcus = await pi.importDefi('protocols/evm/arcus')
      const gmx = await pi.importDefi('protocols/evm/gmx')
      const uniswap = await pi.importDefi('protocols/evm/uniswap-v4')
      return runOhlcvSync({
        hl,
        derive,
        paradex,
        arcus,
        gmx,
        uniswap,
        yamlText: readSourcesYaml(import.meta.url),
        userFolder: process.env.MPC_AUTH_USER_FOLDER,
      })
    },
  })
}
