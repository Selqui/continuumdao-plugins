/*
 * The node user folder for the stdio server.
 * The database reader lives in quantlib. This module does not open the file itself.
 */

import { isAbsolute } from 'node:path'
export { openOptionsDatabase, optionsDatabaseFile as databaseFile } from '@continuumdao/quantlib'

export function userFolderFromEnv(env = process.env) {
  const folder = String(env.HOME || env.MPC_AUTH_USER_FOLDER || '').trim()
  if (!folder || !isAbsolute(folder)) {
    throw new Error('HOME must be the absolute node user folder.')
  }
  return folder
}
