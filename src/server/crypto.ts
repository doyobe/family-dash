import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

const SCRYPT = { N: 2 ** 16, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }
const derive = (secret: string, salt: Buffer) => new Promise<Buffer>((ok, fail) =>
  scrypt(secret.normalize('NFKC'), salt, 32, SCRYPT, (err, key) => (err ? fail(err) : ok(key))))

export async function hashSecret(secret: string): Promise<string> {
  const salt = randomBytes(16)
  return `${salt.toString('base64')}:${(await derive(secret, salt)).toString('base64')}`
}

export async function verifySecret(secret: string, stored: string): Promise<boolean> {
  const [salt, key] = stored.split(':').map((s) => Buffer.from(s, 'base64'))
  return timingSafeEqual(await derive(secret, salt!), key!)
}

/** For long random tokens only, where a fast hash is enough. */
export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')
export const randomToken = () => randomBytes(32).toString('base64url')

export function encrypt(text: string, key: Buffer): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')
}

export function decrypt(sealed: string, key: Buffer): string {
  const data = Buffer.from(sealed, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12), { authTagLength: 16 })
  decipher.setAuthTag(data.subarray(12, 28))
  return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8')
}
