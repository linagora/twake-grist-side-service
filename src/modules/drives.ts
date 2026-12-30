import { z } from 'zod'
import type { Logger } from 'pino'
import type { Incoming } from '../events/envelope.ts'
import type { Handler } from '../events/router.ts'
import { DRIVE } from '../events/topology.ts'
import type { Docs } from '../product/port.ts'
import { DocsError } from '../product/port.ts'
import { parse } from './docs-events.ts'
import { driveMemberList, type Grants, stateMember } from './grants/grants.ts'
import { timeOf } from './platform-events.ts'
import type { Sites } from './sites.ts'

/**
 * One workspace of Grist per shared drive, from the events of the stack (`pointers.drive_events`): made with the drive,
 * in the site of the organization of its owner, renamed with the drive, left to the owner alone when she stops sharing
 * it, put in the trash of Grist when its root goes to the trash, deleted for good when it is destroyed. The members of
 * the drive reach it through its teams in Grist, which the member events keep.
 */

/** `drive.created` and the reply to `drive.sharing.describe` (`drive.state`) carry the same data */
const driveState = z.object({
  sharing_id: z.string().min(1),
  instance: z.string().min(1),
  name: z.string().optional(),
  file_ids: z.array(z.string()).optional(),
  /** absent from older stacks, whose drives are all folders */
  root_type: z.string().optional(),
  /** in the reply to a describe only: the owner revoked the drive */
  ended: z.boolean().optional(),
  /** in the reply to a describe: an organization owns the drive, not a person */
  org_drive: z.boolean().optional(),
  members: driveMemberList,
  /** beside the empty members of an ended drive of a person */
  owner: stateMember.optional(),
  at: z.string().min(1)
})

/** `instance`: the owner's, which Grist matches against the one that made the workspace */
const driveGone = z.object({ sharing_id: z.string().min(1), instance: z.string().min(1), at: z.string().min(1) })

/** `reason`: revoked, the owner keeps the root and the workspace; trashed, the root is in the trash. Absent before it */
const driveRemoved = driveGone.extend({ reason: z.string().optional() })

const driveRenamed = driveGone.extend({ name: z.string().min(1) })

const noSite = (err: unknown) => err instanceof DocsError && err.status === 404 && err.reason === 'no_site'

export const driveWorkspaceRoutes = (deps: { docs: Docs; grants: Grants; sites: Sites; logger: Logger }): Record<string, Handler> => {
  const { docs, grants, sites, logger } = deps

  const ensure = async (event: Incoming) => {
    const s = parse(driveState, event)
    const at = timeOf(s.at, event)
    // The members first: the documents of the drive must not wait for its workspace
    await grants.driveState({ sharing_id: s.sharing_id, members: s.members, at, ended: s.ended, org_drive: s.org_drive, owner: s.owner })
    // As a revocation, in case its `drive.removed` was lost; Grist ignores it for a drive no longer live
    if (s.ended) {
      await docs.removeDriveWorkspace(s.sharing_id, s.instance, at, false, 'revoked', s.org_drive)
      return
    }
    const rootId = s.file_ids?.[0]
    const ownerEmail = s.members.find((m) => m.status === 'owner')?.email ?? null
    if (!rootId || (!event.org && !ownerEmail)) {
      logger.warn({ sharingId: s.sharing_id }, 'a drive without root or owner: no workspace')
      return
    }
    if (s.root_type === 'file') {
      logger.info({ sharingId: s.sharing_id }, 'a file shared alone: no workspace')
      return
    }
    const drive = { instance: s.instance, organizationId: event.org ?? null, ownerEmail, name: s.name ?? '', rootId, at, orgDrive: s.org_drive }
    try {
      await docs.putDriveWorkspace(s.sharing_id, drive)
    } catch (err) {
      if (!noSite(err) || !event.org) throw err
      logger.info({ organizationId: event.org }, 'a drive of an organization without site: the site is made')
      await sites.sync({ id: event.org, name: '' })
      await docs.putDriveWorkspace(s.sharing_id, drive)
    }
  }

  const removed: Handler = async (event) => {
    const g = parse(driveRemoved, event)
    await docs.removeDriveWorkspace(g.sharing_id, g.instance, timeOf(g.at, event), false, g.reason)
  }

  const destroyed: Handler = async (event) => {
    const g = parse(driveGone, event)
    await docs.removeDriveWorkspace(g.sharing_id, g.instance, timeOf(g.at, event), true)
  }

  // Grist answering that there is nothing to restore (unknown, destroyed, purged) is final: the event is done
  const restore: Handler = async (event) => {
    const g = parse(driveGone, event)
    try {
      await docs.restoreDriveWorkspace(g.sharing_id, g.instance, timeOf(g.at, event))
    } catch (err) {
      if (!(err instanceof DocsError && err.json && [404, 409, 410].includes(err.status))) throw err
      logger.info({ sharingId: g.sharing_id, reason: err.reason }, 'no workspace to restore for this drive')
    }
  }

  // A drive Grist does not know has no workspace to rename: the event is done
  const rename: Handler = async (event) => {
    const r = parse(driveRenamed, event)
    try {
      await docs.renameDriveWorkspace(r.sharing_id, r.instance, r.name, timeOf(r.at, event))
    } catch (err) {
      if (!(err instanceof DocsError && err.json && err.status === 404)) throw err
      logger.info({ sharingId: r.sharing_id }, 'no workspace to rename for this drive')
    }
  }

  return {
    [DRIVE.driveCreated]: ensure,
    [DRIVE.driveState]: ensure,
    [DRIVE.driveRemoved]: removed,
    [DRIVE.driveDestroyed]: destroyed,
    [DRIVE.driveRestored]: restore,
    [DRIVE.driveRenamed]: rename
  }
}
