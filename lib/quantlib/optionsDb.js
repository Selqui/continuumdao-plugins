/*
 * Read-only view of the options snapshots written by options-data-storage.
 * The file is user_folder/data/databases/options.sqlite. This module does not create it.
 */

import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { isAbsolute, join, sep } from 'node:path'

const FILE_NAME = 'options.sqlite'

/** Absolute path of the options database. The file is not created. */
export function optionsDatabaseFile(userFolder) {
  const root = String(userFolder || '').trim()
  if (!isAbsolute(root)) throw new Error('user folder must be an absolute path')
  const file = join(root, 'data', 'databases', FILE_NAME)
  const prefix = root.endsWith(sep) ? root : root + sep
  if (!file.startsWith(prefix)) throw new Error('database path leaves the user folder')
  return file
}

/**
 * Open the options database for reading.
 * latest returns one snapshot document. history returns every snapshot in time order.
 * list returns venue, underlying, count, and latest time.
 */
export function openOptionsDatabase(userFolder) {
  const file = optionsDatabaseFile(userFolder)
  if (!existsSync(file)) throw new Error(`options database is missing at ${file}`)
  const db = new DatabaseSync(file, { readOnly: true })
  db.exec('PRAGMA query_only = ON')
  const newest = db.prepare(
    `SELECT document FROM option_snapshots
     WHERE venue = ? AND underlying = ?
     ORDER BY ts DESC, id DESC
     LIMIT 1`,
  )
  const asOf = db.prepare(
    `SELECT document FROM option_snapshots
     WHERE venue = ? AND underlying = ? AND ts <= ?
     ORDER BY ts DESC, id DESC
     LIMIT 1`,
  )
  const tape = db.prepare(
    `SELECT ts, document FROM option_snapshots
     WHERE venue = ? AND underlying = ?
     ORDER BY ts ASC, id ASC`,
  )
  const summary = db.prepare(
    `SELECT venue, underlying, COUNT(*) AS snapshots, MAX(ts) AS latest
     FROM option_snapshots
     GROUP BY venue, underlying
     ORDER BY venue, underlying`,
  )
  return {
    file,
    list() {
      return summary.all().map((row) => ({
        venue: row.venue,
        underlying: row.underlying,
        snapshots: Number(row.snapshots),
        latest: Number(row.latest),
      }))
    },
    latest(venue, underlying, at) {
      const book = String(venue ?? '').trim().toLowerCase()
      const name = String(underlying ?? '').trim().toUpperCase()
      const row = at == null ? newest.get(book, name) : asOf.get(book, name, Number(at))
      if (!row) return null
      return JSON.parse(row.document)
    },
    history(venue, underlying) {
      const book = String(venue ?? '').trim().toLowerCase()
      const name = String(underlying ?? '').trim().toUpperCase()
      return tape.all(book, name).map((row) => ({
        ts: Number(row.ts),
        document: JSON.parse(row.document),
      }))
    },
    close() {
      db.close()
    },
  }
}
