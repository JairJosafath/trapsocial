# SocialTrap HTTP contract

This is what the relay (step 5), the backend (step 3) and the web app (step 4)
agree on. The types are in `packages/core/src` and exported from
`@socialtrap/core`; this file says what the types cannot: who may call what,
what each endpoint does, and why.

If this file and the types disagree, that is a bug: fix both in one change.
A step that needs something this contract lacks adds it here and to the types,
and says so in its pull request.

Contents: [conventions](#conventions) · [shared records](#shared-records) ·
[filter engine](#the-filter-engine) · [who signs in how](#who-signs-in-how) ·
[relay endpoints](#relay-endpoints) · [app endpoints](#app-endpoints) ·
[push payload](#push-payload) · [choices made here](#choices-made-here)

## Conventions

- **Base URL.** Every path below is relative to one base URL without a
  trailing slash. The backend's setup guide says what it is after a deploy.
  The web app reads it at build time from `VITE_API_URL`; the relay reads it
  from the environment variable `SOCIALTRAP_API_URL`. The backend answers
  cross-origin requests from the web app's origin (CORS) for the `/auth` and
  `/app` paths, allowing the `Authorization` and `Content-Type` headers.
- **Bodies** are JSON in UTF-8, with `Content-Type: application/json`. Fields
  a receiver does not know are ignored, so fields can be added later.
- **Times** are whole seconds since the Unix epoch (`UnixSeconds`), as in the
  design's envelope. Not milliseconds.
- **Path parameters** (`:id`) are percent-encoded by the caller. Group ids
  contain `@`.
- **Success** is `200` with a JSON body, or `204` with none where the table
  says so.
- **Errors** are any other status with an `ApiErrorBody`:

  ```json
  {
    "error": { "code": "invalid", "message": "…", "problems": ["name must be a non-empty string"] }
  }
  ```

  | Status | `code`         | When                                                                         |
  | ------ | -------------- | ---------------------------------------------------------------------------- |
  | 400    | `invalid`      | The request is not what this file describes. `problems` lists what is wrong. |
  | 401    | `unauthorized` | No token, or one that is unknown, expired or replaced.                       |
  | 404    | `notFound`     | No such route, message, person, group, rule or command.                      |
  | 409    | `conflict`     | The request does not fit the current state.                                  |
  | 413    | `tooLarge`     | The request body is too large.                                               |
  | 429    | `rateLimited`  | Too many attempts; try again later.                                          |
  | 500    | `internal`     | The backend failed.                                                          |

  A caller treats an error without this body (a gateway's own 5xx, a timeout)
  like `internal`.

- **Route names.** `ROUTES` in `@socialtrap/core` holds every method and path
  under the name used in the tables below.

## Shared records

All in `@socialtrap/core`.

### Message (`message.ts`)

`NormalisedMessage` is what a normaliser produces and the filter engine takes.
`Message` adds `verdict` and `seen` (design 5.4). `StoredMessage` adds `key`,
the backend's opaque name for the message in the app API.

| Field         | Notes                                                                                                                                                                              |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform`    | `whatsapp`, `email`, `instagram`, `linkedin`, `facebook`.                                                                                                                          |
| `account`     | Which linked account it arrived on; equal to the envelope's `account`.                                                                                                             |
| `id`          | The platform's own message id. Unique within `platform` + `account`.                                                                                                               |
| `sender.id`   | WhatsApp: the number in international form, `+15550123456`. Email: the address. Where a platform gives no stable id (LinkedIn and Facebook notification emails): the display name. |
| `sender.name` | The display name; the id when there is none.                                                                                                                                       |
| `chat`        | `type` is `direct` or `group`; `id` is the platform's chat id (for a direct chat, the sender's id); `name` is optional.                                                            |
| `kind`        | `message` or `call`.                                                                                                                                                               |
| `subject`     | Email only.                                                                                                                                                                        |
| `text`        | Text only. Media is a placeholder such as `[photo]` plus its caption.                                                                                                              |
| `labels`      | Gmail accounts only.                                                                                                                                                               |
| `receivedAt`  | `UnixSeconds`.                                                                                                                                                                     |
| `openLink`    | Optional link that opens the chat in the original app.                                                                                                                             |
| `verdict`     | `{ pass, reason }`. The app shows `reason` as it is.                                                                                                                               |
| `seen`        | Whether the owner has seen it.                                                                                                                                                     |

### Envelope (`envelope.ts`)

```json
{
  "id": "whatsapp:+15550123456:3EB0C431C26A1916E07A",
  "source": "whatsapp",
  "account": "+15550123456",
  "receivedAt": 1765300000,
  "raw": {}
}
```

- `source` is where the raw payload came from, not the platform: `whatsapp`,
  `email`, `matrix` (the bridge trial). A fourth source, `instagram`, is
  never sent by the relay; the ingest handler would wrap Meta's webhook items
  in it.
- `account` for WhatsApp is the linked number in international form with a
  `+`; for email, the address as it was linked, in lower case.
- `raw` is what the source delivered, untouched. Its shape per source is
  pinned down by the step that builds the source, together with that source's
  normaliser: see "Email raw payload" and "WhatsApp raw payload" below.
- `id` is new compared with the design. The sender of the envelope chooses
  it, and the same item always gets the same id, also when it is sent again
  after a failure or a restart. Ingest uses it to be idempotent before it has
  parsed anything. Build it from the source's own identifiers where they
  exist (`<source>:<account>:<the source's message id>`); otherwise give the
  item a UUID once, when it is first written to the relay's queue. At most
  200 characters.

### Email raw payload (`email/raw.ts`)

What the relay's mail source puts in `raw` (design 5.1: "an email's headers
and text parts"), and what the email normaliser reads:

```json
{
  "mailbox": "INBOX",
  "uidValidity": "7",
  "uid": 42,
  "internalDate": 1765299000,
  "size": 48211,
  "headers": "From: Jane Doe <jane@example.com>\r\nSubject: Lunch\r\n\r\n",
  "parts": [
    {
      "part": "1.1",
      "type": "text/plain",
      "parameters": { "charset": "utf-8" },
      "encoding": "quoted-printable",
      "size": 50,
      "body": "Gr=C3=BC=C3=9Fe, Jane"
    },
    { "part": "1.2", "type": "text/html", "size": 301744, "body": "<html>…", "truncated": true }
  ],
  "gmail": { "labels": ["\\Important", "Receipts"], "msgId": "…", "threadId": "…" }
}
```

- It is what the mail server delivered, untouched: nothing is decoded. A mail
  is bytes, and one mail can hold several character sets, so `headers` and
  every `body` are **byte strings**: one character per byte, each a code
  point from 0 to 255. Most mail is 7-bit and reads as it is. The normaliser
  removes the transfer encoding (`encoding`) and decodes the character set
  (`parameters.charset`).
- `headers` is the message's whole header block (RFC 5322), at most the first
  32 KiB of it.
- `parts` holds at most one `text/plain` and one `text/html` part: the first
  of each in the message that is not an attachment, found from the server's
  `BODYSTRUCTURE`. At most the first 64 KiB of the plain part and 128 KiB of
  the HTML part are fetched. Attachments and every other part are never
  fetched. `part` is the IMAP part number, `size` the part's full size on the
  server.
- `truncated` (and `headersTruncated`) say that only the beginning is there.
  After fetching, the relay cuts further if the envelope would still be over
  256 KiB as JSON: the HTML part first, then the plain part, then the headers.
- `mailbox`, `uidValidity` and `uid` say where the message sits (IMAP);
  `internalDate` is when the mail server received it; `size` is the whole
  message, attachments included.
- `gmail` is there only for a server with Gmail's IMAP extension
  (`X-GM-EXT-1`): `labels` are `X-GM-LABELS` as IMAP gives them, system labels
  with their backslash (`\Important`). Which labels a real account exposes is
  one of the owner's manual checks.
- The envelope `id` is `email:<account>:<uidValidity>-<uid>`.

What the normaliser makes of it (`normaliseEmail`):

| Message field | From                                                                                                                  |
| ------------- | --------------------------------------------------------------------------------------------------------------------- |
| `platform`    | `email`. Step 8 turns notification emails into `linkedin`, `facebook`, `instagram` messages, building on `readEmail`. |
| `id`          | `Message-ID` without its angle brackets; without a usable one, `<uidValidity>-<uid>`.                                 |
| `sender`      | The first address of `From` (else of `Sender`), in lower case, and its display name; the address when it has no name. |
| `chat`        | `direct`, with the sender's address as `id`.                                                                          |
| `subject`     | Decoded (RFC 2047), on one line; left out when empty.                                                                 |
| `text`        | The plain part; when there is none or it is empty, the HTML part with its tags stripped. A cut text ends in `[…]`.    |
| `labels`      | `gmail.labels`, unchanged; absent for accounts that are not Gmail.                                                    |
| `receivedAt`  | `internalDate`; the envelope's `receivedAt` when it is missing.                                                       |

A mail whose `From` is the account's own address is skipped as `fromOwner`.
`openLink` is not set for email.

### WhatsApp raw payload (`whatsapp/raw.ts`)

What the relay's WhatsApp source puts in `raw`: what Baileys (7.2, the
open-source client, design 5.1) delivered, as JSON. It is one of two
objects.

A **message**, Baileys' `WAMessage` from its `messages.upsert` event:

```json
{
  "key": {
    "remoteJid": "15550123456@s.whatsapp.net",
    "fromMe": false,
    "id": "3EB0C431C26A1916E07A"
  },
  "messageTimestamp": 1765299990,
  "pushName": "Jane",
  "message": { "conversation": "Lunch at noon?" }
}
```

A **call**, Baileys' `WACallEvent` from its `call` event:

```json
{
  "chatId": "15550123456@s.whatsapp.net",
  "from": "15550123456@s.whatsapp.net",
  "id": "A1B2C3D4E5F6",
  "date": "2025-12-09T17:06:35.000Z",
  "isVideo": false,
  "status": "offer",
  "offline": false
}
```

- Untouched except for what JSON cannot hold: bytes (media keys, hashes,
  thumbnails) are left out, protobuf `Long` numbers are plain numbers, a
  `Date` is ISO 8601. Media is never downloaded.
- `key.remoteJid` is the chat: `<number>@s.whatsapp.net` for a person,
  `<id>@g.us` for a group, `<id>@lid` for a person WhatsApp addresses by a
  hidden id. In a group, `key.participant` is the sender.
- A hidden id comes with the number where it is known: Baileys fills
  `key.remoteJidAlt`, `key.participantAlt` and `callerPn`, and where it did
  not, the relay fills them from the pairs Baileys keeps on the Pi (it asks
  WhatsApp nothing).
- The relay forwards every message with content of both kinds of
  `messages.upsert`: `notify` (new) and `append` (arrived while the relay was
  away). It does not forward stubs without `message` (a message not
  decrypted yet carries the same id as the decrypted one that follows). Of a
  call it forwards only the update with `status: "offer"` (it comes in).
  Deciding what is a message is left to the normaliser.
- A payload that would be over 256 KiB as an envelope loses its quoted
  messages (`contextInfo`), then has its longest texts cut with `[…]`.
- The envelope `id` is `whatsapp:<account>:<key.id>` for a message and
  `whatsapp:<account>:call/<id>` for a call. `account` is the linked number,
  `+15550123456`.

What the normaliser makes of it (`normaliseWhatsApp`):

| Message field | From                                                                                                                                                                                          |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform`    | `whatsapp`.                                                                                                                                                                                   |
| `id`          | `key.id`; for a call, the call `id`.                                                                                                                                                          |
| `sender`      | `id`: the number, `+15550123456`, from the `…Alt` field, else the address itself; a hidden id with no known number stays `<id>@lid`. `name`: `pushName`, else `verifiedBizName`, else `id`.   |
| `chat`        | A group (`@g.us`): `group` with the group's address as `id`, as `whatsapp.listGroups` returns it. Otherwise `direct` with the sender's `id`.                                                  |
| `kind`        | `message`; `call` for a call.                                                                                                                                                                 |
| `text`        | `conversation`, `extendedTextMessage.text`, or a placeholder for other content with its caption: `[photo] caption`, `[voice message]`, `[document] name`, …; `[voice call]` / `[video call]`. |
| `openLink`    | `https://wa.me/<number>` for a direct chat with a known number; not set in groups.                                                                                                            |
| `receivedAt`  | `messageTimestamp` (call: `date`); the envelope's `receivedAt` when it is missing.                                                                                                            |

Skipped: `fromOwner` for `key.fromMe` and for the account's own number;
`notAMessage` for status updates (`status@broadcast`), channels
(`@newsletter`), call updates other than `offer`, and content that is no
message (reactions, edits, deletions, poll votes, protocol messages, stubs).
Content the normaliser has no name for becomes `[message]`, so nothing a
person sent goes missing.

### People, groups, rules (`settings.ts`)

- **Person**: `id` (given by the backend), `name`, `identities`. An
  **identity** is `{ platform, kind, value }`:
  - `kind: "id"` is compared with `sender.id`: a WhatsApp number, an email
    address, an Instagram account.
  - `kind: "name"` is compared with `sender.name`: for the platforms whose
    notification emails carry only a display name (LinkedIn, Facebook). A
    display name can be imitated by anyone, so the app should offer `name`
    only where no id exists.
- **Group**: `{ platform, id, name, allowed }`. `id` equals `chat.id` of the
  group's messages. Groups are not created through the API. The backend adds
  one, not allowed, when a `whatsapp.listGroups` command returns it or when a
  message from an unknown group arrives; it keeps `name` up to date from both.
- **Rule**: `id` (given by the backend), `name`, `enabled`, `match`
  (`all` or `any`), `conditions`. A **condition** is `{ field, op, value }`.
  - Fields: `platform`, `account`, `sender.id`, `sender.name`, `chat.type`,
    `chat.id`, `chat.name`, `kind`, `subject`, `text`, `labels`.
  - `value` is one string for `is`, `isNot`, `contains`, `startsWith`,
    `endsWith`, `matches`, and a list of strings for `in`, `containsAny`.
  - `enabled` is new compared with the design, so onboarding's starter rules
    can be "switched on". A rule that is off is kept in its place and never
    matches.

`PersonInput` and `RuleInput` are the same records without `id`: what the app
sends. `parsePersonInput` and `parseRuleInput` check them and are what the
backend uses to answer `invalid`; the web app can use them to check a form
before sending. Limits (`LIMITS`): names 100 characters, 50 identities per
person, 1 to 20 conditions per rule, 50 strings in a list value, 500
characters per value. A `matches` value must be a valid JavaScript regular
expression. `enabled` may be left out of a rule and is then `true`.

`STARTER_RULES` are the rules onboarding offers. They are `RuleInput`s the
app shows; nothing is stored until the owner creates one with
`POST /app/rules`.

## The filter engine

`evaluate(message, { people, groups, rules })` returns the verdict. It is
pure and never throws. The backend calls it at ingest with all people, all
groups and the rules in the owner's order. First match wins:

| Step | When                                                    | Verdict                                      |
| ---- | ------------------------------------------------------- | -------------------------------------------- |
| 0    | `kind` is `call` and the caller is a listed person      | pass, `missed call: <person name>`           |
| 0    | `kind` is `call`, anyone else                           | no pass, `call from someone not on the list` |
| 1    | group message, group unknown or not allowed             | no pass, `group not allowed`                 |
| 2    | group message, group allowed                            | pass, `group: <group name>`                  |
| 3    | the sender matches an identity of a listed person       | pass, `person: <person name>`                |
| 4    | the first enabled rule, in order, whose conditions hold | pass, `rule: <rule name>`                    |
| 5    | nothing matched                                         | no pass, `no match`                          |

- **Calls** are decided by the caller alone. Groups and rules do not apply to
  a call, so a rule on `kind is call` passes nothing. This is the design's
  "a call from a listed person passes; other calls do not".
- **Group lookup** is by `platform` and `chat.id`.
- **Identities.** WhatsApp ids are compared by their digits, so
  `+1 555 0123 456`, `15550123456` and `15550123456@s.whatsapp.net` are one
  sender. Other ids are compared as text without case. Names are compared
  without case and with runs of white space as one space. An identity whose
  value comes out empty matches no one.
- **Conditions.** Comparisons ignore case. `is`, `isNot` and `in` also ignore
  white space around the value. `matches` is a JavaScript regular expression
  with the `i` flag, searched anywhere in the value unless it is anchored.
  `subject`, `chat.name` and `labels` can be absent, and `labels` has several
  values: every operator except `isNot` holds when at least one value
  satisfies it, so it does not hold for an absent field; `isNot` holds when no
  value equals the wanted one, so it holds for an absent field.
- **Nothing throws.** A bad regular expression, an empty value, an unknown
  field or operator, or a value of the wrong shape makes the condition not
  hold. A rule without conditions matches nothing.
- `ruleMatches(rule, message)` is step 4 for one rule; the rule test uses it.

Changing people, groups or rules does not change the verdicts of messages
already stored.

## Who signs in how

There are two callers and two secrets. Neither can do the other's job: the
relay's secret is refused on `/app`, the session token on `/relay`. Both go in
the `Authorization: Bearer <value>` header. There is no sign-up and no second
user.

### The owner: one password, a session token

1. The owner's password is set when the backend is deployed (the backend's
   setup guide says how). The backend stores only a salted, slow hash of it
   (scrypt from `node:crypto`). No endpoint creates an account or changes the
   password.
2. `POST /auth/sign-in` with the password returns a random session token and
   its expiry. The backend stores only a hash of the token.
3. The web app keeps the token on the phone and sends it with every `/auth`
   and `/app` request other than sign-in.
4. A session lasts 90 days from its last use: every authenticated request may
   push `expiresAt` out again. `POST /auth/sign-out` ends it at once.
5. After 5 wrong passwords within 15 minutes, sign-in answers `rateLimited`
   (429) until 15 minutes have passed, also for the right password.
6. On `401` anywhere, the app drops its token and shows the sign-in screen.

### The relay: paired once with a code, then a secret

1. In the app the owner asks for a pairing code: `POST /app/relay/pairing`.
   The code is 8 characters from `ABCDEFGHJKMNPQRSTUVWXYZ23456789`, works
   once and for 10 minutes. Asking again replaces a code not yet used.
2. During the relay's setup on the Pi the owner types the code. The relay
   calls `POST /relay/pair` with it and gets a random secret of at least 32
   bytes, which it keeps on the Pi's disk. The backend stores only a hash.
3. Every other `/relay` request carries the secret.
4. There is one relay. Pairing again replaces the secret, and the relay
   paired before gets `401`. A relay that gets `401` stops sending, keeps its
   queue, and says in its log that it has to be paired again.
5. `POST /relay/pair` answers `401` for a wrong, used or expired code, and
   `429` after 5 wrong codes within 15 minutes.

## Relay endpoints

| Name            | Method and path                   | Body → response                          |
| --------------- | --------------------------------- | ---------------------------------------- |
| `pairRelay`     | `POST /relay/pair`                | `PairRelayRequest` → `PairRelayResponse` |
| `ingest`        | `POST /relay/envelopes`           | `IngestRequest` → `IngestResponse`       |
| `heartbeat`     | `POST /relay/heartbeat`           | `HeartbeatRequest` → `HeartbeatResponse` |
| `commandResult` | `POST /relay/commands/:id/result` | `CommandResultRequest` → `204`           |
| `relayAccounts` | `GET /relay/accounts`             | → `RelayAccountsResponse`                |

### `POST /relay/envelopes`: ingest

```json
{
  "envelopes": [
    {
      "id": "…",
      "source": "email",
      "account": "owner@example.com",
      "receivedAt": 1765300000,
      "raw": {}
    }
  ]
}
```

- At most 25 envelopes per request (`INGEST_LIMITS`), in the order they were
  received. The backend handles them in that order.
- One envelope is at most 256 KiB as UTF-8 JSON. The relay makes an item fit
  before it queues it (for email: by cutting the HTML part first, then the
  text part); the limit keeps a raw payload inside one DynamoDB item.
- The response has one result per envelope, in order:

  ```json
  { "results": [{ "id": "…", "status": "accepted" }] }
  ```

  | `status`    | Meaning                                                                            | The relay then                                                     |
  | ----------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
  | `accepted`  | Stored.                                                                            | removes it from its queue                                          |
  | `duplicate` | An envelope with this id was stored before; nothing changed.                       | removes it from its queue                                          |
  | `rejected`  | It will never be accepted: not a valid envelope, or too large. `problem` says why. | moves it to a "rejected" folder on disk and does not send it again |

- `accepted` means the raw payload is stored. What happens next is the
  backend's business and is not reported to the relay: normalise, drop if the
  owner sent it or it is not a message, filter, store, push. An envelope whose
  source has no normaliser yet, or whose payload a normaliser cannot read, is
  still `accepted`: the raw payload is kept and can be replayed after a fix.
- The same message arriving in two envelopes with different ids is stored
  once: the backend also keys messages on `platform` + `account` + `id`.
- A response that is not `200` (network failure, `5xx`, `429`) means nothing
  in the request is known to be stored. The relay keeps everything, waits
  (1 s, doubling to at most 5 minutes) and sends the same envelopes again, in
  order. `401`: see pairing. `400` or `413` for the whole request means the
  relay built a bad request (more than 25 envelopes, not JSON): it sends the
  envelopes one per request to find the one at fault.

### `POST /relay/heartbeat`: alive, connection status, and commands

One call does three things, so the relay makes one kind of regular request:
it says the relay is alive, it reports every connection, and its response
carries the commands waiting for the relay.

```json
{
  "version": "0.1.0",
  "startedAt": 1765290000,
  "queued": 0,
  "connections": [
    {
      "source": "whatsapp",
      "account": "+15550123456",
      "state": "connected",
      "since": 1765290012,
      "lastItemAt": 1765299990
    },
    {
      "source": "email",
      "account": "owner@example.com",
      "state": "failed",
      "since": 1765295000,
      "error": { "code": "authFailed", "message": "The mail server refused the password." }
    }
  ]
}
```

- `connections` lists every connection the relay holds or is trying to set
  up; a connection that is gone (unlinked) is simply no longer listed.
  `account` is the envelope `account` of what the connection delivers.
- `state`: `connecting` (being set up, or reconnecting by itself),
  `connected`, or `failed` (stopped until the owner does something). `failed`
  has an `error` with a `code`: `authFailed` (the mail server refused the
  address or password), `loggedOut` (WhatsApp unlinked the device),
  `unreachable`, or `failed`; and a `message` for the owner to read.
- A short network drop is `connecting`, not `failed`: the backend sends a
  push when a connection becomes `failed` (design 5.6), so the relay reports
  `failed` only when retrying by itself will not help.

```json
{
  "commands": [
    {
      "id": "c-1",
      "type": "whatsapp.pair",
      "payload": { "phoneNumber": "+15550123456" },
      "createdAt": 1765300000
    }
  ],
  "nextInSeconds": 3
}
```

- `commands` are all commands still `pending`, oldest first. A command stays
  in every response until its result arrives or it expires, so the relay
  remembers the ids it is working on or has answered and does not run one
  twice.
- `nextInSeconds` says when to send the next heartbeat. The relay obeys it,
  kept within 1 to 300; it also sends one at once when a connection changes
  state. If a heartbeat fails, it tries again after 30 seconds.
- The backend chooses `nextInSeconds`: **30** normally, and **3** while a
  command is pending or the app made an `/app` request in the last 2 minutes
  (the owner may be about to link something). One request every 30 seconds
  is about 86 000 a month, inside Lambda's permanent free allowance.
- The relay is **online** for the app when the last heartbeat is at most 90
  seconds old. The watchdog (design 5.6) sends its push when the last
  heartbeat is more than 10 minutes old.

### Commands

The app asks for a command (`POST /app/commands`), the relay receives it in a
heartbeat response and answers with `POST /relay/commands/:id/result`.

| `type`                | `payload`                                     | `result` when it worked      | What the relay does                                                                                                                                 |
| --------------------- | --------------------------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mail.link`           | `{ address, host, port, username, password }` | `{}`                         | Logs in over IMAP with TLS. Answers when the login has worked or failed, then listens.                                                              |
| `mail.unlink`         | `{ address }`                                 | `{}`                         | Stops listening and forgets the account.                                                                                                            |
| `whatsapp.pair`       | `{ phoneNumber }` in international form       | `{ pairingCode }`            | Starts linking and answers with the code as soon as it exists. Whether the owner entered it shows in the `whatsapp` connection of later heartbeats. |
| `whatsapp.unlink`     | `{}`                                          | `{}`                         | Logs the linked device out and deletes the session.                                                                                                 |
| `whatsapp.listGroups` | `{}`                                          | `{ groups: [{ id, name }] }` | Lists the groups the owner is in. `id` is the group's `chat.id`.                                                                                    |

The result request is one of:

```json
{ "ok": true, "result": { "pairingCode": "ABCD-1234" } }
```

```json
{
  "ok": false,
  "error": { "code": "authFailed", "message": "The mail server refused the password." }
}
```

- Error codes: `authFailed`, `unreachable`, `notLinked` (nothing to unlink
  or to list), `unsupported` (this relay does not know the type), `failed`.
  `message` is shown to the owner.
- A relay answers a type it does not know with `unsupported`, so the app
  shows an error instead of waiting.
- A command without a result 5 minutes after it was created is `expired`.
  A result for a command that is not `pending`, or that does not exist,
  answers `204` or `404` and changes nothing; the relay does not retry it.
- What the backend does with a result:
  - `mail.link`: it stores the account settings, encrypted, when the command
    is created, and deletes them again if the command fails or expires.
  - `mail.unlink` and `whatsapp.unlink`: it forgets the account when the
    command is created. If the command fails with `notLinked`, that is fine.
  - `whatsapp.listGroups`: it adds unknown groups, not allowed, and updates
    names.

### `GET /relay/accounts`

```json
{
  "mail": [
    {
      "address": "owner@example.com",
      "host": "imap.example.com",
      "port": 993,
      "username": "owner@example.com",
      "password": "…"
    }
  ]
}
```

Every mail account that is linked, with its password. The relay calls this
when it starts and connects to each; it does not keep mail passwords on the
Pi's disk (design 5.10). Accounts whose `mail.link` command is still pending
are not included: they arrive as the command. The WhatsApp session lives on
the Pi, so there is nothing to fetch for it.

## App endpoints

All need the session token, except sign-in.

| Name                 | Method and path                 | Body → response                                    |
| -------------------- | ------------------------------- | -------------------------------------------------- |
| `signIn`             | `POST /auth/sign-in`            | `SignInRequest` → `SignInResponse`                 |
| `signOut`            | `POST /auth/sign-out`           | → `204`                                            |
| `status`             | `GET /app/status`               | → `StatusResponse`                                 |
| `listMessages`       | `GET /app/messages`             | query `ListMessagesQuery` → `ListMessagesResponse` |
| `getMessage`         | `GET /app/messages/:key`        | → `MessageResponse`                                |
| `markSeen`           | `POST /app/messages/seen`       | `MarkSeenRequest` → `MarkSeenResponse`             |
| `listPeople`         | `GET /app/people`               | → `PeopleResponse`                                 |
| `createPerson`       | `POST /app/people`              | `PersonRequest` → `PersonResponse`                 |
| `updatePerson`       | `PUT /app/people/:id`           | `PersonRequest` → `PersonResponse`                 |
| `deletePerson`       | `DELETE /app/people/:id`        | → `204`                                            |
| `listGroups`         | `GET /app/groups`               | → `GroupsResponse`                                 |
| `updateGroup`        | `PUT /app/groups/:platform/:id` | `UpdateGroupRequest` → `GroupResponse`             |
| `listRules`          | `GET /app/rules`                | → `RulesResponse`                                  |
| `createRule`         | `POST /app/rules`               | `RuleRequest` → `RuleResponse`                     |
| `updateRule`         | `PUT /app/rules/:id`            | `RuleRequest` → `RuleResponse`                     |
| `deleteRule`         | `DELETE /app/rules/:id`         | → `204`                                            |
| `reorderRules`       | `PUT /app/rules/order`          | `ReorderRulesRequest` → `RulesResponse`            |
| `testRule`           | `POST /app/rules/test`          | `TestRuleRequest` → `TestRuleResponse`             |
| `createCommand`      | `POST /app/commands`            | `CommandRequest` → `CommandResponse`               |
| `getCommand`         | `GET /app/commands/:id`         | → `CommandResponse`                                |
| `createRelayPairing` | `POST /app/relay/pairing`       | → `RelayPairingResponse`                           |
| `getPushKey`         | `GET /app/push/key`             | → `PushKeyResponse`                                |
| `subscribePush`      | `PUT /app/push/subscription`    | `PushSubscriptionRequest` → `204`                  |
| `unsubscribePush`    | `POST /app/push/unsubscribe`    | `PushEndpointRequest` → `204`                      |
| `testPush`           | `POST /app/push/test`           | `PushEndpointRequest` → `204`                      |

### Sign-in

`POST /auth/sign-in` `{ "password": "…" }` → `{ "token": "…", "expiresAt": 1773076000 }`.
A wrong password is `401`. See [who signs in how](#who-signs-in-how).

### `GET /app/status`

```json
{
  "now": 1765300030,
  "relay": {
    "paired": true,
    "online": true,
    "lastHeartbeatAt": 1765300021,
    "version": "0.1.0",
    "startedAt": 1765290000,
    "queued": 0
  },
  "connections": [
    {
      "source": "whatsapp",
      "account": "+15550123456",
      "state": "connected",
      "since": 1765290012,
      "lastItemAt": 1765299990
    }
  ],
  "unseenPassed": 2,
  "pushSubscriptions": 1
}
```

- The app calls this when it opens and every few seconds while a linking or
  status screen is showing. It is also the cheap way to find out whether the
  stored token still works.
- `relay.paired` is false until a relay has been paired; the other `relay`
  fields are absent until the first heartbeat. `online`: see heartbeat.
- `connections` is the last heartbeat's list. A linked mail account the relay
  has not reported yet is added as `connecting`. When the relay is not
  online the list is still the last one reported; the app shows it as stale
  using `relay.online` and `lastHeartbeatAt`.
- `now` is the backend's clock, so the app can say "3 minutes ago" without
  trusting the phone's clock.
- `pushSubscriptions` is how many subscriptions the backend holds. Whether
  _this phone's_ subscription is among them is not asked: the app sends its
  subscription with `PUT /app/push/subscription` every time it opens, which
  repairs a lapsed one (see push).

### Messages

`GET /app/messages?list=passed&limit=50&cursor=…`

- `list` is required: `passed` (the verdict passes) or `other` (everything
  else). `limit` is 1 to 100 and 50 when left out.
- Newest first by `receivedAt`. `nextCursor` is present when there are older
  messages; pass it back as `cursor` for the next page. A cursor is opaque
  and belongs to the `list` it came from.
- Each item is a `MessageListItem`: a `StoredMessage` whose `text` is cut to
  300 characters (`LIST_TEXT_LENGTH`), with `textTruncated` saying whether it
  was. `GET /app/messages/:key` returns the whole message.
- `unseenPassed` is the number for the icon badge.

`POST /app/messages/seen` with `{ "keys": ["…"] }` marks those messages seen
(unknown keys are ignored); with `{ "allPassed": true }` it marks every
passed message seen. The response is the new `unseenPassed`. Opening a
message does not mark it seen by itself: the app calls this.

Messages cannot be changed or deleted through the API. The backend deletes
raw payloads and messages 90 days after they arrived (design 5.4).

### People

- `GET /app/people` → all people, ordered by name.
- `POST /app/people` with a `PersonInput` → the person with its new `id`.
- `PUT /app/people/:id` replaces name and identities.
- `DELETE /app/people/:id`.
- The body is checked with `parsePersonInput`; `invalid` carries its
  problems. The stored person has the trimmed values it returns.

### Groups

- `GET /app/groups` → all groups the backend knows of, ordered by name.
- `PUT /app/groups/:platform/:id` with `{ "allowed": true }` allows or
  disallows one. Nothing else about a group can be changed. `404` for a
  group the backend has not seen.
- To fill the list before any group message has arrived, the app sends the
  `whatsapp.listGroups` command and reads the groups again when it is done.

### Rules

- `GET /app/rules` → all rules in the owner's order.
- `POST /app/rules` with a `RuleInput` adds a rule at the end.
- `PUT /app/rules/:id` replaces a rule and keeps its place.
- `DELETE /app/rules/:id`.
- `PUT /app/rules/order` with `{ "ids": […] }` sets the order. `ids` must
  hold the id of every rule exactly once, otherwise `409 conflict` (the app
  then reads the rules again). The response is the rules in the new order.
- Bodies are checked with `parseRuleInput`.

`POST /app/rules/test`

```json
{
  "rule": { "name": "Payment reminders", "enabled": true, "match": "all", "conditions": [] },
  "days": 7
}
```

- The rule is the one being edited; it need not be stored. It is checked like
  any rule, and it is tested as if it were switched on.
- The backend runs `ruleMatches` over every stored message received in the
  last `days` days (1 to 30, 7 when left out; `RULE_TEST`).
- The response: `scanned` (messages looked at), `matched` (how many the
  conditions hold for) and `messages`, the newest 100 of those as
  `MessageListItem`s. Each still carries its stored `verdict`, so the app can
  show which of them notified anyway and which this rule would add.
- It answers "which messages do these conditions describe", not "what would
  the whole filter have decided": people, groups, calls and the other rules
  are not applied. Nothing is stored or changed.

### Linking: commands from the app

`POST /app/commands` with a `CommandRequest` (`{ type, payload }`, the same
types and payloads as in [commands](#commands)) creates a command and returns
it as a `CommandView`:

```json
{
  "command": {
    "id": "c-1",
    "type": "whatsapp.pair",
    "status": "pending",
    "createdAt": 1765300000,
    "expiresAt": 1765300300
  }
}
```

`GET /app/commands/:id` returns it again. The app polls it every 2 seconds
while a linking screen is waiting.

| `status`  | Meaning                                      | Also set |
| --------- | -------------------------------------------- | -------- |
| `pending` | Waiting for the relay.                       |          |
| `done`    | The relay did it.                            | `result` |
| `failed`  | The relay could not.                         | `error`  |
| `expired` | The relay sent no result before `expiresAt`. |          |

- The payload is never returned: it can hold a mail password.
- `409 conflict` when no relay is paired. When the relay is paired but not
  online the command is created anyway and expires if the relay stays away;
  the app shows `relay.online` from the status next to the wait.
- A command reaches the relay with its next heartbeat. From a cold start
  that can take up to 30 seconds; once the app has made a request, the relay
  is asked back every 3 seconds.
- Checks before a command is created (`invalid` otherwise): `mail.link` needs
  a non-empty `address`, `host`, `username` and `password` and a `port` from
  1 to 65535, and `address` is stored in lower case; `whatsapp.pair` needs a
  `phoneNumber` of `+` and 8 to 15 digits.

How the linking screens use this:

- **Mail.** The app knows the IMAP host and port for the usual providers and
  lets the owner type them for others; `username` is the address unless the
  owner says otherwise. It sends `mail.link`, polls the command until it is
  `done` (linked) or `failed` (shows `error.message`), and from then on shows
  the account's connection from the status. Unlinking is `mail.unlink`.
- **WhatsApp.** The app sends `whatsapp.pair` with the owner's number, polls
  until `done`, and shows `result.pairingCode` to type into WhatsApp (Linked
  devices → Link with phone number). It then polls the status until the
  `whatsapp` connection is `connected`. A pairing code that was not entered
  in time shows as that connection becoming `failed`, or as no `whatsapp`
  connection after a few minutes; the app offers to ask for a new code.
  Unlinking is `whatsapp.unlink`.
- **Groups.** `whatsapp.listGroups`, then `GET /app/groups`.

### Pairing the relay

`POST /app/relay/pairing` → `{ "code": "K7M2PQ9X", "expiresAt": 1765300600 }`.
The app shows the code for the owner to type on the Pi, and polls the status
until `relay.online` is true. See [who signs in how](#who-signs-in-how).

### Push

Web Push with VAPID keys the backend creates for itself and keeps encrypted.

- `GET /app/push/key` → `{ "publicKey": "…" }`, base64url, to pass as
  `applicationServerKey` to `pushManager.subscribe`.
- `PUT /app/push/subscription` with the browser's subscription as JSON
  (`{ endpoint, keys: { p256dh, auth } }`) stores it, or does nothing if that
  endpoint is already stored. The app calls this every time it opens with
  notifications turned on. If the browser has no subscription any more
  although the owner turned notifications on, the app warns (design 5.6) and
  subscribes again.
- `POST /app/push/unsubscribe` with `{ endpoint }` forgets a subscription.
- `POST /app/push/test` with `{ endpoint }` sends a `test` push to that
  subscription: onboarding's test notification. `404` for an endpoint that is
  not stored.
- The backend forgets a subscription by itself when the push service answers
  that it is gone (`404` or `410`).

## Push payload

What the backend sends through Web Push and the web app's service worker
shows (`PushPayload`):

```json
{
  "kind": "message",
  "title": "Mom · WhatsApp",
  "body": "Are you coming Sunday?",
  "messageKey": "…",
  "unseenPassed": 3
}
```

| `kind`    | Sent when                                                           | A tap opens       |
| --------- | ------------------------------------------------------------------- | ----------------- |
| `message` | A message passed. `messageKey` names it.                            | that message      |
| `alert`   | A connection became `failed`, or the relay went quiet (design 5.6). | the status screen |
| `test`    | The app asked for a test push.                                      | the app           |

- For `message`, title and body come from `notificationFor(message)` in
  `@socialtrap/core`: `Mom · WhatsApp`, in a group `Mom in Family · WhatsApp`;
  the body is the start of the text (at most 160 characters), for email
  `subject: text`, for a call `Missed call`.
- The service worker shows a notification for every push (iOS requires it)
  and sets the icon badge to `unseenPassed`.

## Choices made here

Choices the design left open, in one place. The reasons are in the sections
above.

| Choice                        | Decision                                                                                                                                                         |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| How the owner signs in        | One password set at deploy, exchanged for a session token that lasts 90 days from last use. No Cognito, no third party, nothing extra for the web app to bundle. |
| How the relay authenticates   | Paired once with a short code from the app; after that a long random secret as a bearer token. One relay at a time.                                              |
| Heartbeat and command polling | One request, `POST /relay/heartbeat`. Its response carries pending commands and when to call again: 30 s idle, 3 s while the owner may be linking.               |
| Idempotent ingest             | The envelope gets an `id`, chosen by its sender and stable across retries. Messages are also keyed on `platform` + `account` + `id`.                             |
| Envelope size                 | 256 KiB per envelope, 25 per request. The relay trims mail to fit.                                                                                               |
| Times                         | Seconds since the Unix epoch everywhere.                                                                                                                         |
| Calls                         | Decided by the caller alone; groups and rules do not apply.                                                                                                      |
| Identities                    | `{ platform, kind: id or name, value }`; WhatsApp numbers compared by digits.                                                                                    |
| Absent fields and `labels`    | Any value may satisfy an operator; `isNot` needs none to be equal.                                                                                               |
| Rules can be switched off     | `enabled` on every rule.                                                                                                                                         |
| Rule test                     | Tests the conditions alone over the last 1 to 30 days; returns counts and the newest 100 matches.                                                                |
| Mail accounts                 | Stored encrypted in the backend; the relay gets them by command when linked and from `GET /relay/accounts` when it starts.                                       |
| Groups                        | Appear by themselves (group list, incoming messages), not allowed until the owner allows them.                                                                   |
| WhatsApp payload              | Baileys' message or call object as JSON, without bytes; numbers of hidden ids filled in on the Pi. Envelope id from `key.id` (`call/<id>` for calls).            |
| Starter rules                 | `STARTER_RULES` in core: payment reminders, sign-in codes, deliveries today. All off until created.                                                              |
| Meta's Instagram webhook      | Not part of this contract yet. `instagram` is reserved as an envelope source for when the access test passes.                                                    |

## What the backend adds (step 3)

Behaviour the sections above left open, as `packages/backend` implements it.
None of it changes a type.

- **Base URL.** It is the `AppUrl` output of the deploy
  (`docs/setup/aws.md`), an API Gateway address without a path. The backend
  serves the web app's build output from that same address, so the app and
  the API share an origin; other origins are refused unless the deploy names
  them.
- **Sign-in before a password exists.** Until the owner has set a password,
  `POST /auth/sign-in` answers `409 conflict`.
- **Ingest, whole request.** API Gateway and Lambda refuse a body over about
  6 MB before the backend sees it, with an error that has no `ApiErrorBody`.
  A full batch of 25 envelopes of 256 KiB is larger than that. The relay
  already treats this like `413`: it sends the envelopes one per request.
- **Ingest, cut off half-way.** An envelope whose raw payload was stored but
  whose handling did not finish (the request failed) is handled again when
  it is sent again, and is then `accepted`, not `duplicate`.
- **`POST /app/messages/seen`** takes at most 500 keys.
- **`POST /app/rules/test`** stops reading after 15 seconds and answers with
  what it has: `scanned` is then smaller than the number of stored messages
  in the period.
- **`POST /app/push/test`** answers `500 internal` when the push service did
  not take the push for another reason than the subscription being gone.
- **Alerts.** A push about a failed connection or a quiet relay that reached
  no phone is sent again at the next heartbeat or watchdog run (every 5
  minutes). While the relay stays quiet the owner is reminded once a day.
