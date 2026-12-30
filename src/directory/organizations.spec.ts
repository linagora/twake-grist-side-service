import { describe, expect, it } from 'vitest'
import { createDirectory } from './directory.ts'

const directoryOf = (answer: (url: string) => { status: number; body: unknown }, urls: string[] = [], auth: string[] = []) =>
  createDirectory({
    ldapRestUrl: 'http://ldap/api',
    ldapRestHmac: { serviceId: 'grist-side-service', secret: 's' },
    fetch: async (url, init) => {
      urls.push(String(url))
      auth.push(String(new Headers(init?.headers).get('authorization')))
      const { status, body } = answer(String(url))
      return new Response(JSON.stringify(body), { status })
    }
  })

describe('the people of an organization, from ldap-rest', () => {
  it('reads every page of the active people, signed, and gives their e-mails', async () => {
    const urls: string[] = []
    const auth: string[] = []
    const directory = directoryOf((url) => url.endsWith('page=1')
      ? { status: 200, body: { users: [{ uid: 'alice', mail: 'Alice@acme.example' }, { uid: 'nomail' }, { uid: 'broken', mail: 'not-a-mail' }], pagination: { totalPages: 2 } } }
      : { status: 200, body: { users: [{ uid: 'bob', mail: ['bob@acme.example', 'b@acme.example'] }], pagination: { totalPages: 2 } } }, urls, auth)
    expect(await directory.organizationMembers('acme.example')).toEqual(['alice@acme.example', 'bob@acme.example'])
    expect(urls).toEqual([
      'http://ldap/api/v1/organizations/acme.example/users?status=active&limit=1000&page=1',
      'http://ldap/api/v1/organizations/acme.example/users?status=active&limit=1000&page=2'
    ])
    expect(auth.every((a) => a.startsWith('HMAC-SHA256 grist-side-service:'))).toBe(true)
  })

  it('is no answer for an organization ldap-rest does not have, or has deleted', async () => {
    expect(await directoryOf(() => ({ status: 404, body: {} })).organizationMembers('acme')).toBe(null)
    expect(await directoryOf(() => ({ status: 410, body: {} })).organizationMembers('acme')).toBe(null)
  })

  it('takes a page without its number of pages as an error, never as an empty organization', async () => {
    await expect(directoryOf(() => ({ status: 200, body: { users: [] } })).organizationMembers('acme')).rejects.toMatchObject({ status: 502 })
    await expect(directoryOf(() => ({ status: 503, body: {} })).organizationMembers('acme')).rejects.toMatchObject({ status: 503 })
  })
})

describe('every organization, from ldap-rest', () => {
  it('gives their id, name and whether they are deleted, and leaves out an entry without id', async () => {
    const directory = directoryOf(() => ({
      status: 200,
      body: [{ id: 'acme', name: 'Acme', status: 'active' }, { id: 'old', name: 'Old', status: 'deleted' }, { name: 'no id' }]
    }))
    expect(await directory.organizations()).toEqual([
      { id: 'acme', name: 'Acme', deleted: false },
      { id: 'old', name: 'Old', deleted: true }
    ])
  })

  it('takes an answer that is not a list as an error', async () => {
    await expect(directoryOf(() => ({ status: 200, body: { organizations: [] } })).organizations()).rejects.toMatchObject({ status: 502 })
  })
})
