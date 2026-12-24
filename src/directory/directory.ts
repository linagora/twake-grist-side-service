/** Where the people of a group and the instance of a person are read. */

import { createHmac } from 'node:crypto'
import { segment } from '../infra/segment.ts'

export interface DirectoryMember {
  email: string
  sub: string | null
  workplaceFqdn: string | null
}

export interface Directory {
  /** Every member of an organization group, from ldap-rest */
  groupMembers(organizationId: string, groupId: string): Promise<DirectoryMember[]>
  /** Whether the group lies in the organization: ldap-rest answers 404 for a group of another one, 410 for an organization deleted */
  groupExists(organizationId: string, groupId: string): Promise<boolean>
  /** How many people the group holds, null for a group the organization does not have */
  groupMemberCount(organizationId: string, groupId: string): Promise<number | null>
  /** The instance of a person, from the workplace locator; null when unknown */
  locate(email: string): Promise<string | null>
  /** The e-mails of the active people of an organization, technical accounts left out; null for an organization ldap-rest does not have */
  organizationMembers(organizationId: string): Promise<string[] | null>
  /** Every organization, with its name, for the night */
  organizations(): Promise<DirectoryOrganization[]>
}

export interface DirectoryOrganization {
  id: string
  name: string
  deleted: boolean
}

export class DirectoryError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message)
    this.name = 'DirectoryError'
  }
}

interface MembersPage {
  members?: { uid?: unknown; mail?: string | string[]; workplaceFqdn?: unknown }[]
  pagination?: { totalPages?: unknown; total?: unknown }
}

/** 1 000 members a page: a group of a million people, far beyond any organization */
const MAX_PAGES = 1000

const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v)

/**
 * The Authorization of a GET to ldap-rest, signed as its auth/hmac plugin
 * checks it: the path it signs is the one it receives, API prefix and query
 * included, and a GET has no body to hash.
 */
const signHmac = (url: string, hmac: { serviceId: string; secret: string }): string => {
  const { pathname, search } = new URL(url)
  const now = Date.now()
  const signature = createHmac('sha256', hmac.secret).update(`GET|${pathname}${search}|${now}|`).digest('hex')
  return `HMAC-SHA256 ${hmac.serviceId}:${now}:${signature}`
}

export const createDirectory = (options: {
  ldapRestUrl: string
  ldapRestHmac: { serviceId: string; secret: string }
  locatorUrl?: string
  locatorToken?: string
  fetch?: typeof fetch
  timeoutMs?: number
}): Directory => {
  const doFetch = options.fetch ?? fetch
  const get = async <T>(url: string, authorization: string, timeoutMs = options.timeoutMs ?? 30_000): Promise<T | null> => {
    const response = await doFetch(url, {
      headers: { Authorization: authorization, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (response.status === 404) return null
    if (!response.ok) throw new DirectoryError(response.status, `GET ${url}: ${response.status}`)
    return (await response.json()) as T
  }
  const ldap = options.ldapRestUrl.replace(/\/$/, '')

  return {
    async groupMembers(org, groupId) {
      const members: DirectoryMember[] = []
      for (let page = 1; page <= MAX_PAGES; page++) {
        const url = `${ldap}/v1/organizations/${segment(org)}/groups/${segment(groupId)}/members?limit=1000&page=${page}`
        const res = await get<MembersPage>(url, signHmac(url, options.ldapRestHmac))
        // A missing group is not an empty one: a wrong URL would empty every grant of every group
        if (!res) throw new DirectoryError(404, `GET members of ${org}/${groupId}: 404`)
        // A page that says no number of pages would never end the reading
        const total = res.pagination?.totalPages
        if (!Array.isArray(res.members) || typeof total !== 'number' || !Number.isInteger(total)) throw new DirectoryError(502, `GET members of ${org}/${groupId}: not a page of members`)
        for (const m of res.members) {
          const email = typeof m?.mail === 'string' || Array.isArray(m?.mail) ? first(m.mail) : undefined
          if (typeof email === 'string' && email) members.push({ email: email.toLowerCase(), sub: typeof m.uid === 'string' ? m.uid : null, workplaceFqdn: typeof m.workplaceFqdn === 'string' ? m.workplaceFqdn : null })
        }
        if (page >= total) return members
      }
      throw new DirectoryError(502, `GET members of ${org}/${groupId}: more than ${MAX_PAGES} pages`)
    },
    async groupExists(org, groupId) {
      const url = `${ldap}/v1/organizations/${segment(org)}/groups/${segment(groupId)}`
      try {
        // A person waits on it in the share dialog
        return (await get<unknown>(url, signHmac(url, options.ldapRestHmac), 8_000)) !== null
      } catch (err) {
        if (err instanceof DirectoryError && err.status === 410) return false
        throw err
      }
    },
    async groupMemberCount(org, groupId) {
      // One member is enough: the page tells the total
      const url = `${ldap}/v1/organizations/${segment(org)}/groups/${segment(groupId)}/members?limit=1&page=1`
      let res: MembersPage | null
      try {
        res = await get<MembersPage>(url, signHmac(url, options.ldapRestHmac), 8_000)
      } catch (err) {
        // A group deleted is gone, as for groupExists
        if (err instanceof DirectoryError && err.status === 410) return null
        throw err
      }
      if (!res) return null
      const total = res.pagination?.total
      if (typeof total !== 'number' || !Number.isInteger(total) || total < 0) throw new DirectoryError(502, `GET members of ${org}/${groupId}: no total`)
      return total
    },
    async organizationMembers(org) {
      const emails: string[] = []
      for (let page = 1; page <= MAX_PAGES; page++) {
        const url = `${ldap}/v1/organizations/${segment(org)}/users?status=active&limit=1000&page=${page}`
        let res: { users?: { mail?: string | string[] }[]; pagination?: { totalPages?: unknown } } | null
        try {
          res = await get(url, signHmac(url, options.ldapRestHmac))
        } catch (err) {
          if (err instanceof DirectoryError && err.status === 410) return null
          throw err
        }
        if (!res) return null
        const total = res.pagination?.totalPages
        // A page that says no number of pages would never end the reading, and an empty list would empty the site
        if (!Array.isArray(res.users) || typeof total !== 'number' || !Number.isInteger(total)) throw new DirectoryError(502, `GET users of ${org}: not a page of users`)
        for (const u of res.users) {
          const email = first(u?.mail)
          // A mail without @ would make Grist refuse the whole list
          if (typeof email === 'string' && email.includes('@')) emails.push(email.toLowerCase())
        }
        if (page >= total) return emails
      }
      throw new DirectoryError(502, `GET users of ${org}: more than ${MAX_PAGES} pages`)
    },
    async organizations() {
      const url = `${ldap}/v1/organizations`
      const res = await get<{ id?: unknown; name?: unknown; status?: unknown }[]>(url, signHmac(url, options.ldapRestHmac))
      if (!Array.isArray(res)) throw new DirectoryError(502, 'GET organizations: not a list')
      return res.flatMap((o) => typeof o?.id === 'string' && o.id
        ? [{ id: o.id, name: typeof o.name === 'string' ? o.name : '', deleted: o.status === 'deleted' }]
        : [])
    },
    async locate(email) {
      if (!options.locatorUrl) return null
      const url = `${options.locatorUrl.replace(/\/$/, '')}/api/admin/locator/${segment(email)}`
      const res = await get<{ workplaceFqdn?: unknown; workplace_fqdn?: unknown }>(url, `Bearer ${options.locatorToken ?? ''}`)
      const fqdn = res?.workplaceFqdn ?? res?.workplace_fqdn
      return typeof fqdn === 'string' && fqdn ? fqdn : null
    }
  }
}

export class FakeDirectory implements Directory {
  groups = new Map<string, DirectoryMember[]>()
  located = new Map<string, string>()
  calls: string[] = []

  async groupMembers(org: string, groupId: string) {
    this.calls.push(`members:${org}/${groupId}`)
    return this.groups.get(`${org}/${groupId}`) ?? []
  }

  async groupExists(org: string, groupId: string) {
    this.calls.push(`exists:${org}/${groupId}`)
    return this.groups.has(`${org}/${groupId}`)
  }

  async groupMemberCount(org: string, groupId: string) {
    this.calls.push(`count:${org}/${groupId}`)
    return this.groups.get(`${org}/${groupId}`)?.length ?? null
  }

  async locate(email: string) {
    this.calls.push(`locate:${email}`)
    return this.located.get(email) ?? null
  }

  orgs = new Map<string, DirectoryOrganization & { members: string[] }>()

  async organizationMembers(org: string) {
    this.calls.push(`organization:${org}`)
    return this.orgs.get(org)?.members ?? null
  }

  async organizations() {
    this.calls.push('organizations')
    return [...this.orgs.values()].map(({ id, name, deleted }) => ({ id, name, deleted }))
  }
}
