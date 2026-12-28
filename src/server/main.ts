import { randomInt } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'

if (existsSync('.env')) process.loadEnvFile('.env')
process.umask(0o077)

const config = loadConfig()
// Without this, whoever reached a new hub first could claim it.
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const setupCode = Array.from({ length: 10 }, () => LETTERS[randomInt(LETTERS.length)]).join('')

const { app, db, start } = await createApp({ config, setupCode, log: true })
start()
await app.listen({ host: config.host, port: config.port })
if (db.setting('passwordHash') === null) {
  console.log(`\n  Family Dash is ready to set up at ${config.publicUrl}\n  Setup code: ${setupCode}\n`)
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void app.close().then(() => process.exit(0)))
