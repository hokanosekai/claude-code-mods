// openspaced: `openspaced` runs the daemon, `openspaced pair` prints the pairing link.
import { join } from 'node:path'

import { startServer } from './server'
import { configDir, ensureToken } from './token'

const port = Number(process.env.OPENSPACE_PORT ?? 7477)
const token = ensureToken(configDir())

if (process.argv[2] === 'pair') {
  console.log(`http://127.0.0.1:${port}/pair?t=${token}`)
  process.exit(0)
}

const publicDir = process.env.OPENSPACE_PUBLIC ?? join(import.meta.dir, '..', 'dist')
startServer({ port, token, publicDir })
console.log(`openspaced listening on http://127.0.0.1:${port} (run "openspaced pair" for the page link)`)
