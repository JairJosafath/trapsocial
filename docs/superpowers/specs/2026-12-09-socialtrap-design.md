# SocialTrap design

Date: 2026-12-09
Status: draft, waiting for approval

Lines marked **(my call)** are decisions made by the design author, not by the
owner. Everything else was said or chosen by the owner.

## 1. Intent

The owner is overwhelmed by the stream of messages and emails from many
platforms. The plan is to silence every app on the iPhone and let one app,
SocialTrap, be the only thing that may notify. Every message and email goes to
the SocialTrap backend. The backend filters them and pushes a notification only
for what is relevant. Everything else is stored quietly and can be looked
through in the app when the owner chooses to.

It is a personal tool for one person. It is not a product.

## 2. Goals, non-goals, anti-goals

### Goals

- Collect incoming messages from WhatsApp, Gmail, Instagram, LinkedIn and
  Facebook in one backend on AWS.
- Notify the owner's iPhone only for messages that pass the filters:
  - from a person on the owner's list (family, colleagues, girlfriend), or
  - important and time-constrained, for example a payment reminder.
- Let the owner browse everything that did not pass, inside the app.
- Let the owner manage the people list and the filter rules from the app.
- Keep running costs close to zero.

### Non-goals (first version)

- Replying or sending anything from SocialTrap. The owner replies in the
  original app.
- More than one user, sign-up, or App Store distribution.
- Storing or analysing media (photos, voice notes, attachments). **(my call)**
- Importing message history from before a platform was connected. **(my call)**
- Learning from feedback ("this should have notified"). **(my call)**
- Quiet hours or schedules. iOS Focus covers that. **(my call)**

### Anti-goals (would make it a failure even if it works)

- Missing a message from a listed person.
- Failing silently: a connector stops working and the owner does not find out.
- Notifying on noise so often that the owner starts ignoring SocialTrap too.
- Sending anything through the owner's WhatsApp account. The client is
  read-only, to keep the risk of a ban low.
- Message content leaving the owner's AWS account for any third party.

## 3. Constraints

- One user, one iPhone.
- Backend on AWS.
- Each platform is connected the way it allows for a personal account. The one
  exception is WhatsApp, where the owner chose an unofficial open-source
  client and accepted the risk that Meta could ban the number.
- No Apple Developer Program membership in the first version, so no native
  push (APNs).
- Target running cost: under about $10 per month in total. **(my call)**

## 4. Approaches considered

### The app

| Approach | Trade-off |
|---|---|
| **Home-screen web app (PWA) with Web Push. Chosen.** | Free, no Apple account, no signing, shows up in iOS Focus like any app. Notifications are text only: no sender photos, action buttons, custom sounds or "time-sensitive" level. Delivery is a little less dependable than native push. |
| Native iOS app with APNs | Full notification features. Costs $99 per year for the Apple Developer Program; a free Apple ID gets no push and the app expires every 7 days. |

The owner did not object to the web app after hearing the trade-off; the
choice is **(my call)**. The backend keeps the push sender behind one small
interface so a native app with APNs can replace the web app later without
touching the rest.

### WhatsApp

| Approach | Trade-off |
|---|---|
| **Open-source client linked like WhatsApp Web. Chosen by the owner.** | Free, works with the normal personal account, includes group chats. Against WhatsApp's terms; low but real risk of a ban. Needs an always-on process. |
| Official Cloud API through a provider (Telnyx, 360dialog) | Inside the rules. Needs the number moved to the WhatsApp Business app, costs a per-message or monthly fee, group chats probably not included. |
| Official Cloud API as own Tech Provider | Free and inside the rules, but needs a verified legal business and Meta's app review. |

### The content filter

| Approach | Trade-off |
|---|---|
| **Rules on the fields of the message. Chosen by the owner.** | Free, predictable, testable. The owner decides exactly what passes. Misses anything no rule describes. |
| An AI model judges each message | Catches things nobody wrote a rule for. Rejected by the owner as too expensive. |

## 5. How it works

```
WhatsApp ─┐
Gmail ────┤                        ┌─ pass → Web Push to the iPhone
Instagram ┼→ normalise → filters ──┤
LinkedIn ─┤                        └─ no pass → stored, no notification
Facebook ─┘
```

Each connector turns what it receives into one common message record. The
filter pipeline decides pass or no pass and records why. Every message is
stored. Only passes are pushed.

### 5.1 The common message record

Each stored message has at least:

- platform (`whatsapp`, `gmail`, `instagram`, `linkedin`, `facebook`)
- which linked account it arrived on (there can be several Gmail accounts)
- the platform's own message id (used to drop duplicates)
- sender identity on that platform (phone number, email address, Instagram
  user id, or display name for LinkedIn and Facebook)
- sender display name
- chat: one-to-one, or a named group
- subject (email only) and text
- time received
- verdict: pass or no pass, which filter decided, and a one-line reason
- seen or not seen by the owner
- a link that opens the conversation in the original app, where one exists

Text only. A media message is stored as a placeholder such as "[photo]" or
"[voice message]", plus its caption if it has one. **(my call)**

Messages sent by the owner are ignored. **(my call)**

Messages are deleted automatically after 90 days. **(my call)**

### 5.2 Connectors

**Gmail.** One or more Gmail accounts, each linked from the app. Gmail API
with read-only access, using the owner's own Google Cloud project. Each
account has its own sign-in, its own watch and its own status. A work (Google
Workspace) account may need its administrator to approve the app before it
can be linked. Gmail push (`users.watch`) publishes to a Pub/Sub topic, which
pushes to a backend HTTPS endpoint; the backend then fetches the new messages.
Only mail arriving in the inbox counts. The watch has to be renewed on a
schedule because it expires after 7 days. The Google OAuth app must be set to
"In production", because in "Testing" the sign-in expires every 7 days.

**LinkedIn and Facebook.** No direct connection. Both send notification
emails for new messages; the Gmail connector recognises, in any linked Gmail
account, those emails by
sender and parses them into message records with platform `linkedin` or
`facebook`, the real sender's name and the message preview. Parsing is
best-effort: if an email from these senders cannot be parsed, it is kept as a
normal Gmail message. The owner has to turn on email notifications for
messages on both platforms. **(my call, presented to the owner without
objection)**

**WhatsApp.** The open-source client Baileys **(my call)**, linked to the
owner's account as a companion device, running in one always-on container. It
only receives. Its session credentials are stored durably so a restart does
not require linking again. Linking is done once from the app's settings
by entering a pairing code (see 5.6). One-to-one and group
messages are both received.

WhatsApp calls **(my call)**: a call from a listed person is stored as a
"missed call" record and passes, because WhatsApp itself is silenced on the
phone. Calls from anyone else are stored and do not pass.

**Instagram.** Instagram messaging webhooks for a professional (creator)
account, which the owner has to switch to. Meta's documentation is unclear on
whether an app without App Review receives messages from everyone or only
from people with a role on the app. This is settled by a small test before
the connector is built. If it only works for people with a role, Instagram is
left out of the first version and brought back to the owner.

Webhook endpoints verify the caller: Meta's signature header for Instagram,
Google's signed token for Pub/Sub.

### 5.3 Filters

Filtering is plain code over the common message record. There is no AI
model anywhere in the system.

**What comes in.** Three of the sources deliver JSON; WhatsApp delivers
objects from the client library:

- Gmail: the Pub/Sub push is JSON holding only the account's address and a
  history id. The backend then asks the Gmail API for the new messages, which
  come back as JSON with `labelIds`, a plain-text `snippet`, a list of
  headers (`From`, `Subject`, ...) and a MIME tree whose bodies are
  base64url. The connector reads the headers, splits `From` into name and
  address, and takes the `text/plain` part (or strips the HTML part).
- WhatsApp: Baileys emits `messages.upsert` events carrying decoded message
  objects. `key.remoteJid` is the chat (ending in `@s.whatsapp.net` for a
  person, `@g.us` for a group), `key.participant` is the sender inside a
  group, `pushName` is the display name, and the text sits in
  `message.conversation`, `message.extendedTextMessage.text` or a media
  message's `caption`.
- Instagram: the webhook POSTs JSON: `entry[].messaging[]` with `sender.id`,
  `timestamp` and `message.text`. The sender id is an Instagram-scoped id;
  one extra API call turns it into a username.
- LinkedIn and Facebook: Gmail JSON as above, then a parser per platform
  pulls the real sender's name and the preview out of the email.

Each connector has one `normalise` function from its raw shape to the common
record. Rules only ever see the common record.

**Fields a rule can test:**

| Field | Example |
|---|---|
| `platform` | `gmail` |
| `account` | which linked Gmail account |
| `sender.id` | `+15550123456`, `billing@example.com` |
| `sender.name` | `Mom` |
| `chat.type` | `direct` or `group` |
| `chat.id`, `chat.name` | a WhatsApp group |
| `subject` | email only |
| `text` | message text |
| `labels` | Gmail only, for example `IMPORTANT`, `CATEGORY_PROMOTIONS` |

**Operators:** `is`, `isNot`, `in`, `contains`, `containsAny`, `startsWith`,
`endsWith`, `matches` (regular expression). Text comparisons ignore case.
**(my call)**

**A rule** is a name, a list of conditions, and whether all or any of them
must hold. Rules are stored as JSON, for example:

```json
{
  "name": "Payment reminders",
  "match": "all",
  "conditions": [
    { "field": "platform", "op": "is", "value": "gmail" },
    { "field": "labels", "op": "isNot", "value": "CATEGORY_PROMOTIONS" },
    { "field": "text", "op": "containsAny",
      "value": ["payment due", "overdue", "invoice", "final reminder"] }
  ]
}
```

**Evaluation.** In order, first match wins:

1. Group message in a group that is not allowed: stored, no pass, stop.
2. Group message in an allowed group: pass, reason "group: <name>".
3. People: the sender matches an identity of a person on the list: pass,
   reason "person: <name>". A person is a name plus any number of
   identities (WhatsApp number, email addresses, Instagram account, display
   name on LinkedIn and Facebook).
4. Rules, in the order the owner arranged them: the first rule whose
   conditions hold: pass, reason "rule: <name>".
5. Nothing matched: stored, no pass.

**Testing a rule in the app (my call).** While editing a rule, the app shows
which of the stored messages from the last days it would have passed. This
is how the owner tunes rules without waiting for real traffic.

**Group chats.** Only groups the owner has allowed can notify. A group is
not allowed until the owner allows it in the app. In an allowed group every
message passes **(my call: every message, not only those that would also
match a person or a rule)**. The app lists the owner's WhatsApp groups so
they can be switched on or off.

**When a connector fails (my call).** If WhatsApp is logged out, Gmail access
is revoked, or a connector has otherwise stopped, the backend sends a push
notification saying which one, and the settings screen shows it. This exists
because of the anti-goal on silent failure.

**When push or the backend itself fails (my call).** A push notification
cannot report that push is broken. So the app shows, every time it is opened,
when each connector last worked and when the last push was accepted, and it
warns if this phone's push subscription has lapsed. A backend alarm also
sends an email to the owner. There is no second paid channel such as SMS.
This leaves one accepted gap: if push stops working, the owner finds out the
next time the app is opened, not before.

### 5.4 Notifications

Web Push to the installed home-screen web app.

- Title: sender and platform, for example "Mom · WhatsApp".
- Body: the start of the message text.
- Tapping opens the app on that message.
- The icon badge shows the number of passed messages not yet seen.

### 5.5 The app

A web app installed to the iPhone home screen. The owner asked for the most
resource-efficient framework, so it is built with Svelte **(my call)**: it
compiles to plain JavaScript with almost no runtime, which keeps download
size, memory and battery use low. Three screens:

```
┌──────────────────────────┐
│ Passed │ Everything else │ ⚙ │
├──────────────────────────┤
│ Mom · WhatsApp     14:02 │
│ Are you coming Sunday?   │
│ person: Mom              │
├──────────────────────────┤
│ ING · Gmail        11:40 │
│ Payment due 12 December  │
│ rule: Payment reminders  │
└──────────────────────────┘
```

- **Passed:** messages that notified, newest first, each with its reason.
- **Everything else:** messages that did not pass.
- **Settings:** people and their identities; the rules, with the rule test;
  which WhatsApp groups are allowed; connection status, linking and unlinking
  for each platform and account; turning notifications on for this phone.

Opening a message shows its text and a button to open the conversation in
the original app. There is no reply box.

### 5.6 Onboarding and linking

The owner wants a good onboarding and does not want to link platforms on the
backend. All linking happens in the app. The first time the app is opened it
walks through these steps, one screen each; every step except the first three
can be skipped and done later from Settings **(order and details are my
call)**:

```
1. Add to Home Screen      how-to, shown when opened in Safari
2. Sign in                 the single owner account
3. Turn on notifications   asks iOS permission, sends a test push
4. Gmail                   "Sign in with Google"; "Add another account"
5. WhatsApp                shows a pairing code to enter in WhatsApp
                           (Linked devices → Link with phone number)
6. Instagram               "Sign in with Instagram"
7. LinkedIn and Facebook   checklist: turn on message emails, pick the
                           Gmail account they go to
8. People                  add the first people and their identities
9. Rules                   starter rules to switch on and edit, such as
                           "Payment reminders"
10. Done                   summary with a status light per platform
```

- WhatsApp uses a pairing code, not a QR code, because the app and WhatsApp
  are on the same phone and a phone cannot scan its own screen.
- Each linking step shows live status: waiting, linked, or what went wrong.
- The Google and Instagram sign-ins finish on the backend, and the app picks
  up the result by checking status. This way linking works even if iOS opens
  the sign-in page outside the home-screen app.
- Settings offers the same linking screens later, plus unlinking.

One thing stays outside the app: registering SocialTrap itself with Google
and Meta (creating the app entries that produce the client id and secret).
That is done once, as part of the first deploy, and is covered by the setup
guide.

### 5.7 Backend on AWS (my calls)

- One small always-on container for the WhatsApp client, on the cheapest
  compute that runs reliably.
- Serverless functions behind an HTTPS API for everything else: webhooks,
  the app's API, the filter pipeline, the push sender, scheduled jobs.
- No AI services.
- DynamoDB for messages, people, settings, push subscriptions and connector
  state.
- Sign-in for the single owner account, with sign-up disabled.
- Secrets (OAuth tokens, WhatsApp session, push keys) kept in an AWS secret
  store, never in the repository.
- The web app served as static files over HTTPS.
- Everything defined as code with AWS CDK.
- TypeScript for the backend, the web app and the infrastructure.

## 6. Build order

Each step leaves something usable.

1. Core (storage, filters, push, the web app) with Gmail.
2. LinkedIn and Facebook email parsing.
3. WhatsApp.
4. Instagram: the access test first, then the connector if it works.

## 7. Expected running cost

| Part | Cost |
|---|---|
| Gmail API, Pub/Sub, Instagram API | Free |
| WhatsApp container | A few dollars per month |
| Serverless functions, DynamoDB, static hosting | Mostly inside the AWS free tier |
| Apple | Nothing |

## 8. Open points

- **Instagram access level:** unknown until the test in build step 4.
- **AWS region:** not chosen yet. The owner picks it before the first deploy.
- **Facebook message emails:** it is not confirmed how reliably Facebook
  still sends an email for each Messenger message. To be checked when build
  step 2 starts.
- **Sample emails:** build step 2 needs a few real LinkedIn and Facebook
  message-notification emails from the owner's inbox, in the language the
  accounts use, to write and test the parsers against.

## 9. Who does what (my call)

The builder has no access to the owner's AWS, Google, Meta or WhatsApp
accounts. Each build step therefore ends with tested code plus a short setup
guide. The owner does the account setup, the deploy and the linking, and the
live end-to-end check is done together after that.

## 10. Left to the builder

- Repository layout and package boundaries.
- Table design and indexes.
- Which compute runs the WhatsApp container, within the cost target.
- Which sign-in mechanism protects the app's API.
- The starter rules offered during onboarding.
- Test approach. At minimum: the email parsers, the normalisers and the
  filter pipeline are tested without calling real platforms.
