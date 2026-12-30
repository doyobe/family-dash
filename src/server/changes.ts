import { z } from 'zod'
import { DISPLAY } from '../shared/types.ts'
import { type Ctx, HttpError, type Session } from './context.ts'

declare module 'fastify' {
  interface FastifyRequest { changeId: string | null }
}

const userOf = (session: Session) => session.memberId ?? (session.role === 'display' ? DISPLAY.id : null)
const KEEP = 120 * 86_400_000

/**
 * Devices keep changes made while they were out of reach and send them later, possibly more than once if an
 * answer never arrived. Each carries its own id, so a repeat gets the first answer back instead of being applied again.
 */
export function registerChanges({ app, db, now }: Ctx): void {
  const working = new Set<string>()
  app.decorateRequest('changeId', null)

  app.addHook('preHandler', async (req, reply) => {
    const header = req.headers['x-change-id']
    if (header === undefined || req.method === 'GET' || !req.session) return
    const id = z.uuid().parse(header)
    // The profile was switched after this change was made. It waits on the device for its owner.
    if (req.headers['x-change-by'] !== userOf(req.session)) throw new HttpError(401, 'This change belongs to another profile')
    const done = db.get('SELECT reply FROM changes WHERE id = ? AND member_id = ?', id, userOf(req.session))
    if (done) return reply.type('application/json').send(done.reply)
    if (working.has(id)) throw new HttpError(425, 'Still saving this. Try again in a moment.')
    working.add(id)
    req.changeId = id
  })
  app.addHook('onSend', async (req, reply, payload) => {
    if (!req.changeId) return
    working.delete(req.changeId)
    if (reply.statusCode >= 300) return
    db.run('DELETE FROM changes WHERE at < ?', new Date(now().getTime() - KEEP).toISOString())
    db.insert('changes', { id: req.changeId, member_id: userOf(req.session!), reply: String(payload), at: now().toISOString() })
  })
}
