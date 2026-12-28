import { lookup as dnsLookup } from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import { BlockList, type LookupFunction, isIP } from 'node:net'
import { HttpError } from './context.ts'

const MAX_BYTES = 3 * 1024 * 1024

// Only the public internet. Otherwise a link could make the hub read the router, or anything else on the home network.
const PRIVATE = new BlockList()
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) PRIVATE.addSubnet(net, bits, 'ipv4')
const PUBLIC6 = new BlockList()
PUBLIC6.addSubnet('2000::', 3, 'ipv6')
// Ranges inside 2000::/3 that wrap or stand in for other addresses.
const WRAPPED6 = new BlockList()
WRAPPED6.addSubnet('2001::', 23, 'ipv6')
WRAPPED6.addSubnet('2001:db8::', 32, 'ipv6')
WRAPPED6.addSubnet('2002::', 16, 'ipv6')

export function isPublic(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return !PRIVATE.check(address, 'ipv4')
  return family === 6 && PUBLIC6.check(address, 'ipv6') && !WRAPPED6.check(address, 'ipv6')
}

const refuse = () => new HttpError(400, 'That address is not a public web page')

/** Checks the very address being connected to, so a name cannot change its answer after the check. */
const lookup: LookupFunction = (host, options, done) => dnsLookup(host, { ...options, all: true }, (error, found) => {
  if (error) return done(error, '', 4)
  if (!found.length || !found.every((a) => isPublic(a.address))) return done(refuse(), '', 4)
  if (options.all) return done(null, found)
  done(null, found[0]!.address, found[0]!.family)
})

/** Fetches a public web page for the recipe importer. */
export async function fetchPage(address: string, hops = 0): Promise<string> {
  const url = new globalThis.URL(address)
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (!/^https?:$/.test(url.protocol) || url.port || url.username || (isIP(host) && !isPublic(host))) throw refuse()
  const result = await new Promise<{ next: string } | { html: string }>((ok, fail) => {
    const failed = (error: Error) => fail(error instanceof HttpError ? error : new HttpError(502, 'That page could not be opened. Paste the recipe text instead.'))
    const req = (url.protocol === 'https:' ? https : http).get(url, {
      lookup, signal: AbortSignal.timeout(15_000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; recipe-importer)', accept: 'text/html' },
    }, (res) => {
      const status = res.statusCode ?? 0
      if (status >= 300 && status < 400 && res.headers.location) {
        res.destroy()
        try { return ok({ next: new globalThis.URL(res.headers.location, url).href }) } catch { return fail(refuse()) }
      }
      if (status !== 200 || !/^(text\/html|application\/xhtml)/.test(res.headers['content-type'] ?? '')) { res.destroy(); return failed(new Error('not a page')) }
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (c: Buffer) => { size += c.length; if (size > MAX_BYTES) res.destroy(new Error('too big')); else chunks.push(c) })
      res.on('end', () => ok({ html: Buffer.concat(chunks).toString('utf8') }))
      res.on('error', failed)
    })
    req.on('error', failed)
  })
  if ('html' in result) return result.html
  if (hops >= 4) throw new HttpError(502, 'That page could not be opened. Paste the recipe text instead.')
  return fetchPage(result.next, hops + 1)
}

/** The recipe data most cooking sites embed for search engines if there is any, otherwise the page's words. */
export function readableText(html: string): string {
  for (const [, body] of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const queue: any[] = [JSON.parse(body!)]
      for (const node of queue) {
        if (!node || typeof node !== 'object') continue
        if (Array.isArray(node)) { queue.push(...node); continue }
        if ([node['@type']].flat().includes('Recipe')) {
          const { name, recipeYield, totalTime, recipeIngredient, recipeInstructions } = node
          return JSON.stringify({ name, recipeYield, totalTime, recipeIngredient, recipeInstructions }).slice(0, 40_000)
        }
        if (node['@graph']) queue.push(node['@graph'])
      }
    } catch { /* badly made data: use the words instead */ }
  }
  return html.replace(/<(script|style|noscript|svg|nav|footer)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|li|h\d|div|tr)>|<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim().slice(0, 40_000)
}
