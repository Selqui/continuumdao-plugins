import { basename, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Installed path is user_folder/plugins/fetch-ohlcv-candles/extension/index.js.
 * The user folder is the directory that contains plugins.
 */
export function userFolderFromEntrypoint(entrypointUrl) {
  const extensionDir = dirname(fileURLToPath(entrypointUrl))
  const pluginDir = dirname(extensionDir)
  const pluginsDir = dirname(pluginDir)
  const root = dirname(pluginsDir)
  if (
    basename(extensionDir) !== 'extension' ||
    basename(pluginDir) !== 'fetch-ohlcv-candles' ||
    basename(pluginsDir) !== 'plugins'
  ) {
    throw new Error('fetch-ohlcv-candles must be installed at plugins/fetch-ohlcv-candles/extension/index.js')
  }
  return root
}
