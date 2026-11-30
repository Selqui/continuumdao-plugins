/*
 * JSONL store. The caller chooses the directory.
 * One file per venue and underlying. Each line is one snapshot document.
 */

import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { selectDocuments } from './store.js'

function safeName(value) {
  return String(value ?? 'unknown').replace(/[^A-Za-z0-9._-]/g, '_')
}

function fileFor(dir, venue, underlying) {
  return join(dir, safeName(venue), `${safeName(underlying)}.jsonl`)
}

export function jsonlStore(dir) {
  return {
    async append(document) {
      const venue = document.venue ?? 'derive'
      const file = fileFor(dir, venue, document.underlying)
      await mkdir(join(dir, safeName(venue)), { recursive: true })
      await appendFile(file, `${JSON.stringify(document)}\n`)
    },
    async load(query = {}) {
      if (!query.venue || !query.underlying) {
        throw new Error('load requires venue and underlying.')
      }
      const file = fileFor(dir, query.venue, query.underlying)
      let text = ''
      try {
        text = await readFile(file, 'utf8')
      } catch (err) {
        if (err && err.code === 'ENOENT') return []
        throw err
      }
      const docs = text.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line))
      return selectDocuments(docs, query)
    },
  }
}
