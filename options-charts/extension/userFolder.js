import { existsSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Installed path is user_folder/plugins/options-charts/extension/index.js.
 * The user folder is the directory that contains plugins.
 */
export function userFolderFromEntrypoint(entrypointUrl) {
  const extensionDir = dirname(fileURLToPath(entrypointUrl))
  const pluginDir = dirname(extensionDir)
  const pluginsDir = dirname(pluginDir)
  const root = dirname(pluginsDir)
  if (basename(extensionDir) !== 'extension' || basename(pluginDir) !== 'options-charts' || basename(pluginsDir) !== 'plugins') {
    throw new Error('options-charts must be installed at plugins/options-charts/extension/index.js')
  }
  return root
}

export function optionsDatabaseReady(userFolder) {
  return existsSync(`${userFolder}/data/databases/options.sqlite`)
}
