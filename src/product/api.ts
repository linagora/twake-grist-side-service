import type { DocSummary, Docs, DocumentInfo, EntryPoints, Grant, MembersReport, Person, RecomputeReport, Role } from './port.ts'
import { DocsError } from './port.ts'
import { segment } from '../infra/segment.ts'
import { hostOf } from '../modules/grants/grants.ts'

interface Page<T> {
  results: T[]
  next: string | null
}

/** The admin routes name the document of a grant `document`, the events `document_id`. */
const toGrant = (g: Grant & { document?: string }): Grant => ({ ...g, document_id: g.document_id ?? g.document ?? '' })

/** Grist, through the admin routes of its twake extension. */
export const createDocsClient = (options: {
  baseUrl: string
  token: string
  fetch?: typeof fetch
  timeoutMs?: number
}): Docs => {
  const base = options.baseUrl.replace(/\/$/, '')
  const doFetch = options.fetch ?? fetch
  const timeoutMs = options.timeoutMs ?? 30_000

  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${options.token}`,
      Accept: 'application/json'
    }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const response = await doFetch(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      let reason: string | undefined
      let json = false
      try {
        const body: unknown = JSON.parse(text)
        json = true
        if (body && typeof body === 'object' && 'reason' in body && typeof body.reason === 'string') reason = body.reason
      } catch {
        // not JSON: no reason
      }
      throw new DocsError(response.status, `${method} ${path}: ${response.status} ${text}`, reason, json)
    }
    if (response.status === 204) return undefined as T
    return (await response.json()) as T
  }

  const admin = (path: string) => `/twake-service${path}`

  /** Every page of a paginated admin route; the next URL is absolute. */
  const all = async <T>(path: string): Promise<T[]> => {
    const results: T[] = []
    let next: string | null = path
    while (next) {
      const page: Page<T> = await call<Page<T>>('GET', next)
      results.push(...page.results)
      next = page.next ? new URL(page.next).pathname + new URL(page.next).search : null
    }
    return results
  }

  return {
    async entryPoints(subs, within, instances = []) {
      const body: { people?: string[]; instances?: string[]; within?: string } = {}
      if (subs.length > 0) body.people = subs
      if (instances.length > 0) body.instances = instances
      if (within) body.within = within
      const { results } = await call<{ results: Record<string, EntryPoints> }>('POST', admin('/entry-points/'), body)
      return results
    },
    async document(id) {
      const info = await call<DocumentInfo>('GET', admin(`/documents/${segment(id)}/`))
      return { ...info, grants: info.grants.map(toGrant) }
    },
    async grants(source) {
      const query = source ? `&source_kind=${encodeURIComponent(source.kind)}&source_id=${encodeURIComponent(source.id)}` : ''
      return (await all<Grant>(admin(`/grants/?page_size=200${query}`))).map(toGrant)
    },
    users: () => all<Person>(admin('/users/?page_size=200')),
    putGrantMembers: async (grantId, members, asOf) =>
      call<MembersReport>('PUT', admin(`/grants/${segment(grantId)}/members/`), { members, as_of: asOf }),
    async putSourceMembers(source, members, asOf, owner) {
      const { documents } = await call<{ documents: MembersReport[] }>('PUT', admin('/grants/members/'), {
        source_kind: source.kind,
        source_id: source.id,
        members,
        owner,
        as_of: asOf
      })
      return documents
    },
    recomputeGrantAccesses: (after, limit) => call<RecomputeReport>('POST', admin('/grants/recompute/'), { after, limit }),
    async postGrantMembers(source, change, at) {
      const { documents } = await call<{ documents: MembersReport[] }>('POST', admin('/grants/members/'), {
        source_kind: source.kind,
        source_id: source.id,
        add: change.add,
        remove: change.remove,
        at
      })
      return documents
    },
    async poseDriveGrant(docId, by, asOf, drive) {
      try {
        await call('POST', admin(`/documents/${segment(docId)}/grants/`), {
          ...('copyKey' in by ? { copy_key: by.copyKey } : { creation_proof: by.creationProof }),
          ...(drive && { source_kind: 'shared_drive', source_id: drive.sourceId, name: drive.name, owner_instance: drive.ownerInstance, role: drive.role }),
          as_of: asOf
        })
        return true
      } catch (err) {
        if (!(err instanceof DocsError)) throw err
        // A 403 or a 404 that is not of Grist (an ingress, a route it does not have) is tried again
        if (err.status === 409 || (err.status === 403 && err.reason === 'no_proof') || (err.status === 404 && err.json)) return false
        throw err
      }
    },
    async deleteGrant(docId, grantId) {
      await call('DELETE', admin(`/documents/${segment(docId)}/grants/${segment(grantId)}/`))
    },
    ensureUser: (user) =>
      call('POST', admin('/users/'), {
        sub: user.sub,
        email: user.email,
        workplace_fqdn: user.workplaceFqdn,
        organization_id: user.organizationId,
        at: user.at
      }),
    async putSite(organizationId, name) {
      await call('PUT', admin(`/sites/${segment(organizationId)}/`), { name })
    },
    async putSiteMembers(organizationId, emails, asOf) {
      await call('PUT', admin(`/sites/${segment(organizationId)}/members/`), { members: emails, as_of: asOf })
    },
    async changeSiteMembers(organizationId, change, at) {
      await call('POST', admin(`/sites/${segment(organizationId)}/members/`), { ...change, at })
    },
    async deleteSite(organizationId) {
      await call('DELETE', admin(`/sites/${segment(organizationId)}/`))
    },
    async putDriveWorkspace(sharingId, d) {
      await call('PUT', admin(`/drives/${segment(sharingId)}/`), {
        instance: d.instance, organization_id: d.organizationId, owner_email: d.ownerEmail, name: d.name, root_id: d.rootId, at: d.at,
        org_drive: d.orgDrive
      })
    },
    async removeDriveWorkspace(sharingId, instance, at, permanent, reason, orgDrive) {
      await call('POST', admin(`/drives/${segment(sharingId)}/remove`), { instance, at, permanent, reason, org_drive: orgDrive })
    },
    async renameDriveWorkspace(sharingId, instance, name, at) {
      await call('POST', admin(`/drives/${segment(sharingId)}/rename`), { instance, name, at })
    },
    async restoreDriveWorkspace(sharingId, instance, at) {
      await call('POST', admin(`/drives/${segment(sharingId)}/restore`), { instance, at })
    },

    /**
     * Grist has no API on behalf of a person for the service: her role is read in the people of the document, found
     * by her instance when given (the sub of the stack is not the one of Grist), else by her sub. Two accounts on one
     * instance are ambiguous, as for Grist itself: no access
     */
    async getDocument(person, id): Promise<DocSummary> {
      const info = await call<Omit<DocumentInfo, 'accessors'> & { accessors: (Person & { role: Role })[] }>('GET', admin(`/documents/${segment(id)}/`))
      const host = (i: string | null | undefined) => hostOf(i ?? '').toLowerCase()
      const found = info.accessors.filter((a) => (person.instance ? host(a.workplace_fqdn) === host(person.instance) : a.sub === person.sub))
      if (found.length !== 1) throw new DocsError(403, `${person.sub} has no single access to ${id}`, 'no_access', true)
      return { id: info.id, title: info.title, userRole: found[0]!.role, deleted: info.deleted }
    },

    async applyGesture(documentId, gesture) {
      try {
        await call('POST', admin(`/documents/${segment(documentId)}/gestures/apply/`), { field: gesture.field, as_of: gesture.asOf, sub: gesture.sub, author_email: gesture.authorEmail, author_instance: gesture.authorInstance, owner_instance: gesture.ownerInstance, owner_email: gesture.ownerEmail, title: gesture.title, left: gesture.left, arrived: gesture.arrived })
        return 'applied'
      } catch (err) {
        if (err instanceof DocsError) {
          if (err.status === 409) return 'stale'
          // An older move may still bring the document in the drive this one leaves: the message is tried again,
          // with the backoff of the queue, instead of taking the pointer back
          if (err.status === 403 && err.reason === 'unproven') throw err
          if (err.status === 403) return 'forbidden'
          // A 404 without a reason is a route Grist does not have, and no_user a person it does not know
          // (the sub of the stack may differ from its own): errors, the message is delivered again
          if (err.status === 404 && err.reason === 'no_document') return 'gone'
        }
        throw err
      }
    },
    async copy(documentId, copy) {
      try {
        return await call<{ id: string; created: boolean }>('POST', admin(`/documents/${segment(documentId)}/copies/`), {
          key: copy.key,
          sub: copy.sub,
          title: copy.title,
          author_email: copy.authorEmail,
          author_instance: copy.authorInstance,
          owner_instance: copy.ownerInstance,
          owner_email: copy.ownerEmail
        })
      } catch (err) {
        // A person Grist does not know yet (no_user) is retried: user.created may come next
        if (err instanceof DocsError && err.status === 404 && err.reason === 'no_document') return null
        throw err
      }
    }
  }
}
