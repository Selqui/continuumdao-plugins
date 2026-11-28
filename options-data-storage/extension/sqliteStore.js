import { mkdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { isAbsolute, join, sep } from 'node:path'

const FILE_NAME = 'options.sqlite'

export function databaseFile(userFolder) {
  const root = String(userFolder || '')
  if (!isAbsolute(root)) throw new Error('user folder must be an absolute path')
  const dir = join(root, 'data', 'databases')
  const file = join(dir, FILE_NAME)
  const prefix = root.endsWith(sep) ? root : root + sep
  if (!file.startsWith(prefix)) throw new Error('database path leaves the user folder')
  return { dir, file }
}

/**
 * SQLite file at user_folder/data/databases/options.sqlite.
 * The directory and file are created when they are missing.
 * append and load match the quantlib store contract.
 */
export function sqliteStore(userFolder) {
  const { dir, file } = databaseFile(userFolder)
  mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE IF NOT EXISTS option_snapshots (
    id INTEGER PRIMARY KEY,
    ts INTEGER NOT NULL,
    venue TEXT NOT NULL,
    underlying TEXT NOT NULL,
    document TEXT NOT NULL
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS option_snapshots_lookup ON option_snapshots (venue, underlying, ts)')
  const insert = db.prepare(
    'INSERT INTO option_snapshots (ts, venue, underlying, document) VALUES (?, ?, ?, ?)',
  )
  const select = db.prepare(
    `SELECT document FROM option_snapshots
     WHERE venue = ? AND underlying = ? AND ts >= ? AND ts <= ?
     ORDER BY ts ASC, id ASC`,
  )
  const deleteOlder = db.prepare('DELETE FROM option_snapshots WHERE ts < ?')
  return {
    file,
    async append(document) {
      const venue = String(document?.venue ?? '').trim().toLowerCase()
      const underlying = String(document?.underlying ?? '').trim().toUpperCase()
      const ts = Number(document?.ts)
      if (!venue || !underlying || !Number.isFinite(ts)) {
        throw new Error('a snapshot needs ts, venue, and underlying')
      }
      insert.run(ts, venue, underlying, JSON.stringify(document))
    },
    async load(query = {}) {
      const venue = String(query.venue ?? '').trim().toLowerCase()
      const underlying = String(query.underlying ?? '').trim().toUpperCase()
      if (!venue || !underlying) throw new Error('load requires venue and underlying')
      const from = query.from == null ? 0 : Number(query.from)
      const to = query.to == null ? Number.MAX_SAFE_INTEGER : Number(query.to)
      return select.all(venue, underlying, from, to).map((row) => JSON.parse(row.document))
    },
    async prune(beforeSec) {
      const cutoff = Number(beforeSec)
      if (!Number.isFinite(cutoff) || cutoff < 0) {
        throw new Error('pruneBefore must be a unix time in seconds or a YYYY-MM-DD date')
      }
      const pruned = Number(deleteOlder.run(cutoff).changes ?? 0)
      if (pruned > 0) db.exec('VACUUM')
      return pruned
    },
    close() {
      db.close()
    },
  }
}
