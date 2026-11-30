/*
 * Read-only options.sqlite and the plugin position file.
 * The database is created by options-data-storage. This module does not create it.
 */

import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { optionsDatabaseFile } from '@continuumdao/quantlib'

export function userFolderFromEntrypoint(entrypointUrl) {
  const extensionDir = dirname(fileURLToPath(entrypointUrl))
  const pluginDir = dirname(extensionDir)
  const pluginsDir = dirname(pluginDir)
  if (basename(extensionDir) !== 'extension' || basename(pluginsDir) !== 'plugins') return null
  return dirname(pluginsDir)
}

export function positionStateFile(entrypointUrl) {
  return join(dirname(dirname(fileURLToPath(entrypointUrl))), '.position-state.json')
}

export function readSnapshots(userFolder, underlying) {
  if (!userFolder) return null
  let file
  try {
    file = optionsDatabaseFile(userFolder)
  } catch {
    return null
  }
  if (!existsSync(file)) return null
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const rows = db.prepare(
      `SELECT document FROM option_snapshots
       WHERE venue = ? AND underlying = ?
       ORDER BY ts ASC, id ASC`,
    ).all('derive', String(underlying || '').trim().toUpperCase())
    return rows.map((row) => JSON.parse(row.document))
  } finally {
    db.close()
  }
}

export async function readPositionState(file) {
  try {
    const text = await readFile(file, 'utf8')
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export async function writePositionState(file, state) {
  await writeFile(file, `${JSON.stringify(state, null, 2)}\n`)
}
