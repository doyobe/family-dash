import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join, resolve } from 'node:path'

export interface Config {
  host: string; port: number; dataDir: string; publicUrl: string
  google: { clientId: string; clientSecret: string; redirectUri: string } | null
  gemini: { apiKey: string; model: string } | null
  /** Cloudflare Access, when it does the signing in. The team is its domain, such as example.cloudflareaccess.com. */
  access: { team: string; audience: string } | null
  /** Address or range of the HTTPS proxy, the only peer whose X-Forwarded headers are believed. */
  trustProxy: string
  /** Encrypts Google tokens at rest. */
  secretKey: Buffer
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = resolve(env.DATA_DIR || './data')
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const port = Number(env.PORT || 3000)
  const publicUrl = (env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/+$/, '')
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret } = env
  const team = (env.CF_ACCESS_TEAM ?? '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase()
  const audience = (env.CF_ACCESS_AUD ?? '').trim()
  if (!team !== !audience) throw new Error('Set both CF_ACCESS_TEAM and CF_ACCESS_AUD, or neither')
  return {
    host: env.HOST || '127.0.0.1', port, dataDir, publicUrl, trustProxy: env.TRUST_PROXY || 'loopback',
    google: clientId && clientSecret ? { clientId, clientSecret, redirectUri: `${publicUrl}/api/google/callback` } : null,
    gemini: env.GEMINI_API_KEY ? { apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL || 'gemini-3.8-flash' } : null,
    access: team ? { team: team.includes('.') ? team : `${team}.cloudflareaccess.com`, audience } : null,
    secretKey: loadKey(join(dataDir, 'secret.key')),
  }
}

// Kept beside the database but outside the backups, so a leaked backup does not expose Google access.
function loadKey(path: string): Buffer {
  if (!existsSync(path)) writeFileSync(path, randomBytes(32).toString('hex'), { mode: 0o600 })
  const key = Buffer.from(readFileSync(path, 'utf8').trim(), 'hex')
  if (key.length !== 32) throw new Error(`${path} is damaged: expected 64 hex characters`)
  return key
}
