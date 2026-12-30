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

## 2026-12-30, [Architecture] A new mail in the directory moves the person in Grist

- Decision: the service listens to `b2b.member.updated` and, for the message of a new mail (`email` and `previousEmail`), asks Grist to move the person to the new e-mail at the date of the message, by its route `POST /twake-service/users/email/`. The account keeps its accesses, so no pointer moves. A message without `previousEmail`, or with an empty `email`, does nothing. A new mail without a readable date is malformed and goes to the dead letter queue: only its date orders it against the other changes. When Grist answers 409 (another account holds the new e-mail), the message goes to the dead letter queue with a warning: the service never merges two accounts. The two users may be two people, when an e-mail changes hands and the messages cross, or one of them may have been made by a member list and never have signed in: the warning asks to check before merging them; if they are two people, nothing was changed, the message stays in the dead letter queue, and what to do then is not decided yet. A `user.created` that Grist refuses with a 409 (its e-mail already leads to the account of another person) also goes to the dead letter queue with a warning: nothing was changed, and what to do then is not decided yet.
- Decided by: following the change of e-mail, Crash-- (CTO), 2026-12-30. The dead letter on a 409 or without a date: an agent session (Claude Code), 2026-12-30, to be confirmed by Crash-- (CTO).
- Why: Grist finds a person by their e-mail, and the directory is the only one to know the former one.
- Scope: Grist serves the route under `/twake-service/`; this service calls it there once it calls Grist under that prefix, so it ships with that change or after it. Deploy the route of Grist, then this service, then the directory that publishes `previousEmail`. A directory first gives a 404 on each change, which ends in the dead letter queue and is to be played again by hand, provided the e-mail has not changed hands meanwhile. A person who signs in under the new e-mail before the message reaches Grist has two accounts: the 409 stays until, once checked to be theirs, they are merged by hand.
