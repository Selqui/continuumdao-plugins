import { basename, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Installed path is user_folder/plugins/options-mm-derive/extension/index.js. */
export function userFolderFromEntrypoint(entrypointUrl) {
  const extensionDir = dirname(fileURLToPath(entrypointUrl))
  const pluginDir = dirname(extensionDir)
  const pluginsDir = dirname(pluginDir)
  const root = dirname(pluginsDir)
  if (basename(extensionDir) !== 'extension' || basename(pluginDir) !== 'options-mm-derive' || basename(pluginsDir) !== 'plugins') {
    return ''
  }
  return root
}
