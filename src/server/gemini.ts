import { z } from 'zod'
import type { Config } from './config.ts'
import { HttpError } from './context.ts'

const URL = 'https://generativelanguage.googleapis.com/v1beta/interactions'

export type Part = { type: 'text'; text: string } | { type: 'image'; data: string; mime_type: string }

/** Asks Gemini a question and gets back data in exactly the shape of `schema`, or a readable error. */
export class Gemini {
  readonly model: string
  readonly #key: string
  readonly #fetch: typeof fetch
  constructor(config: NonNullable<Config['gemini']>, fetcher: typeof fetch) { this.model = config.model; this.#key = config.apiKey; this.#fetch = fetcher }

  async ask<T>(schema: z.ZodType<T>, instructions: string, input: Part[]): Promise<T> {
    const { $schema: _, ...shape } = z.toJSONSchema(schema)
    let res: Response
    try {
      res = await this.#fetch(URL, {
        method: 'POST', signal: AbortSignal.timeout(90_000),
        headers: { 'content-type': 'application/json', 'x-goog-api-key': this.#key, 'api-revision': '2026-05-20' },
        body: JSON.stringify({
          // Not kept by Google for later turns, because we never have any.
          model: this.model, store: false, system_instruction: instructions, input,
          generation_config: { thinking_level: 'low', max_output_tokens: 16_000 },
          response_format: { type: 'text', mime_type: 'application/json', schema: shape },
        }),
      })
    } catch {
      throw new HttpError(502, 'Gemini did not answer. Try again in a moment.')
    }
    const data: any = await res.json().catch(() => ({}))
    if (!res.ok) throw new HttpError(502, explain(res.status, data.error?.message))
    if (data.status === 'incomplete') throw new HttpError(502, 'Gemini ran out of room. Ask for fewer meals at once.')
    const text = (data.steps ?? []).filter((s: any) => s.type === 'model_output').flatMap((s: any) => s.content ?? [])
      .filter((c: any) => c.type === 'text').map((c: any) => c.text).join('')
    try {
      return schema.parse(JSON.parse(text))
    } catch {
      throw new HttpError(502, 'Gemini’s answer could not be used. Try again, or word it differently.')
    }
  }
}

function explain(status: number, detail?: string): string {
  if (status === 401 || status === 403) return 'Google did not accept the Gemini key. Check GEMINI_API_KEY on the server.'
  if (status === 402) return 'Google needs billing set up for this Gemini key.'
  if (status === 404) return 'That Gemini model is not available. Check GEMINI_MODEL on the server.'
  if (status === 429) return 'The Gemini limit has been reached for now. Try again later.'
  if (status >= 500) return 'Gemini is busy. Try again in a moment.'
  return `Gemini said: ${detail ?? status}`
}
