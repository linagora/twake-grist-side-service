# Decisions

Decisions taken on the side service of Grist, oldest first; the entries before 2026-12-16 were taken when it served Docs. Append only: a decision that changes gets a new entry that replaces the old one and cites it. Entry format: the `twake-decisions` skill of [linagora/twake-guidelines](https://github.com/linagora/twake-guidelines/blob/main/skills/twake-decisions/SKILL.md).

Categories: UX, UI, Product, Architecture, Infra, Tech.

## 2026-12-01, [Architecture] A move between drives gives Docs the members of the drive entered

- Decision: when the stack sends `drive_members` with a move into a shared drive, the side service passes them to Docs with the move gesture (`arrived.members`, `arrived.members_as_of`), read as `sharing.drive.state` is. Without them it sends the move as before, and the members come with the state of the drive.
- Decided by: Crash-- (CTO)
- Why: a member of both drives kept the document without a cut nor a second sharing e-mail only when Docs already knew the drive from another document.
- Scope: `drive.file.moved`. A malformed list is logged and left out: the move goes without it, and the state of the drive brings the members.

## 2026-12-02, [Architecture] A drive gets a document from its creation there, against a proof, or from a move

- Decision: the service gives the stack the proof Docs gave with a creation, and gives it back to Docs when the event of that creation brings it. No other event of a file it wrote poses a grant. A refused move goes back into a drive only when the drive holds the document.
- Decided by: agent (orchestrator), to be confirmed by Crash-- (CTO)
- Why: what is in a drive says nothing of who put it there.
- Scope: a proof that is worth nothing, or a document in the trash, is a normal end, logged.

## 2026-12-02, [Product] A gesture is done for who the stack says makes it

- Decision: a gesture in Drive is done in Docs for the owner of the instance or for the member of a drive the stack names. Through a link, or with nobody named, it is not done: the pointer takes back its name, leaves the trash, and a copy goes to the trash.
- Decided by: agent (orchestrator), to be confirmed by Crash-- (CTO)
- Why: a link on a folder gives rights on files, not on documents.
- Scope: rename, trash, restore, move and copy. A stack that does not name who makes a gesture gets none done: it is deployed first.

## 2026-12-10, [Architecture] Only the side service calls ldap-rest, signed with HMAC

- Decision: the side service signs its calls to ldap-rest with HMAC-SHA256 (`LDAP_REST_HMAC_SERVICE_ID`, `LDAP_REST_HMAC_SECRET`). It answers Docs whether a group lies in an organization on `GET /v1/organizations/:org/groups/:group/exists`, behind the bearer `API_TOKEN`, with `{exists}` or a 503.
- Decided by: Crash-- (CTO) for the HMAC and the single caller; agent (orchestrator) for the route, to be confirmed by Crash-- (CTO)
- Why: ldap-rest checks HMAC signatures, and one service holding its key is one key to rotate.
- Scope: the signature is computed with node:crypto, as ldap-rest-client 1.7.0 exports no signer. Docs still poses the group grant itself.

## 2026-12-16, [Architecture] The number of members of a group, for the share dialog of Grist

- Decision: `GET /v1/organizations/:org/groups/:group/members/count`, behind the bearer `API_TOKEN`, gives `{member_count}` from the total of one page of members of ldap-rest; 404 for a group ldap-rest does not have or has deleted (410), or an id longer than 255 characters; 503 when ldap-rest gives no answer. A number is kept 60 s, for the last 1 000 groups asked; an unknown group is not kept, and the same group asked at the same time is asked once.
- Decided by: Crash-- (CTO) for counting from the directory; agent for the route and the cache, to be confirmed by Crash-- (CTO)
- Why: the suggestions of the Workplace count only the contacts of the person who shares, and the dialog asks for each suggestion it shows.
- Scope: a group renamed or changed shows its new number within 60 s.

## 2026-12-16, [Architecture] The role of a person in a document is read in its people

- Decision: Grist has no API on behalf of a person for the service: the role is read in the people of the document from the admin route, by the instance of the person (its host, whatever the scheme), else by her sub. No single account on that instance, or several, is no access.
- Decided by: agent, to be confirmed by Crash-- (CTO)
- Why: the sub of the stack is not the one of Grist, and Grist itself refuses an instance shared by two accounts.
- Scope: the gestures of a member of a drive and the copies.

## 2026-12-24, [Architecture] The commands carry the user of the connection as their AMQP user-id

- Decision: every command on `drive.pointer.batch` and `drive.sharing.describe`, and every message the replay puts back, is published with the AMQP `user-id` set to the user of the `RABBITMQ_URL` connection (guest when the URL names none), read once from the URL.
- Decided by: agent (orchestrator), to be confirmed by Crash-- (CTO)
- Why: the stack (linagora/cozy-stack#5747 to #5750) applies a command only when its user-id is one of `pointers.senders`, and the broker refuses a user-id that is not the connected user. A command without one went to the dead letter queue.
- Scope: that user must be listed in `pointers.senders` of the stack. A replayed message gets the user of the replaying connection, not the one of the first message.

## 2026-12-24, [Architecture] The side service keeps one team site of Grist per organization

- Decision: the service listens to `organization.created`, `b2b.organization.deleted` and `b2b.member.created|enabled|disabled|deleted` on the b2b exchange. It makes the site of an organization with the people ldap-rest gives it (`GET /v1/organizations/:id/users`, active people), makes a person join or leave it by her `email`, and empties it when the organization is deleted, through the `/twake-service/sites/` routes of Grist. A member of an organization without site gets the site made.
- Decided by: Crash-- (CTO)
- Why: Grist keeps organizations apart by itself, and its sites are filled from the directory, the only source of who belongs to an organization.
- Scope: ldap-rest publishes no rename of an organization and no change of e-mail; the night pass reads them. Members are written with a date, as the grants of Docs: `at` is the `timestamp` of the `b2b.member.*` event and `as_of` the time the directory was read, and Grist ignores a change older than the last one about a person. An event without `timestamp` is dated when it is handled, so its retry is not guarded. The site itself is not dated: an `organization.created` delivered again after the deletion brings it back until the night pass. A missing site is the 404 `{"reason":"no_site"}` only: any other 404 is retried. A list Grist refuses as too large is dead lettered and logged. A date more than 5 minutes ahead of the clock of the service is not kept: the time of the event, else the time it is handled, stands for it, so no date outranks every later change. `user.created` joins the site dated by its event too. An empty list of active people is not written: the site keeps its members, and the member events take them out.

## 2026-12-24, [Architecture] One workspace of Grist per shared drive, trashed, restored and deleted with it

- Decision: the service listens to `com.twake.drive.sharing.drive.created.v1`, `.removed.v1`, `.restored.v1` and `.destroyed.v1` on activity. A created drive, or the `drive.state` that answers a describe, gives its members to Grist first, then makes its workspace through `PUT /twake-service/drives/:sharing_id/`: in the site of the organization of `twakeorg`, made first when it is missing, else in the personal site of the owner of the drive. A removed drive puts the workspace in the trash of Grist, a restored one (its root back from the trash of Drive) takes it back out through `POST /twake-service/drives/:sharing_id/restore`, a destroyed one deletes it for good, through `POST /twake-service/drives/:sharing_id/remove`.
- Decided by: Crash-- (CTO), the personal site of an owner without organization and the restoration included (2026-12-25)
- Why: the members of a drive find its documents together in Grist, and create there; Grist follows Drive, whose folder goes to the trash first and can come back from it.
- Scope: needs `pointers.drive_events` on in the stack, or no workspace is ever removed. A lost creation is made again only when a describe is answered for the drive. The destruction is final in Grist, whatever its date. A restoration Grist answers it cannot do (drive unknown, destroyed, or workspace already purged after 30 days) is logged and acknowledged. Every call names the `instance` of the event, which Grist matches against the one that made the workspace. A drive without root, without owner e-mail, or whose `root_type` is `file` (a file shared alone) gets no workspace, only its members. A drive without `root_type` comes from a stack that does not tell it, and is taken for a folder.

## 2026-12-25, [Product] The reason of a removal and the name of a drive go to Grist

- Decision: superseding the removal of 2026-12-24, `drive.removed` passes its `reason` to `POST /twake-service/drives/:sharing_id/remove`: `revoked` (the owner stops sharing, the folder stays in her Drive) leaves the workspace to the owner alone, `trashed` (the folder went to the trash) puts it in the trash of Grist. `com.twake.drive.sharing.drive.renamed.v1` renames the workspace through `POST /twake-service/drives/:sharing_id/rename` (`instance`, `name`, `at`).
- Decided by: Crash-- (CTO), 2026-12-25
- Why: the owner keeps her Grist documents while she keeps the folder, and the members find the workspace under the name of the drive.
- Scope: a removal without reason, from a stack before it, goes to Grist as it is, which keeps the workspace. A rename of a drive Grist does not know (404) is logged and acknowledged.

## 2026-12-28, [Architecture] A move back names the folder of the move it answers

- Decision: the `ensure` that puts a pointer back after a refused move within an instance (a `fileId` and a `dirId`) also names `refusedDirId`, the `dir_id` of `com.twake.drive.file.moved.v1`. No other command carries it.
- Decided by: the session of the cozy-stack pointers (the contract of linagora/cozy-stack#5761)
- Why: the stack puts the pointer back only while it is still in that folder, so a late refusal does not undo a later move.
- Scope: deploy this service before the stack that requires the field. A stack before linagora/cozy-stack#5761 decodes the field without reading it, but it refuses a whole batch that holds a command with a `fileId`, this one or any other the service already sends.

## 2026-12-29, [Architecture] Two entries of one person in a drive keep the stronger right

- Decision: in the full list of the members of a drive (`sharing.drive.state`, a move into a drive), two ready entries with the same e-mail give one member, who can write if one of them can. An entry that is not ready gives no right.
- Decided by: an agent session (Claude Code), 2026-12-29, to be confirmed by Crash-- (CTO)
- Why: Grist keeps one line per e-mail and drive, and writes the list in its order: the last entry won, so a person with a write entry then a read entry lost the write.
- Scope: the members events (`member.added`, `member.updated`, `member.removed`) apply entry by entry; the stack publishes the right that holds for all the entries of one person, same instance or same e-mail, and a removal under each of her e-mails (linagora/cozy-stack#5768), and the full list brings them back in step.

## 2026-12-29, [Architecture] A creation whose creator has no instance in Grist looks them up in the directory

- Decision: when Grist knows no instance for the creator of a document created from Drive, the creation looks it up in the directory by e-mail and writes the pointer where they created it, with the proof. A creator the directory does not know either is brought in step, without the folder.
- Decided by: an agent session (Claude Code), 2026-12-29, to be confirmed by Crash-- (CTO)
- Why: the pointer waited for the next resynchronisation, and the folder a person chose comes first.
- Scope: `document.created` with a placement. A stack without linagora/cozy-stack#5752 refuses that command, as it does for a creator Grist knows.

## 2026-12-29, [Architecture] A drive the stack tells ended keeps its grants and leaves its workspace to its owner

- Decision: on a `drive.state` with `ended: true`, the service gives Grist the empty list of members at `at`, then removes the workspace of the drive with the reason `revoked`. The grants of the drive are kept, without members, and grants without members are not cleaned up for now.
- Decided by: an agent session (Claude Code), 2026-12-29, to be confirmed by Crash-- (CTO)
- Why: the list is dated and guarded as any other, which the removal of a grant is not. The removal of the workspace does what `drive.removed` does, when that event did not come.
- Scope: `ended` is sent in reply to a describe only, so it follows the night pass. Grist ignores the removal for a drive that is no longer live. For a drive Grist never knew, the removal writes one `revoked` row in `twake_drives`, which changes nothing else.

## 2026-12-30, [Product] A copy by a person who reads a document by its link alone differs from Docs (open)

- Decision: not taken. Today a person who reads a Grist document by its link alone has no role of her own: Grist lists her on no document and refuses her a copy, so the copy she makes in Drive goes to the trash. Docs gives her a copy of her own (linagora/twake-docs-side-service#17). Whether Grist does the same is an open question for Crash-- (CTO).
- Decided by: nobody yet, written by an agent session (Claude Code), 2026-12-30; open question for Crash-- (CTO)
- Why: written so that the difference with Docs is known while the question is open. Doing as Docs would change Grist, where the copy reads the role of the person, and this service.
- Scope: copies made in Drive of a Grist document. Nothing changes in the code.

## 2026-12-30, [Architecture] The pointer of a copy is dated when Grist has made the copy

- Decision: the `ensure` that points the file of a copy made in Drive to its new document carries the time it is sent, after Grist answered, not the date of the copy gesture. When the copy was made by an earlier delivery of the message, the name is the title Grist holds, not the name of the event.
- Decided by: an agent session (Claude Code), 2026-12-30, to be confirmed by Crash-- (CTO)
- Why: a full `sync` of the person read before Grist had the copy, so without it, came later than the gesture: the stack destroyed the file of the copy, and the next `sync` made another one in the Grist folder.
- Scope: a name given to the file in Drive before Grist answered is replaced at once by the title of the copy, where the next full `sync` replaced it before. The grant of the drive keeps the date of the gesture.

## 2026-12-30, [Architecture] A drive member who changed e-mail moves in one change

- Decision: a drive member event that carries `previous_email`, different from `email` apart from case, takes the row of the former e-mail in the same change as it adds the new one. When the member leaves the drive, or is invited by e-mail and not in yet, the rows of both e-mails go.
- Decided by: an agent session (Claude Code), 2026-12-30, to be confirmed by Crash-- (CTO)
- Why: Grist keeps one row per e-mail, and the event is what tells that two e-mails stand for one member.
- Scope: the members events of a drive (linagora/cozy-stack#5776). Deploy this service before the stack sends member events with `previous_email`.

## 2026-12-30, [Architecture] The owner named by an ended drive is given apart from its members

- Decision: the `owner` of a `sharing.drive.state` (linagora/cozy-stack#5773) goes to Grist beside the empty list of members, and her pointers are synced as personal ones. It is read on an ended drive of a person only; anywhere else it is ignored.
- Decided by: an agent session (Claude Code), 2026-12-30, to be confirmed by Crash-- (CTO).
- Why: nobody is in an ended drive, and its owner holds its documents by herself.
- Scope: a state without `owner`, from an older stack, is applied as before.

## 2026-12-30, [Architecture] The state of a drive brings its members in step within its documents

- Decision: on `sharing.drive.state`, the members of the drive are brought in step only within the documents Grist reports, and with them the owner an ended drive names apart. A move into a drive with `drive_members` brings them in step at once, within the document moved. No full `sync` of each member is sent.
- Decided by: an agent session (Claude Code), 2026-12-30, to be confirmed by Crash-- (CTO)
- Why: a person in 20 shared drives got the same full list 21 times in one night, and a full list read before a copy existed could destroy the file of that copy.
- Scope: this counts on Grist reporting only the documents whose members changed, a document new to the drive included, and reporting them again when the same state is delivered again (linagora/twake-grist#19). Before that change Grist reports every document of the drive for any list that is not older than its last one, and a state still costs two reads and one message per document. A move without `drive_members` loses nothing: the next state reports the new grant. The night still sends one full `sync` per person.
- Limit: when the state after the one that reported a document is handled first, the same list is not reported again, and a run stopped before its commands left is caught up by the night pass.
