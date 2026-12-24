import pino from 'pino'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeDirectory } from '../directory/directory.ts'
import type { Incoming } from '../events/envelope.ts'
import { PLATFORM } from '../events/topology.ts'
import { FakeDocs } from '../product/fake.ts'
import { DocsError } from '../product/port.ts'
import { createResync } from './resync/resync.ts'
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

describe('the night pass of the sites', () => {
  it('renames a site, writes its people again, and empties the site of an organization deleted', async () => {
    const docs = new FakeDocs()
    const directory = new FakeDirectory()
    const resync = createResync({
      docs, sites: createSites({ docs, directory, logger }), batchSize: 200, logger,
      pointers: { reconcile: async () => {} } as never,
      grants: { sync: async () => {} } as never
    })
    await docs.putSite(ACME, 'Old name')
    await docs.putSiteMembers(ACME, ['gone@acme.example.net'], new Date().toISOString())
    await docs.putSite('old.example.net', 'Old')
    await docs.putSiteMembers('old.example.net', ['someone@old.example.net'], new Date().toISOString())
    directory.orgs.set(ACME, { id: ACME, name: 'Acme', deleted: false, members: ['alice@acme.example.net'] })
    directory.orgs.set('old.example.net', { id: 'old.example.net', name: 'Old', deleted: true, members: [] })
    directory.orgs.set('new.example.net', { id: 'new.example.net', name: 'New', deleted: false, members: ['nina@new.example.net'] })
    const report = await resync.run()
    expect(report.failures).toBe(0)
    expect(docs.sites.get(ACME)).toEqual({ name: 'Acme', members: new Set(['alice@acme.example.net']), deleted: false })
    expect(docs.sites.get('old.example.net')).toMatchObject({ deleted: true, members: new Set() })
    expect(docs.sites.get('new.example.net')!.members).toEqual(new Set(['nina@new.example.net']))
  })

  it('warns when the directory gives no organization, without counting a failure', async () => {
    const docs = new FakeDocs()
    const warn = vi.fn()
    const resync = createResync({
      docs, sites: createSites({ docs, directory: new FakeDirectory(), logger }), batchSize: 200,
      logger: { info: () => {}, warn } as never,
      pointers: { reconcile: async () => {} } as never,
      grants: { sync: async () => {} } as never
    })
    expect((await resync.run()).failures).toBe(0)
    expect(warn).toHaveBeenCalledWith('resync: no organization read in the directory')
  })

  it('counts an organization that fails, and goes on with the others', async () => {
    const docs = new FakeDocs()
    const directory = new FakeDirectory()
    const sites = createSites({ docs, directory, logger })
    directory.orgs.set('a.example.net', { id: 'a.example.net', name: 'A', deleted: false, members: [] })
    directory.orgs.set('b.example.net', { id: 'b.example.net', name: 'B', deleted: false, members: ['b@b.example.net'] })
    const putSite = docs.putSite.bind(docs)
    docs.putSite = async (id, name) => {
      if (id === 'a.example.net') throw new Error('down')
      return putSite(id, name)
    }
    expect(await sites.syncAll()).toEqual({ organizations: 2, failures: 1 })
    expect(docs.sites.get('b.example.net')!.members.size).toBe(1)
  })
})
