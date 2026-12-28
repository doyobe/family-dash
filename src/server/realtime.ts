import type { ServerResponse } from 'node:http'
import type { Topic } from '../shared/types.ts'

/** Tells every connected screen which data area changed. Messages carry no household data. */
export class Hub {
  #clients = new Map<ServerResponse, string>()
  #heartbeat = setInterval(() => this.#send(': ping\n\n'), 25_000).unref()

  add(res: ServerResponse, sessionId: string): void {
    this.#clients.set(res, sessionId)
    res.on('close', () => this.#clients.delete(res))
    res.write('retry: 2000\n\n')
  }
  publish(topic: Topic): void { this.#send(`data: ${topic}\n\n`) }
  /** Cuts the stream so the device reconnects and has its access checked again. */
  drop(sessionId?: string): void {
    for (const [res, id] of this.#clients) if (!sessionId || id === sessionId) res.end()
  }
  close(): void { clearInterval(this.#heartbeat); this.drop() }
  #send(text: string): void { for (const res of this.#clients.keys()) res.write(text) }
}
