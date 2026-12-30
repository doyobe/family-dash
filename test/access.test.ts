import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { SignJWT, exportJWK, generateKeyPair } from 'jose'
import { loadConfig } from '../src/server/config.ts'
import { PASSWORD, hub } from './helpers.ts'

const TEAM = 'oak.cloudflareaccess.com'
const real = await generateKeyPair('RS256')
const forger = await generateKeyPair('RS256')
const publicKey = { ...(await exportJWK(real.publicKey)), kid: 'k1', alg: 'RS256' }

async function behindCloudflare(t: TestContext) {
  const h = await hub(t, undefined, undefined, { team: TEAM, audience: 'our-app' })
  h.google.accessKeys = [publicKey]
  const seconds = Math.floor(h.time.now.getTime() / 1000)
  const token = (email: string | null, { aud = 'our-app', iss = `https://${TEAM}`, exp = seconds + 3600, nbf = seconds, key = real.privateKey } = {}) =>
    new SignJWT({ type: 'app', ...(email && { email }) }).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setAudience([aud]).setIssuer(iss).setIssuedAt(nbf).setNotBefore(nbf).setExpirationTime(exp).sign(key)
  const headers = (jwt?: string) => ({ 'x-family-dash': '1', 'cf-ray': 'abc', ...(jwt && { 'cf-access-jwt-assertion': jwt }) })
  /** A device whose requests arrive through Cloudflare. Its login can be swapped for someone else's. */
  const phone = (jwt: string) => {
    const call = h.device()
    const phone = { jwt, call: (method: Parameters<typeof call>[0], url: string, body?: object) => call(method, url, body, headers(phone.jwt)), auth: async () => (await phone.call('GET', '/api/auth')).body }
    return phone
  }
  return { ...h, token, headers, phone, seconds }
}

test('only a genuine, current Cloudflare login for this app is believed', async (t) => {
  const { token, headers, device, adult, me, seconds, app } = await behindCloudflare(t)
  await adult('PATCH', `/api/members/${me}`, { email: 'alex@example.com' })
  const bad = {
    missing: undefined, nonsense: 'a.b.c',
    forged: await token('alex@example.com', { key: forger.privateKey }),
    'another app': await token('alex@example.com', { aud: 'other' }),
    'another team': await token('alex@example.com', { iss: 'https://evil.cloudflareaccess.com' }),
    expired: await token('alex@example.com', { exp: seconds - 120 }),
    'not yet valid': await token('alex@example.com', { nbf: seconds + 600 }),
    unsigned: `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ email: 'alex@example.com', aud: ['our-app'], iss: `https://${TEAM}`, exp: seconds + 3600 })).toString('base64url')}.`,
  }
  for (const [name, jwt] of Object.entries(bad)) {
    const res = await device()('GET', '/api/auth', undefined, headers(jwt))
    assert.equal(res.status, 503, name)
    assert.equal(res.headers['set-cookie'], undefined)
    assert.equal((await device()('POST', '/api/auth/login', { password: PASSWORD }, headers(jwt))).status, 503, `${name}: no way round with the password`)
  }
  const good = await app.inject({ url: '/api/auth', headers: headers(await token('Alex@Example.com', { nbf: seconds + 30 })) })
  assert.equal(good.json().me.name, 'Alex', 'a slightly slow server clock is forgiven')
  assert.equal(good.cookies[0]!.secure, true)
  assert.equal(good.headers['x-family-dash'], '1')

  // Not through Cloudflare: a header alone gains nothing, and the household password still works.
  assert.equal((await device()('GET', '/api/auth')).body.state, 'login')
  assert.equal((await adult('GET', '/api/auth')).body.me.name, 'Alex')
})

test('a known email opens its own profile, and an unknown one still needs a PIN', async (t) => {
  const { token, phone, adult, me, as } = await behindCloudflare(t)
  const child = await as('child')
  assert.equal((await adult('PATCH', `/api/members/${me}`, { email: 'nope' })).status, 400)
  assert.equal((await adult('PATCH', `/api/members/${me}`, { email: ' Alex@Example.com ' })).status, 200)
  assert.equal((await adult('PATCH', `/api/members/${child.id}`, { email: 'alex@example.com' })).status, 400, 'one profile each')
  assert.equal((await adult('GET', '/api/members')).body.find((m: any) => m.id === me).email, 'alex@example.com')
  assert.ok(!(await child.call('GET', '/api/members')).text.includes('example.com'), 'emails are for adults only')

  const alex = phone(await token('alex@example.com'))
  assert.equal((await alex.auth()).me.name, 'Alex')
  assert.equal((await alex.call('GET', '/api/medicines')).status, 200)
  await alex.auth()
  assert.equal((await adult('GET', '/api/devices')).body.filter((d: any) => d.memberId === me).length, 2, 'one session, not one for each visit')

  const guest = phone(await token('gran@example.com'))
  assert.equal((await guest.auth()).state, 'profile')
  assert.ok(!JSON.stringify(await guest.auth()).includes('example.com'))
  assert.equal((await guest.call('GET', '/api/today')).status, 403)
  assert.equal((await guest.call('POST', '/api/auth/profile', { memberId: me, pin: '0000' })).status, 403)

  // A service token names nobody.
  assert.equal((await phone(await token(null)).auth()).state, 'login')

  // The device changes hands, or the email moves.
  alex.jwt = await token('gran@example.com')
  assert.equal((await alex.call('GET', '/api/medicines')).status, 401)
  assert.equal((await alex.auth()).state, 'profile')
  const second = phone(await token('alex@example.com'))
  assert.equal((await second.auth()).state, 'ready')
  await adult('PATCH', `/api/members/${me}`, { email: null })
  assert.equal((await second.auth()).state, 'profile')
})

test('signing out lasts, whoever does it', async (t) => {
  const { token, phone, adult, me } = await behindCloudflare(t)
  await adult('PATCH', `/api/members/${me}`, { email: 'alex@example.com' })
  const lost = phone(await token('alex@example.com'))
  await lost.auth()
  const seen = async () => (await adult('GET', '/api/devices')).body.filter((d: any) => !d.current)
  const [{ id }] = await seen()
  assert.equal((await adult('DELETE', `/api/devices/${id}`)).status, 200)
  assert.deepEqual(await seen(), [])
  assert.equal((await adult('DELETE', `/api/devices/${id}`)).status, 404)
  assert.equal((await adult('PATCH', `/api/devices/${id}`, { display: { textSize: 'large', dim: null } })).status, 404)
  assert.equal((await lost.auth()).state, 'login', 'Cloudflare still vouches for it, but the hub was told no')
  assert.equal((await lost.call('GET', '/api/today')).status, 401)
  await lost.call('POST', '/api/auth/login', { password: PASSWORD })
  assert.equal((await lost.auth()).state, 'profile')

  const other = phone(await token('alex@example.com'))
  await other.auth()
  await adult('POST', '/api/auth/password', { current: PASSWORD, password: 'another long password' })
  assert.equal((await other.auth()).state, 'login')

  const own = phone(await token('alex@example.com'))
  await own.auth()
  assert.deepEqual((await own.call('POST', '/api/auth/logout')).body, { next: '/cdn-cgi/access/logout' })
  assert.deepEqual((await adult('POST', '/api/auth/logout')).body, { next: null })
})

test('a wall display stays one when someone renews its Cloudflare login', async (t) => {
  const { token, phone, adult, me } = await behindCloudflare(t)
  await adult('PATCH', `/api/members/${me}`, { email: 'alex@example.com' })
  const wall = phone(await token('kitchen@example.com'))
  await wall.auth()
  const { id } = (await adult('GET', '/api/devices')).body.find((d: any) => !d.current)
  await adult('PATCH', `/api/devices/${id}`, { display: { textSize: 'large', dim: null } })
  assert.equal((await wall.auth()).me.role, 'display')
  await wall.call('POST', '/api/auth/profile', { memberId: me, pin: '1234' })
  wall.jwt = await token('alex@example.com')
  assert.equal((await wall.auth()).me.role, 'display')
})

test('a Shortcut with its own key gets past without a login, and nothing else does', async (t) => {
  const { adult, me, app } = await behindCloudflare(t)
  const key = (await adult('POST', '/api/tokens', { label: 'Phone', memberId: me })).body.token
  const send = (url: string, authorization: string) => app.inject({ method: 'POST', url, payload: { type: 'shopping', text: 'milk' }, headers: { 'cf-ray': 'abc', 'x-family-dash': '1', authorization } })
  assert.equal((await send('/api/capture', `Bearer ${key}`)).statusCode, 200)
  assert.equal((await send('/api/capture', 'Bearer fd_wrong')).statusCode, 401)
  assert.equal((await send('/api/shopping', `Bearer ${key}`)).statusCode, 503)
})

test('Cloudflare settings come as a pair, in any sensible form', (t) => {
  const DATA_DIR = mkdtempSync(join(tmpdir(), 'family-dash-'))
  t.after(() => rmSync(DATA_DIR, { recursive: true }))
  const access = (env: object) => loadConfig({ DATA_DIR, ...env }).access
  assert.equal(access({}), null)
  for (const team of ['oak', 'https://oak.cloudflareaccess.com/', 'OAK.cloudflareaccess.com']) assert.deepEqual(access({ CF_ACCESS_TEAM: team, CF_ACCESS_AUD: ' x ' }), { team: TEAM, audience: 'x' })
  assert.throws(() => access({ CF_ACCESS_TEAM: 'oak' }), /both/)
})
