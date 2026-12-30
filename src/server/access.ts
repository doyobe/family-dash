import type { FastifyRequest } from 'fastify'
import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose'
import type { Config } from './config.ts'
import { HttpError } from './context.ts'

/** Someone Cloudflare Access has signed in. There is no email when a service token was used. */
export interface Identity { email: string | null }

/** Cloudflare adds these to everything it passes on, and a visitor cannot take them off. */
export const viaCloudflare = (req: FastifyRequest) =>
  ['cf-ray', 'cf-connecting-ip', 'cf-access-jwt-assertion'].some((name) => req.headers[name] !== undefined)

/**
 * Checks the signed note Cloudflare Access attaches to each request. Anyone could send such a header,
 * so only the signature counts, along with it being for this application and still in date.
 */
export function accessChecker(config: NonNullable<Config['access']>, now: () => Date, fetcher: typeof fetch) {
  const issuer = `https://${config.team}`
  const keys = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`), { [customFetch]: fetcher })
  return async (req: FastifyRequest): Promise<Identity> => {
    const token = req.headers['cf-access-jwt-assertion']
    try {
      if (typeof token !== 'string') throw new Error('No Access token. Is there an Access application for this address?')
      const { payload } = await jwtVerify(token, keys, { issuer, audience: config.audience, algorithms: ['RS256'], requiredClaims: ['exp'], currentDate: now(), clockTolerance: 60 })
      return { email: typeof payload.email === 'string' && payload.email ? payload.email.toLowerCase() : null }
    } catch (error) {
      req.log.warn(`Cloudflare sign-in refused: ${(error as Error).message}`)
      // Not a 401 or 403: devices keep unsent changes on this answer, as it is usually a setting that needs putting right.
      throw new HttpError(503, 'The hub could not confirm your Cloudflare sign-in. The server log says why.')
    }
  }
}
