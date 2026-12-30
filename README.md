# twake-grist-side-service

Keeps the Drive pointers of the Grist documents in step with their accesses. It reads RabbitMQ events and calls Grist (the routes `/twake-service` of its Twake extension), ldap-rest and the locator. It writes to the stack by RabbitMQ commands only. It has no database.

It also keeps one team site of Grist per organization of the Workplace: `organization.created` makes the site with the people ldap-rest gives the organization, `b2b.member.created|enabled|disabled|deleted` make a person join or leave it, and `b2b.organization.deleted` empties it. Members are written with the time of the event (the time the directory was read for a whole list), so Grist ignores a retry older than the last change about a person. The couple HMAC of the service needs to read `GET /v1/organizations` and `GET /v1/organizations/:id/users` of ldap-rest.

And one workspace of Grist per shared drive, which needs `pointers.drive_events` on in the stack: `com.twake.drive.sharing.drive.created.v1` (or the `drive.state` that answers a describe, when the creation was lost) makes it in the site of the organization of the owner (`twakeorg` of the event), or in the personal site of an owner without organization, `drive.renamed.v1` renames it, `drive.removed.v1` leaves it to the owner alone (`reason: revoked`, or no reason) or puts it in the trash of Grist (`reason: trashed`), `drive.restored.v1` (the root of the drive back from the trash of Drive) takes it back out for the owner, and `drive.destroyed.v1` deletes it for good.

## Variables

Required:

- `RABBITMQ_URL`: the user of this URL is the sender the stack sees. Every command and every replayed message carries it as the AMQP `user-id`, and the stack applies a command only when that user is one of its `pointers.senders`
- `GRIST_URL`: Grist, reached directly
- `GRIST_TOKEN`: the token of the admin routes of its Twake extension (`TWAKE_ADMIN_TOKEN` in Grist)
- `LDAP_REST_URL` (with its API prefix)
- `LDAP_REST_HMAC_SERVICE_ID` and `LDAP_REST_HMAC_SECRET`: the requests to ldap-rest are signed with them, so ldap-rest lists `<service id>:<secret>:<label>` in its HMAC credentials
- `API_TOKEN`: the bearer token Grist presents on `GET /v1/organizations/:org/groups/:group/exists` and `GET /v1/organizations/:org/groups/:group/members/count` (kept 60 s), served on `HEALTH_PORT`

Optional, with their defaults in `src/config.ts`:

- `LOCATOR_URL` and `LOCATOR_TOKEN`: the instance of a person nobody else knows
- `RABBITMQ_PREFETCH` (4), `BATCH_SIZE` (199; 200 is accepted and used as 199)
- `APP_SLUG`, `POINTER_SUFFIX`, `POINTER_MIME`, `POINTER_FOLDER`
- `RESYNC_START_DELAY_SECONDS` (60), `RESYNC_INTERVAL_SECONDS` (86400)
- `RESYNC_ONCE`: `true` runs one resynchronisation and exits (see below)
- `LOG_LEVEL`, `HEALTH_PORT`

## Deploying with Grist

- The routes `/twake-service/` of Grist are reached only from inside the cluster: the public ingress of Grist must not serve them.
- Change the ingress first. While moving from the previous version, it hides both `/twake/` and `/twake-service/`, then only `/twake-service/` once the new image runs.
- Deploy this service and the Grist image with the same release: this version calls `/twake-service/` and dates every change of members, which the earlier image does not take.

## Replicas

- Any number of replicas can run: the writes are guarded by dates in Grist and in the stack.
- Each replica runs the resynchronisation at start and every night. With several replicas, set `RESYNC_START_DELAY_SECONDS=0` and `RESYNC_INTERVAL_SECONDS=0` on them, and run the night pass as a scheduled job with `RESYNC_ONCE=true`.

## One resynchronisation

`RESYNC_ONCE=true node dist/main.js` connects, runs one pass, closes and exits. The exit code is 1 when a part of the pass failed.

## Failed messages

- A message whose handler fails is tried again 20 times, with a delay that starts at 1 s and doubles up to 60 s (about 15 minutes in all), then goes to `twake-grist-side-service.dlq`.
- A malformed event goes there at once.
- To put them back where they came from, once the cause is fixed:

  ```
  RABBITMQ_URL=amqp://... node dist/replay-dlq.js
  ```

  The user of `RABBITMQ_URL` needs the right to write on the default exchange (`amq.default` in the write pattern of its permissions). A user limited to the `drive` exchange and the queues of the service is refused (403), and the messages stay in the dead letter queue.

  A pass reads the messages the dead letter queue holds when it starts, once each. Each is published on the queue of the service alone (default exchange, the queue name as routing key), with the user of the connection as its `user-id` (not the one of the dead message), with the exchange and routing key it first came in by, read in `x-death`, in the `x-replayed-from` header, and is removed from the dead letter queue. The other consumers of that exchange do not get it again. A message whose origin is unknown, whose body is not JSON, or that the broker does not take, stays in the queue. One that fails again goes back to the queue's tail and waits for the next pass.
- Handlers are idempotent, and the guards of Grist and of the stack refuse an older gesture, so a replay late changes nothing it should not.

## Checks

`npm run check` runs the types, the tests and the build. The CI runs it on every pull request.

## Image

`ghcr.io/linagora/twake-grist-side-service`, built from the `Dockerfile`: `latest` on each push to `main`, and the tag name on each `v*` tag.
