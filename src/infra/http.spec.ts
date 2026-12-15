import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import pino from 'pino'
import { describe, expect, it } from 'vitest'
import { createDirectory, type Directory, DirectoryError, FakeDirectory } from '../directory/directory.ts'
import { createHealthServer } from './http.ts'

const probes = { ready: () => true, live: () => true }
const logger = pino({ level: 'silent' })
const ask = (directory: Directory, path: string, authorization?: string) =>
  createHealthServer(probes, logger, { token: 'grist-token', directory }).inject({
    method: 'GET',
    url: path,
    headers: authorization ? { authorization } : {}
  })

describe('whether a group lies in an organization, for Grist', () => {
  const directory = new FakeDirectory()
  directory.groups.set('acme/rh', [])
  directory.groups.set('acme/r&d/x', [])

  it('answers yes or no to the token of Docs only', async () => {
    expect((await ask(directory, '/v1/organizations/acme/groups/rh/exists')).statusCode).toBe(401)
    expect((await ask(directory, '/v1/organizations/acme/groups/rh/exists', 'Bearer other')).statusCode).toBe(401)
    const known = await ask(directory, '/v1/organizations/acme/groups/rh/exists', 'Bearer grist-token')
    expect([known.statusCode, known.json()]).toEqual([200, { exists: true }])
    const unknown = await ask(directory, '/v1/organizations/beta/groups/rh/exists', 'Bearer grist-token')
    expect([unknown.statusCode, unknown.json()]).toEqual([200, { exists: false }])
  })

  it('reads an encoded id as one id', async () => {
    const answer = await ask(directory, '/v1/organizations/acme/groups/r%26d%2Fx/exists', 'Bearer grist-token')
    expect(answer.json()).toEqual({ exists: true })
    const long = await ask(directory, `/v1/organizations/acme/groups/${'%C3%A9'.repeat(255)}/exists`, 'Bearer grist-token')
    expect([long.statusCode, long.json()]).toEqual([200, { exists: false }])
  })

  it('names no group by an empty or dot segment without asking ldap-rest, and has no answer when ldap-rest has none', async () => {
    const neverCalled = createDirectory({
      ldapRestUrl: 'http://ldap-rest/api',
      ldapRestHmac: { serviceId: 'grist-side-service', secret: 's' },
      fetch: async () => {
        throw new Error('ldap-rest is not asked about a dot segment')
      }
    })
    // On a socket, not through inject, which normalizes the dot segments away
    const server = createHealthServer(probes, logger, { token: 'grist-token', directory: neverCalled })
    await server.listen({ port: 0, host: '127.0.0.1' })
    try {
      const { port } = server.server.address() as AddressInfo
      for (const id of ['..', '.', '%2E%2E', '']) {
        const raw = await new Promise<{ status?: number; body: string }>((resolve, reject) => {
          const req = request({ host: '127.0.0.1', port, path: `/v1/organizations/acme/groups/${id}/exists`, headers: { authorization: 'Bearer grist-token' } }, (res) => {
            let body = ''
            res.on('data', (chunk) => (body += chunk))
            res.on('end', () => resolve({ status: res.statusCode, body }))
          })
          req.on('error', reject)
          req.end()
        })
        expect([id, raw.status, JSON.parse(raw.body)]).toEqual([id, 200, { exists: false }])
      }
    } finally {
      await server.close()
    }
    const down = new FakeDirectory()
    down.groupExists = async () => {
      throw new DirectoryError(500, 'down')
    }
    const answer = await ask(down, '/v1/organizations/acme/groups/rh/exists', 'Bearer grist-token')
    expect([answer.statusCode, answer.json()]).toEqual([503, { code: 'directory_unavailable' }])
  })
})

describe('how many people a group of an organization holds, for the share dialog of the app', () => {
  const member = (uid: string) => ({ email: `${uid}@example.net`, sub: uid, workplaceFqdn: null })

  it('answers the number the directory gives, to the token of the app only', async () => {
    const directory = new FakeDirectory()
    directory.groups.set('acme/rh', [member('alice'), member('bob'), member('erin')])
    expect((await ask(directory, '/v1/organizations/acme/groups/rh/members/count')).statusCode).toBe(401)
    const known = await ask(directory, '/v1/organizations/acme/groups/rh/members/count', 'Bearer grist-token')
    expect([known.statusCode, known.json()]).toEqual([200, { member_count: 3 }])
    const unknown = await ask(directory, '/v1/organizations/beta/groups/rh/members/count', 'Bearer grist-token')
    expect(unknown.statusCode).toBe(404)
  })

  it('keeps a number a short while: a dialog that suggests the group at each key asks the directory once', async () => {
    const directory = new FakeDirectory()
    directory.groups.set('acme/rh', [member('alice')])
    const server = createHealthServer(probes, logger, { token: 'grist-token', directory })
    const count = async () => (await server.inject({ method: 'GET', url: '/v1/organizations/acme/groups/rh/members/count', headers: { authorization: 'Bearer grist-token' } })).json()
    expect(await count()).toEqual({ member_count: 1 })
    directory.groups.set('acme/rh', [member('alice'), member('bob')])
    expect(await count()).toEqual({ member_count: 1 })
    expect(directory.calls.filter((c) => c.startsWith('count:'))).toHaveLength(1)
  })

  const countOf = (server: ReturnType<typeof createHealthServer>, group = 'rh') =>
    server.inject({ method: 'GET', url: `/v1/organizations/acme/groups/${group}/members/count`, headers: { authorization: 'Bearer grist-token' } })

  it('asks the directory again once a number is 60 s old, and never keeps an unknown group', async () => {
    const directory = new FakeDirectory()
    let clock = 0
    const server = createHealthServer(probes, logger, { token: 'grist-token', directory }, () => clock)
    expect((await countOf(server)).statusCode).toBe(404)
    directory.groups.set('acme/rh', [member('alice')])
    expect((await countOf(server)).json()).toEqual({ member_count: 1 })
    directory.groups.set('acme/rh', [member('alice'), member('bob')])
    clock = 60_000
    expect((await countOf(server)).json()).toEqual({ member_count: 1 })
    clock = 60_001
    expect((await countOf(server)).json()).toEqual({ member_count: 2 })
    expect(directory.calls.filter((c) => c.startsWith('count:'))).toHaveLength(3)
  })

  it('asks the directory once for the same group asked at the same time', async () => {
    const directory = new FakeDirectory()
    directory.groups.set('acme/rh', [member('alice')])
    const server = createHealthServer(probes, logger, { token: 'grist-token', directory })
    const answers = await Promise.all([countOf(server), countOf(server), countOf(server)])
    expect(answers.map((a) => a.json())).toEqual(Array(3).fill({ member_count: 1 }))
    expect(directory.calls.filter((c) => c.startsWith('count:'))).toHaveLength(1)
  })

  it('keeps a bounded number of groups, the least recently asked going first', async () => {
    const directory = new FakeDirectory()
    for (let i = 0; i <= 1000; i++) directory.groups.set(`acme/g${i}`, [member('alice')])
    const server = createHealthServer(probes, logger, { token: 'grist-token', directory })
    await countOf(server, 'g0')
    for (let i = 1; i <= 1000; i++) await countOf(server, `g${i}`)
    directory.calls.length = 0
    await countOf(server, 'g1000')
    await countOf(server, 'g0')
    expect(directory.calls).toEqual(['count:acme/g0'])
  })

  it('names no group by an id longer than 255 characters, and has no answer when the directory has none', async () => {
    const directory = new FakeDirectory()
    const server = createHealthServer(probes, logger, { token: 'grist-token', directory })
    expect((await countOf(server, 'x'.repeat(256))).statusCode).toBe(404)
    expect(directory.calls).toEqual([])
    directory.groupMemberCount = async () => {
      throw new DirectoryError(500, 'down')
    }
    const down = await countOf(server)
    expect([down.statusCode, down.json()]).toEqual([503, { code: 'directory_unavailable' }])
  })

  it('takes a page without a total as no answer, and a deleted group as unknown', async () => {
    const reply = (status: number, body: unknown) => createDirectory({ ldapRestUrl: 'http://ldap/api', ldapRestHmac: { serviceId: 'grist-side-service', secret: 's' }, fetch: async () => new Response(JSON.stringify(body), { status }) })
    await expect(reply(200, { members: [], pagination: {} }).groupMemberCount('acme', 'rh')).rejects.toMatchObject({ status: 502 })
    expect(await reply(410, {}).groupMemberCount('acme', 'rh')).toBe(null)
    expect(await reply(404, {}).groupMemberCount('acme', 'rh')).toBe(null)
  })

  it('reads one page of members, and the total it gives', async () => {
    const urls: string[] = []
    const directory = createDirectory({
      ldapRestUrl: 'http://ldap/api',
      ldapRestHmac: { serviceId: 'grist-side-service', secret: 's' },
      fetch: async (url) => {
        urls.push(String(url))
        return new Response(JSON.stringify({ members: [{ uid: 'alice' }], pagination: { total: 1234, totalPages: 1234 } }), { status: 200 })
      }
    })
    expect(await directory.groupMemberCount('acme', 'rh')).toBe(1234)
    expect(urls).toEqual(['http://ldap/api/v1/organizations/acme/groups/rh/members?limit=1&page=1'])
  })
})
