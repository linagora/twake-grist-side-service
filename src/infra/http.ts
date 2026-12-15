import { createHash, timingSafeEqual } from 'node:crypto'
import Fastify from 'fastify'
import type { Logger } from 'pino'
import type { Directory } from '../directory/directory.ts'
import { MalformedEventError } from '../events/envelope.ts'

const digest = (value: string) => createHash('sha256').update(value).digest()

/** How long a number of members is kept: a group changes seldom, and the directory is not asked at each key */
const COUNT_TTL_MS = 60_000
/** The groups whose number is kept, the least recently asked going first */
const COUNT_ENTRIES = 1_000
/** The longest id of an organization or a group, once decoded */
const MAX_ID_LENGTH = 255

export const createHealthServer = (
  probes: { ready: () => boolean; live: () => boolean },
  logger: Logger,
  api: { token: string; directory: Pick<Directory, 'groupExists' | 'groupMemberCount'> },
  now: () => number = Date.now
) => {
  /** The numbers of members asked lately: the dialog asks for each suggestion it shows */
  const counts = new Map<string, { count: number; at: number }>()
  const asking = new Map<string, Promise<number | null>>()
  // Grist takes ids of 255 characters, longer once encoded
  const server = Fastify({ loggerInstance: logger, disableRequestLogging: true, routerOptions: { maxParamLength: 1024 } })
  server.get('/health/live', async (_request, reply) =>
    probes.live() ? { status: 'ok' } : reply.code(503).send({ status: 'failing' })
  )
  server.get('/health/ready', async (_request, reply) =>
    probes.ready() ? { status: 'ok' } : reply.code(503).send({ status: 'failing' })
  )

  const expected = digest(`Bearer ${api.token}`)
  // Grist asks before it shares a document with a group: only this service holds the key of ldap-rest
  server.get<{ Params: { org: string; group: string } }>('/v1/organizations/:org/groups/:group/exists', async (request, reply) => {
    if (!timingSafeEqual(digest(request.headers.authorization ?? ''), expected)) return reply.code(401).send({ code: 'unauthorized' })
    try {
      return { exists: await api.directory.groupExists(request.params.org, request.params.group) }
    } catch (err) {
      // "", "." or "..": no group has such an id, as Grist reads it too
      if (err instanceof MalformedEventError) return { exists: false }
      // Neither yes nor no: a 404 here would read as an unknown group
      request.log.warn({ err }, 'ldap-rest gave no answer on a group')
      return reply.code(503).send({ code: 'directory_unavailable' })
    }
  })
  /** A number of members, from the cache, the question already asked, or the directory; an unknown group is not kept */
  const memberCount = (org: string, group: string): Promise<number | null> => {
    const key = `${org}\n${group}`
    const cached = counts.get(key)
    if (cached && now() - cached.at <= COUNT_TTL_MS) {
      counts.delete(key)
      counts.set(key, cached)
      return Promise.resolve(cached.count)
    }
    counts.delete(key)
    const pending = asking.get(key)
    if (pending) return pending
    const asked = api.directory.groupMemberCount(org, group).then((count) => {
      if (count !== null) {
        counts.set(key, { count, at: now() })
        for (const oldest of counts.keys()) {
          if (counts.size <= COUNT_ENTRIES) break
          counts.delete(oldest)
        }
      }
      return count
    }).finally(() => asking.delete(key))
    asking.set(key, asked)
    return asked
  }

  // The number of people a group holds, as the directory has it: the suggestions of the Workplace count only the
  // contacts of the person who shares
  server.get<{ Params: { org: string; group: string } }>('/v1/organizations/:org/groups/:group/members/count', async (request, reply) => {
    if (!timingSafeEqual(digest(request.headers.authorization ?? ''), expected)) return reply.code(401).send({ code: 'unauthorized' })
    const { org, group } = request.params
    if (org.length > MAX_ID_LENGTH || group.length > MAX_ID_LENGTH) return reply.code(404).send({ code: 'unknown_group' })
    try {
      const count = await memberCount(org, group)
      return count === null ? reply.code(404).send({ code: 'unknown_group' }) : { member_count: count }
    } catch (err) {
      if (err instanceof MalformedEventError) return reply.code(404).send({ code: 'unknown_group' })
      request.log.warn({ err }, 'ldap-rest gave no number of members')
      return reply.code(503).send({ code: 'directory_unavailable' })
    }
  })
  return server
}
