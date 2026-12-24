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
