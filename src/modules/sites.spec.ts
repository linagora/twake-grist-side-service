import pino from 'pino'
import { beforeEach, describe, expect, it } from 'vitest'
import { FakeDirectory } from '../directory/directory.ts'
import type { Incoming } from '../events/envelope.ts'
import { PLATFORM } from '../events/topology.ts'
import { FakeDocs } from '../product/fake.ts'
import { DocsError } from '../product/port.ts'
import { createSites, siteRoutes } from './sites.ts'

const logger = pino({ level: 'silent' })
const ACME = 'acme.example.net'

const setup = () => {
  const docs = new FakeDocs()
  const directory = new FakeDirectory()
  const sites = createSites({ docs, directory, logger })
  const routes = siteRoutes({ docs, sites, logger })
  let n = 0
  const emit = (type: string, payload: unknown) => {
    const event: Incoming = { source: 'amqp', id: `m${n++}`, type, payload }
    return routes[type]!(event)
  }
  return { docs, directory, sites, emit }
}

describe('the site of an organization', () => {
  let t: ReturnType<typeof setup>
  beforeEach(() => {
    t = setup()
    t.directory.orgs.set(ACME, { id: ACME, name: 'Acme', deleted: false, members: ['alice@acme.example.net', 'bob@acme.example.net'] })
  })

  it('is made with its organization, with the people the directory gives it', async () => {
    await t.emit(PLATFORM.organizationCreated, { organizationId: ACME, organization: 'Acme', workplaceFqdn: 'acme.example.net', domain: 'acme.example.net' })
    expect(t.docs.sites.get(ACME)).toEqual({ name: 'Acme', members: new Set(['alice@acme.example.net', 'bob@acme.example.net']), deleted: false })
  })

  it('takes a person who joins the organization, and lets go one who leaves or is disabled', async () => {
    await t.emit(PLATFORM.organizationCreated, { organizationId: ACME, organization: 'Acme' })
    await t.emit(PLATFORM.memberCreated, { organizationId: ACME, username: 'erin', email: 'Erin@acme.example.net', role: 'member' })
    expect(t.docs.sites.get(ACME)!.members.has('erin@acme.example.net')).toBe(true)
    await t.emit(PLATFORM.memberDisabled, { organizationId: ACME, username: 'bob', email: 'bob@acme.example.net' })
    await t.emit(PLATFORM.memberDeleted, { organizationId: ACME, username: 'erin', email: 'erin@acme.example.net' })
    expect([...t.docs.sites.get(ACME)!.members]).toEqual(['alice@acme.example.net'])
    await t.emit(PLATFORM.memberEnabled, { organizationId: ACME, username: 'bob', email: 'bob@acme.example.net' })
    expect(t.docs.sites.get(ACME)!.members.has('bob@acme.example.net')).toBe(true)
  })

  it('is made when a member arrives first, its own event lost', async () => {
    await t.emit(PLATFORM.memberCreated, { organizationId: ACME, email: 'alice@acme.example.net' })
    expect(t.docs.sites.get(ACME)!.members.size).toBe(2)
  })

  it('is not made for someone who leaves an organization without site', async () => {
    await t.emit(PLATFORM.memberDeleted, { organizationId: ACME, email: 'alice@acme.example.net' })
    expect(t.docs.sites.has(ACME)).toBe(false)
  })

  it('is emptied and kept when the organization is deleted, and an unknown one is no error', async () => {
    await t.emit(PLATFORM.organizationCreated, { organizationId: ACME, organization: 'Acme' })
    await t.emit(PLATFORM.organizationDeleted, { organizationId: ACME, organizationDomain: 'acme.example.net' })
    expect(t.docs.sites.get(ACME)).toMatchObject({ deleted: true, members: new Set() })
    await expect(t.emit(PLATFORM.organizationDeleted, { organizationId: 'nobody' })).resolves.toBeUndefined()
  })

  it('handled twice gives the same site', async () => {
    const created = { organizationId: ACME, organization: 'Acme' }
    await t.emit(PLATFORM.organizationCreated, created)
    await t.emit(PLATFORM.organizationCreated, created)
    expect(t.docs.sites.get(ACME)!.members.size).toBe(2)
  })

  it('keeps its members when the directory no longer has the organization', async () => {
    await t.emit(PLATFORM.organizationCreated, { organizationId: ACME, organization: 'Acme' })
    t.directory.orgs.delete(ACME)
    await t.sites.sync({ id: ACME, name: 'Acme' })
    expect(t.docs.sites.get(ACME)!.members.size).toBe(2)
  })

  it('keeps its members when the directory gives no active member', async () => {
    await t.emit(PLATFORM.organizationCreated, { organizationId: ACME, organization: 'Acme' })
    t.directory.orgs.get(ACME)!.members = []
    await t.sites.sync({ id: ACME, name: 'Acme' })
    expect(t.docs.sites.get(ACME)!.members.size).toBe(2)
  })

  it('takes a date far ahead of the clock as now, so a later change still applies', async () => {
    const bob = { organizationId: ACME, email: 'bob@acme.example.net' }
    await t.emit(PLATFORM.organizationCreated, { organizationId: ACME, organization: 'Acme' })
    await t.emit(PLATFORM.memberDisabled, { ...bob, timestamp: '9999-01-01T00:00:00Z' })
    expect(t.docs.sites.get(ACME)!.members.has(bob.email)).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 5))
    await t.emit(PLATFORM.memberEnabled, bob)
    expect(t.docs.sites.get(ACME)!.members.has(bob.email)).toBe(true)
  })

  it('ignores a change older than the last one about a person, retried after it', async () => {
    const later = (seconds: number) => Date.now() + seconds * 1000
    const bob = { organizationId: ACME, email: 'bob@acme.example.net' }
    const members = () => t.docs.sites.get(ACME)!.members
    await t.emit(PLATFORM.organizationCreated, { organizationId: ACME, organization: 'Acme' })
    await t.emit(PLATFORM.memberDisabled, { ...bob, timestamp: later(20) })
    await t.emit(PLATFORM.memberEnabled, { ...bob, timestamp: later(10) })
    expect(members().has(bob.email)).toBe(false)
    await t.emit(PLATFORM.memberEnabled, { ...bob, timestamp: new Date(later(40)).toISOString() })
    await t.emit(PLATFORM.memberDeleted, { ...bob, timestamp: later(30) })
    expect(members().has(bob.email)).toBe(true)
    // A list read before those events leaves her too
    await t.docs.putSiteMembers(ACME, [], new Date().toISOString())
    expect([...members()]).toEqual([bob.email])
  })

  it('takes only a 404 naming the site for no site', async () => {
    const bare = async () => { throw new DocsError(404, 'Not Found') }
    t.docs.changeSiteMembers = bare
    t.docs.deleteSite = bare
    const alice = { organizationId: ACME, email: 'alice@acme.example.net' }
    await expect(t.emit(PLATFORM.memberDeleted, alice)).rejects.toThrow('Not Found')
    await expect(t.emit(PLATFORM.memberCreated, alice)).rejects.toThrow('Not Found')
    await expect(t.emit(PLATFORM.organizationDeleted, { organizationId: ACME })).rejects.toThrow('Not Found')
    expect(t.docs.sites.has(ACME)).toBe(false)
  })

  it('refuses an event without organization or e-mail', async () => {
    await expect(t.emit(PLATFORM.memberCreated, { organizationId: ACME })).rejects.toThrow()
    await expect(t.emit(PLATFORM.organizationCreated, { organization: 'Acme' })).rejects.toThrow()
  })
})
