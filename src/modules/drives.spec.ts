import pino from 'pino'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeDirectory } from '../directory/directory.ts'
import type { Incoming } from '../events/envelope.ts'
import { DRIVE } from '../events/topology.ts'
import { FakeDocs } from '../product/fake.ts'
import { FakeStack } from '../stack/commands.ts'
import { driveWorkspaceRoutes } from './drives.ts'
import { createGrants } from './grants/grants.ts'
import { createPointers } from './pointers/reconcile.ts'
import { createSites } from './sites.ts'

const logger = pino({ level: 'silent' })
const options = { suffix: '.grist', mime: 'application/vnd.twake.grist', folder: 'Grist', app: 'grist-side-service', batchSize: 200 }
const ACME = 'acme.example.net'
const ALICE = 'alice.example.net'
const at = (s: number) => new Date(Date.UTC(2026, 11, 24, 10, 0, s)).toISOString()

const setup = () => {
  const docs = new FakeDocs()
  const stack = new FakeStack()
  const directory = new FakeDirectory()
  const pointers = createPointers({ docs, stack, directory, options, logger })
  const grants = createGrants({ docs, stack, directory, pointers, logger })
  const sites = createSites({ docs, directory, logger })
  const routes = driveWorkspaceRoutes({ docs, grants, sites, logger })
  let n = 0
  const emit = (type: string, payload: unknown, org?: string) => {
    const event: Incoming = { source: 'twake://drive', id: `e${n++}`, type, payload, time: new Date().toISOString(), org }
    return routes[type]!(event)
  }
  return { docs, stack, directory, emit }
}

const created = (extra: object = {}) => ({
  sharing_id: 'team',
  instance: ALICE,
  name: 'Projet Alpha',
  file_ids: ['team-root'],
  members: [
    { member: `https://${ALICE}`, email: 'alice@acme.example.net', status: 'owner' },
    { member: 'https://bob.example.net', email: 'bob@acme.example.net', read_only: true, status: 'ready' }
  ],
  at: at(1),
  ...extra
})

describe('the workspace of a shared drive', () => {
  let t: ReturnType<typeof setup>
  beforeEach(() => {
    t = setup()
    t.directory.orgs.set(ACME, { id: ACME, name: 'Acme', deleted: false, members: ['alice@acme.example.net'] })
  })

  it('is made in the site of the organization of its owner, with the members of the drive', async () => {
    await t.docs.putSite(ACME, 'Acme')
    await t.emit(DRIVE.driveCreated, created(), ACME)
    expect(t.docs.driveWorkspaces.get('team')).toMatchObject({ organizationId: ACME, name: 'Projet Alpha', rootId: 'team-root', state: 'live' })
    expect(t.docs.calls).toContain('putSourceMembers:team:alice@acme.example.net,bob@acme.example.net')
  })

  it('makes the site of the organization first when its own event was lost', async () => {
    await t.emit(DRIVE.driveCreated, created(), ACME)
    expect(t.docs.sites.has(ACME)).toBe(true)
    expect(t.docs.driveWorkspaces.get('team')?.state).toBe('live')
  })

  it('goes in the personal site of an owner without organization', async () => {
    await t.emit(DRIVE.driveCreated, created())
    expect(t.docs.driveWorkspaces.get('team')).toMatchObject({ organizationId: null, ownerEmail: 'alice@acme.example.net' })
  })

  it('is made from the state of a drive too, when its creation was lost', async () => {
    await t.emit(DRIVE.driveState, created(), ACME)
    expect(t.docs.driveWorkspaces.get('team')?.state).toBe('live')
  })

  it('is left alone for a drive without root, whose members are still given', async () => {
    await t.emit(DRIVE.driveState, created({ file_ids: [] }), ACME)
    expect(t.docs.driveWorkspaces.has('team')).toBe(false)
    expect(t.docs.calls).toContain('putSourceMembers:team:alice@acme.example.net,bob@acme.example.net')
  })

  it('is left alone for a file shared alone, and made for a root of an older stack that does not tell its type', async () => {
    await t.docs.putSite(ACME, 'Acme')
    await t.emit(DRIVE.driveCreated, created({ root_type: 'file' }), ACME)
    await t.emit(DRIVE.driveState, created({ root_type: 'file' }), ACME)
    expect(t.docs.driveWorkspaces.has('team')).toBe(false)
    expect(t.docs.calls).toContain('putSourceMembers:team:alice@acme.example.net,bob@acme.example.net')
    await t.emit(DRIVE.driveCreated, created({ sharing_id: 'folder', root_type: 'directory' }), ACME)
    await t.emit(DRIVE.driveCreated, created({ sharing_id: 'older' }), ACME)
    expect([...t.docs.driveWorkspaces.keys()].sort()).toEqual(['folder', 'older'])
  })

  it('never gets a workspace for a file shared alone, whatever events follow without its type', async () => {
    await t.docs.putSite(ACME, 'Acme')
    await t.emit(DRIVE.driveCreated, created({ root_type: 'file' }), ACME)
    await t.emit(DRIVE.driveRemoved, { sharing_id: 'team', instance: ALICE, at: at(3) }, ACME)
    await t.emit(DRIVE.driveRestored, { sharing_id: 'team', instance: ALICE, at: at(4) }, ACME)
    await t.emit(DRIVE.driveDestroyed, { sharing_id: 'team', instance: ALICE, at: at(5) }, ACME)
    expect(t.docs.calls.filter((c) => c.startsWith('putDriveWorkspace'))).toEqual([])
    expect(t.docs.driveWorkspaces.get('team')?.state).not.toBe('live')
  })

  it('stays with its owner when she stops sharing the drive, and goes to the trash with its root later', async () => {
    await t.emit(DRIVE.driveCreated, created(), ACME)
    await t.emit(DRIVE.driveRemoved, { sharing_id: 'team', instance: ALICE, at: at(2), reason: 'revoked' }, ACME)
    expect(t.docs.driveWorkspaces.get('team')?.state).toBe('revoked')
    await t.emit(DRIVE.driveRemoved, { sharing_id: 'team', instance: ALICE, at: at(3), reason: 'trashed' }, ACME)
    expect(t.docs.driveWorkspaces.get('team')?.state).toBe('removed')
    expect(t.docs.calls.filter((c) => c.startsWith('removeDriveWorkspace:'))).toEqual([
      `removeDriveWorkspace:team:${ALICE}:revoked`, `removeDriveWorkspace:team:${ALICE}:trashed`
    ])
  })

  it('passes a removal without reason, from an older stack, to Grist as it is', async () => {
    await t.emit(DRIVE.driveCreated, created(), ACME)
    await t.emit(DRIVE.driveRemoved, { sharing_id: 'team', instance: ALICE, at: at(2) }, ACME)
    expect(t.docs.calls).toContain(`removeDriveWorkspace:team:${ALICE}:-`)
    expect(t.docs.driveWorkspaces.get('team')?.state).toBe('revoked')
  })

  it('is renamed with its drive, and a drive Grist does not know is done with', async () => {
    await t.emit(DRIVE.driveCreated, created(), ACME)
    await t.emit(DRIVE.driveRenamed, { sharing_id: 'team', instance: ALICE, name: 'Projet Beta', at: at(2) }, ACME)
    expect(t.docs.driveWorkspaces.get('team')?.name).toBe('Projet Beta')
    await t.emit(DRIVE.driveRenamed, { sharing_id: 'unknown', instance: ALICE, name: 'Nobody', at: at(2) }, ACME)
    expect(t.docs.calls).toContain(`renameDriveWorkspace:unknown:${ALICE}`)
    await expect(t.emit(DRIVE.driveRenamed, { sharing_id: 'team', instance: ALICE, at: at(3) }, ACME)).rejects.toMatchObject({ name: 'MalformedEventError' })
  })

  it('goes to the trash with its root, is deleted when the drive is destroyed, and never comes back', async () => {
    await t.emit(DRIVE.driveCreated, created(), ACME)
    await t.emit(DRIVE.driveRemoved, { sharing_id: 'team', instance: ALICE, at: at(2), reason: 'trashed' }, ACME)
    expect(t.docs.driveWorkspaces.get('team')?.state).toBe('removed')
    await t.emit(DRIVE.driveState, created({ at: at(3) }), ACME)
    expect(t.docs.driveWorkspaces.get('team')?.state).toBe('removed')
    await t.emit(DRIVE.driveDestroyed, { sharing_id: 'team', instance: ALICE, at: at(4) }, ACME)
    expect(t.docs.driveWorkspaces.get('team')?.state).toBe('destroyed')
  })

  it('comes back out of the trash with the root of its drive, and an answer that there is nothing to restore is final', async () => {
    await t.emit(DRIVE.driveCreated, created(), ACME)
    await t.emit(DRIVE.driveRemoved, { sharing_id: 'team', instance: ALICE, at: at(2), reason: 'trashed' }, ACME)
    await t.emit(DRIVE.driveRestored, { sharing_id: 'team', instance: ALICE, at: at(3) }, ACME)
    expect(t.docs.driveWorkspaces.get('team')?.state).toBe('revoked')
    expect(t.docs.calls).toContain(`restoreDriveWorkspace:team:${ALICE}`)
    await t.emit(DRIVE.driveDestroyed, { sharing_id: 'team', instance: ALICE, at: at(4) }, ACME)
    await t.emit(DRIVE.driveRestored, { sharing_id: 'team', instance: ALICE, at: at(5) }, ACME)
    expect(t.docs.driveWorkspaces.get('team')?.state).toBe('destroyed')
    await t.emit(DRIVE.driveRestored, { sharing_id: 'unknown', instance: ALICE, at: at(5) }, ACME)
    await expect(t.emit(DRIVE.driveRestored, { sharing_id: 'team', at: at(6) }, ACME)).rejects.toMatchObject({ name: 'MalformedEventError' })
  })

  it('names the instance of the drive to Grist when made, removed and destroyed', async () => {
    await t.emit(DRIVE.driveCreated, created(), ACME)
    expect(t.docs.driveWorkspaces.get('team')?.instance).toBe(ALICE)
    await t.emit(DRIVE.driveRemoved, { sharing_id: 'team', instance: ALICE, at: at(2), reason: 'trashed' }, ACME)
    await t.emit(DRIVE.driveDestroyed, { sharing_id: 'team', instance: ALICE, at: at(3) }, ACME)
    expect(t.docs.calls.filter((c) => c.startsWith('removeDriveWorkspace:'))).toEqual([
      `removeDriveWorkspace:team:${ALICE}:trashed`, `removeDriveWorkspace:team:${ALICE}:destroyed`
    ])
    await expect(t.emit(DRIVE.driveRemoved, { sharing_id: 'team', at: at(4) }, ACME)).rejects.toMatchObject({ name: 'MalformedEventError' })
  })

  it('is never made for a drive whose removal came before its creation', async () => {
    await t.emit(DRIVE.driveRemoved, { sharing_id: 'team', instance: ALICE, at: at(2), reason: 'trashed' }, ACME)
    await t.emit(DRIVE.driveCreated, created(), ACME)
    expect(t.docs.driveWorkspaces.get('team')?.state).toBe('removed')
  })

  // The answer of the stack to a describe of a drive its owner revoked
  const ended = (s: number) => created({ ended: true, name: undefined, file_ids: [], members: [], at: at(s) })
  const removals = () => t.docs.calls.filter((c) => c.startsWith('removeDriveWorkspace:'))

  it('is taken back to its owner when the stack tells the drive ended', async () => {
    await t.emit(DRIVE.driveCreated, created(), ACME)
    await t.emit(DRIVE.driveState, ended(2), ACME)
    expect(t.docs.calls).toContain('putSourceMembers:team:')
    expect(removals()).toEqual([`removeDriveWorkspace:team:${ALICE}:revoked`])
    expect(t.docs.driveWorkspaces.get('team')).toMatchObject({ state: 'revoked', at: at(2) })
  })

  it('is left as it is when the end of its drive is told again', async () => {
    await t.emit(DRIVE.driveCreated, created(), ACME)
    await t.emit(DRIVE.driveState, ended(2), ACME)
    await t.emit(DRIVE.driveState, ended(3), ACME)
    expect(removals()).toHaveLength(2)
    expect(t.docs.driveWorkspaces.get('team')).toMatchObject({ state: 'revoked', at: at(2) })
  })

  it('stays in the trash when the end of its drive is told after its root went there', async () => {
    await t.emit(DRIVE.driveCreated, created(), ACME)
    await t.emit(DRIVE.driveRemoved, { sharing_id: 'team', instance: ALICE, at: at(2), reason: 'trashed' }, ACME)
    await t.emit(DRIVE.driveState, ended(3), ACME)
    expect(removals()).toEqual([`removeDriveWorkspace:team:${ALICE}:trashed`, `removeDriveWorkspace:team:${ALICE}:revoked`])
    expect(t.docs.driveWorkspaces.get('team')).toMatchObject({ state: 'removed', at: at(2) })
  })

  it('gives Grist the org_drive of the state of a drive, at its end too', async () => {
    await t.emit(DRIVE.driveState, created({ org_drive: false }), ACME)
    expect(t.docs.driveWorkspaces.get('team')?.orgDrive).toBe(false)
    await t.emit(DRIVE.driveState, created({ ended: true, file_ids: [], members: [], org_drive: true, at: at(2) }), ACME)
    expect(t.docs.driveWorkspaces.get('team')?.orgDrive).toBe(true)
  })

  it('gives Grist no org_drive for an event that has none', async () => {
    await t.emit(DRIVE.driveCreated, created(), ACME)
    expect(t.docs.driveWorkspaces.get('team')?.orgDrive).toBeUndefined()
  })
})

describe('the end of a drive whose state names its owner', () => {
  const owner = { member: `https://${ALICE}`, email: 'alice@acme.example.net', read_only: false, status: 'owner' }
  const ended = (s: number, extra: object = {}) =>
    created({ ended: true, org_drive: false, name: undefined, file_ids: [], members: [], owner, at: at(s), ...extra })
  let t: ReturnType<typeof setup>
  // A document a member made in the drive, which its owner reaches through the drive alone
  beforeEach(async () => {
    t = setup()
    t.docs.addUser('alice', 'alice@acme.example.net', ALICE)
    t.docs.addUser('bob', 'bob@acme.example.net', 'bob.example.net')
    t.docs.addUser('erin', 'erin@acme.example.net', 'erin.example.net')
    t.docs.addDoc('N', 'Notes', { accesses: { erin: 'owner' } })
    t.docs.addGrant('N', { source_kind: 'shared_drive', source_id: 'team', role: 'editor', owner_instance: ALICE })
    await t.emit(DRIVE.driveState, created())
    t.stack.put('bob.example.net', { externalId: 'N', name: 'Notes.grist' })
  })

  it('leaves her the document and its pointer, and takes both from the member', async () => {
    await t.emit(DRIVE.driveState, ended(2))
    expect([t.docs.roleOf('N', 'alice'), t.docs.roleOf('N', 'bob')]).toEqual(['editor', null])
    expect([t.stack.names(ALICE), t.stack.names('bob.example.net')]).toEqual([['Notes.grist'], []])
  })

  it('gives her the pointer at the end of a drive Grist had no list of, where no report names her', async () => {
    t.docs.addDoc('M', 'Minutes', { accesses: { alice: 'owner' } })
    t.docs.addGrant('M', { source_kind: 'shared_drive', source_id: 'unheard', role: 'editor', owner_instance: ALICE })
    await t.emit(DRIVE.driveState, ended(2, { sharing_id: 'unheard' }))
    expect(t.stack.names(ALICE)).toEqual(['Minutes.grist'])
  })

  it('reads the address of the owner, sent with a trailing slash, as her instance', async () => {
    const sent = vi.spyOn(t.docs, 'putSourceMembers')
    await t.emit(DRIVE.driveState, ended(2, { owner: { ...owner, member: `https://${ALICE}/` } }))
    expect(sent.mock.calls[0]![3]).toMatchObject({ workplace_fqdn: ALICE })
  })

  it('gives nothing back to an owner who lost the document since', async () => {
    await t.emit(DRIVE.driveState, ended(2))
    t.docs.docs.get('N')!.accesses.delete('alice')
    for (const s of [2, 1, 3]) await t.emit(DRIVE.driveState, ended(s))
    expect(t.docs.roleOf('N', 'alice')).toBe(null)
  })

  it.each([
    ['without ended', { ended: undefined }],
    ['of an organization', { org_drive: true }]
  ])('ignores the owner of a state %s', async (_, extra) => {
    await t.emit(DRIVE.driveState, ended(2, extra))
    expect(t.docs.roleOf('N', 'alice')).toBe(null)
  })
})
