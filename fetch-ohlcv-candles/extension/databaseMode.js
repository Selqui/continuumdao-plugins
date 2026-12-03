import { chmodSync, chownSync, mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const DIR_MODE = 0o2770
const FILE_MODE = 0o660
const FILE_NAMES = ['ohlcv.sqlite', 'ohlcv.sqlite-journal', 'ohlcv.sqlite-wal', 'ohlcv.sqlite-shm']

/**
 * The plugin process creates the database. The node app runs as `nextjs` and
 * reaches this tree through the host group, the same way it reaches data/derive.
 * SQLite creates files as 0644, so the mode has to be set after the file exists.
 * The directory is setgid and group-writable so that process can create the journal.
 */
export function shareOhlcvDatabase(root) {
  const folder = String(root ?? '').trim()
  if (!folder) throw new Error('user folder is required to share ohlcv.sqlite')
  const dir = join(folder, 'data', 'databases')
  mkdirSync(dir, { recursive: true })
  const group = databaseGroup(folder)
  if (group != null) chownSync(dir, -1, group)
  chmodSync(dir, DIR_MODE)
  const files = []
  for (const name of FILE_NAMES) {
    const file = join(dir, name)
    if (!exists(file)) continue
    if (group != null) chownSync(file, -1, group)
    chmodSync(file, FILE_MODE)
    files.push(name)
  }
  return { directory: '2770', file: '660', group, files }
}

function databaseGroup(root) {
  for (const path of [join(root, 'data'), root]) {
    if (!exists(path)) continue
    const group = statSync(path).gid
    if (group !== 0) return group
  }
  return null
}

function exists(path) {
  try {
    statSync(path)
    return true
  } catch (err) {
    if (err && err.code === 'ENOENT') return false
    throw err
  }
}
