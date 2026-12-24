import { z } from 'zod'
import type { Logger } from 'pino'
import type { Directory } from '../directory/directory.ts'
import type { Handler } from '../events/router.ts'
import { PLATFORM } from '../events/topology.ts'
import type { Docs } from '../product/port.ts'
import { DocsError } from '../product/port.ts'
import { parse } from './docs-events.ts'
import { timeOf } from './platform-events.ts'

/**
 * One team site of Grist per organization of the Workplace, kept from the events of ldap-rest on the b2b exchange:
 * the site is made with its organization, people join and leave it with theirs. Every call writes the wanted state,
 * so an event handled twice changes nothing, and the night reads every organization again. Members are written with a
 * date, so Grist ignores an event retried after a newer one.
 */

/** `organization.created`: published once, when the instance of the organization exists */
const organizationCreated = z.object({ organizationId: z.string().min(1), organization: z.string().optional() })

const organizationDeleted = z.object({ organizationId: z.string().min(1) })

/** `b2b.member.*`: `email` is the mail of the person in the directory */
const member = z.object({
  organizationId: z.string().min(1),
  email: z.string().email(),
  timestamp: z.union([z.string(), z.number()]).optional()
})

/** Grist names a missing site: any other 404 (a route it does not have yet, an ingress) is tried again */
const noSite = (err: unknown) => err instanceof DocsError && err.status === 404 && err.reason === 'no_site'

export interface Sites {
  /** The site of an organization made or renamed, with its members read in the directory */
  sync(organization: { id: string; name: string }): Promise<void>
  /** Every organization of the directory, for the night; returns the number of failures */
  syncAll(): Promise<{ organizations: number; failures: number }>
}

export const createSites = (deps: { docs: Docs; directory: Directory; logger: Logger }): Sites => {
  const { docs, directory, logger } = deps
  const sync = async (organization: { id: string; name: string }) => {
    await docs.putSite(organization.id, organization.name)
    // Taken before the read: a change the list may miss is newer than it
    const asOf = new Date().toISOString()
    const members =await directory.organizationMembers(organization.id)
    // An organization ldap-rest does not have any more: its deletion comes on its own event
    if (members === null) {
      logger.warn({ organizationId: organization.id }, 'an organization the directory does not have: its members are left')
      return
    }
    // An empty list would empty the site at once: the member events take the last people out one by one
    if (members.length === 0) {
      logger.warn({ organizationId: organization.id }, 'an organization without active member in the directory: its members are left')
      return
    }
    await docs.putSiteMembers(organization.id, members, asOf)
  }
  return {
    sync,
    async syncAll() {
      let failures = 0
      const organizations = await directory.organizations()
      for (const o of organizations) {
        try {
          if (o.deleted) {
            await docs.deleteSite(o.id).catch((err: unknown) => { if (!noSite(err)) throw err })
          } else {
            await sync(o)
          }
        } catch (err) {
          failures++
          logger.warn({ organizationId: o.id, err: (err as Error).message }, 'resync: site failed')
        }
      }
      return { organizations: organizations.length, failures }
    }
  }
}

export const siteRoutes = (deps: { docs: Docs; sites: Sites; logger: Logger }): Record<string, Handler> => {
  const { docs, sites, logger } = deps

  /** A person joins or leaves the site of her organization; a site never made (its event lost) is made then */
  const memberChanged = (kind: 'add' | 'remove'): Handler => async (event) => {
    const m = parse(member, event)
    const email = m.email.toLowerCase()
    const change = kind === 'add' ? { add: [email], remove: [] } : { add: [], remove: [email] }
    try {
      await docs.changeSiteMembers(m.organizationId, change, timeOf(m.timestamp, event))
    } catch (err) {
      if (!noSite(err)) throw err
      if (kind === 'remove') return
      logger.info({ organizationId: m.organizationId }, 'a member of an organization without site: the site is made')
      await sites.sync({ id: m.organizationId, name: '' })
    }
  }

  return {
    [PLATFORM.organizationCreated]: async (event) => {
      const o = parse(organizationCreated, event)
      await sites.sync({ id: o.organizationId, name: o.organization ?? '' })
    },
    [PLATFORM.organizationDeleted]: async (event) => {
      const o = parse(organizationDeleted, event)
      await docs.deleteSite(o.organizationId).catch((err: unknown) => { if (!noSite(err)) throw err })
    },
    [PLATFORM.memberCreated]: memberChanged('add'),
    [PLATFORM.memberEnabled]: memberChanged('add'),
    [PLATFORM.memberDisabled]: memberChanged('remove'),
    [PLATFORM.memberDeleted]: memberChanged('remove')
  }
}
