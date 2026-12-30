/** Every binding of the queue, and nothing arrives without one. */

export const QUEUE = 'twake-grist-side-service'
export const DEAD_LETTER_EXCHANGE = `${QUEUE}.dlx`
export const DELIVERY_LIMIT = 10

/** The events the twake extension of Grist publishes */
export const DOCS = {
  documentCreated: 'com.twake.grist.document.created.v1',
  documentUpdated: 'com.twake.grist.document.updated.v1',
  documentTrashed: 'com.twake.grist.document.trashed.v1',
  documentRestored: 'com.twake.grist.document.restored.v1',
  documentDeleted: 'com.twake.grist.document.deleted.v1',
  accessUpdated: 'com.twake.grist.access.updated.v1',
  accessDeleted: 'com.twake.grist.access.deleted.v1',
  grantCreated: 'com.twake.grist.grant.created.v1',
  grantUpdated: 'com.twake.grist.grant.updated.v1',
  grantDeleted: 'com.twake.grist.grant.deleted.v1'
} as const

export const DRIVE = {
  fileCreated: 'com.twake.drive.file.created.v1',
  fileUpdated: 'com.twake.drive.file.updated.v1',
  fileCopied: 'com.twake.drive.file.copied.v1',
  fileMoved: 'com.twake.drive.file.moved.v1',
  fileTrashed: 'com.twake.drive.file.trashed.v1',
  fileRestored: 'com.twake.drive.file.restored.v1',
  fileDestroyed: 'com.twake.drive.file.destroyed.v1',
  memberAdded: 'com.twake.drive.sharing.member.added.v1',
  memberUpdated: 'com.twake.drive.sharing.member.updated.v1',
  memberRemoved: 'com.twake.drive.sharing.member.removed.v1',
  driveState: 'com.twake.drive.sharing.drive.state.v1',
  driveCreated: 'com.twake.drive.sharing.drive.created.v1',
  driveRemoved: 'com.twake.drive.sharing.drive.removed.v1',
  driveDestroyed: 'com.twake.drive.sharing.drive.destroyed.v1',
  driveRestored: 'com.twake.drive.sharing.drive.restored.v1',
  driveRenamed: 'com.twake.drive.sharing.drive.renamed.v1'
} as const

export const PLATFORM = {
  userCreated: 'user.created',
  groupCreated: 'b2b.group.created',
  groupUpdated: 'b2b.group.updated',
  groupDeleted: 'b2b.group.deleted',
  groupMemberAdded: 'b2b.group.member.added',
  groupMemberRemoved: 'b2b.group.member.removed',
  // ldap-rest publishes it without the b2b. prefix (twake_instance_organization_created_key)
  organizationCreated: 'organization.created',
  organizationDeleted: 'b2b.organization.deleted',
  memberCreated: 'b2b.member.created',
  memberEnabled: 'b2b.member.enabled',
  memberDisabled: 'b2b.member.disabled',
  memberDeleted: 'b2b.member.deleted'
} as const

export interface Binding {
  exchange: string
  routingKey: string
}

export const bindings: Binding[] = [
  // Grist and the stack publish CloudEvents on activity, routing key = type
  ...Object.values(DOCS).map((routingKey) => ({ exchange: 'activity', routingKey })),
  ...Object.values(DRIVE).map((routingKey) => ({ exchange: 'activity', routingKey })),
  { exchange: 'auth', routingKey: PLATFORM.userCreated },
  { exchange: 'b2b', routingKey: 'b2b.group.#' },
  // The site of an organization and its members
  { exchange: 'b2b', routingKey: PLATFORM.organizationCreated },
  { exchange: 'b2b', routingKey: PLATFORM.organizationDeleted },
  { exchange: 'b2b', routingKey: PLATFORM.memberCreated },
  { exchange: 'b2b', routingKey: PLATFORM.memberEnabled },
  { exchange: 'b2b', routingKey: PLATFORM.memberDisabled },
  { exchange: 'b2b', routingKey: PLATFORM.memberDeleted }
]
