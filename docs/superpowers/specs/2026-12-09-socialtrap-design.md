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
  - from a person on the owner's list (family, colleagues, girlfriend),
  - in a group the owner has allowed, or
  - matching a rule the owner wrote, for example a payment reminder.
- Let the owner browse everything that did not pass, inside the app.
- Let the owner manage people, groups and rules from the app.
- Cost nothing to run, permanently, not only in a first free year.
- Use only open-source software. No paid services, providers or accounts.

### Non-goals (first version)

- Replying or sending anything from SocialTrap. The owner replies in the
  original app.
- More than one user, sign-up, or App Store distribution.
- Mail accounts that are not Gmail. The owner rarely uses the one they have
  (Hotmail). It can be auto-forwarded to Gmail, or an IMAP connector on the
  Pi can be added later; both deliver the same message record.
- Storing or analysing media (photos, voice notes, attachments). **(my call)**
- Importing message history from before a platform was connected. **(my call)**
- Learning from feedback ("this should have notified"). **(my call)**
- Quiet hours or schedules. iOS Focus covers that. **(my call)**

### Anti-goals (would make it a failure even if it works)

- Missing a message from a listed person.
- Failing silently: the relay or a connector stops and the owner does not
  find out.
- Notifying on noise so often that the owner starts ignoring SocialTrap too.
- Sending anything through the owner's accounts. Every connector is
  read-only, to keep the risk of a ban low.
- Message content going anywhere except the owner's own Raspberry Pi and the
  owner's own AWS account.
- Any AI model in the system. The owner rejected it.

## 3. Constraints

- One user, one iPhone.
- The work (storing, parsing, filtering, pushing) runs on AWS Lambda.
- Every source that can send requests to the backend does so directly,
  through API Gateway, because that is more reliable than a device at home.
- A Raspberry Pi 5 at the owner's home stands in only for what cannot call a
  URL: the WhatsApp client, and the bridges during their trial. It does as
  little as possible besides forwarding.
- Only AWS services with a permanent free allowance. No EC2 or other
  always-on AWS compute.
- No Apple Developer Program membership, so no native push (APNs).
- WhatsApp uses an unofficial open-source client. The owner accepted the risk
  that Meta could ban the number.

## 4. Approaches considered

### Where it runs

| Approach | Trade-off |
|---|---|
| **Sources that can call a URL post straight to API Gateway and Lambda. A Raspberry Pi at home holds only the connections that cannot. Chosen by the owner.** | Free permanently. Mail keeps working when the Pi is down. The Pi's connections come from a home IP address, which looks normal to the platforms. If home power or internet drops, only WhatsApp (and the bridges) are delayed until it is back. |
| The Pi holds every connection, including mail over IMAP | One kind of source. Everything stops when the Pi does. |
| Everything on one always-on cloud server | One thing to deploy. Free only for about a year on AWS, then about $5–8 per month. |
| Only webhooks, no always-on machine at all | Rules out the open-source WhatsApp client and the bridges. |

### The app

| Approach | Trade-off |
|---|---|
| **Home-screen web app (PWA) with Web Push. Chosen.** | Free, no Apple account, no signing, shows up in iOS Focus like any app. Notifications are text only: no sender photos, action buttons, custom sounds or "time-sensitive" level. Delivery is a little less dependable than native push. |
| Native iOS app with APNs | Full notification features. Costs $99 per year for the Apple Developer Program; a free Apple ID gets no push and the app expires every 7 days. |

The push sender sits behind one small interface so a native app could replace
the web app later.

### WhatsApp

| Approach | Trade-off |
|---|---|
| **Open-source client linked like WhatsApp Web. Chosen by the owner.** | Free, works with the normal personal account, includes group chats. Against WhatsApp's terms; low but real risk of a ban. Needs a permanent connection. |
| Official Cloud API through a provider | Inside the rules. Paid, needs the number moved to the WhatsApp Business app. |
| Official Cloud API as own Tech Provider | Free and inside the rules, but needs a verified legal business and Meta's app review. |

### Email

| Approach | Trade-off |
|---|---|
| **Gmail API with Pub/Sub push. Chosen by the owner.** | Google calls the backend directly, so mail does not depend on the Pi. Gmail accounts only. Needs a free Google Cloud project and a renewal every few days, which a scheduled Lambda does. |
| IMAP with IDLE | Works with any provider and needs no Google Cloud project, but needs a permanent connection, so it would run on the Pi. |

### Instagram, Facebook Messenger, LinkedIn

| Approach | Trade-off |
|---|---|
| **Notification emails as the baseline for all three.** | No extra login. They arrive through Gmail, so they reach the backend directly. They are previews, depend on each platform's email settings, and are fragile to parse. |
| **Official Instagram webhooks, tested first for Instagram.** | Meta calls the backend directly. Needs a creator account and a Meta app, and it is unclear whether it delivers messages from everyone without Meta's app review. A small test settles it. |
| **Open-source bridges on the Pi, as a trial. The owner said "we could try" them.** | The mautrix bridges deliver the real messages in one JSON format, but log in as the owner, so the ban risk accepted for WhatsApp extends to those accounts, and they add a Matrix server to run on the Pi. |

### The filter

| Approach | Trade-off |
|---|---|
| **Rules on the fields of the message. Chosen by the owner.** | Free, predictable, testable. Misses anything no rule describes. |
| An AI model judges each message | Rejected by the owner as too expensive. |

## 5. How it works

```
Gmail (Google push) ───────────┐
Instagram (Meta webhook) ──────┤           AWS (always-free services)
                               │   ┌────────────────────────────────────┐
Raspberry Pi 5 (home)          ├──→│ API Gateway → ingest Lambda        │
┌───────────────────────────┐  │   │   1. store raw payload             │
│ WhatsApp client ─┐        │  │   │   2. normalise                     │
│ bridges (trial) ─┴→ relay ├──┘   │   3. filter                        │
└───────────────────────────┘      │   4. store message                 │
                                   │   5. pass → Web Push to the iPhone │
iPhone web app ←───── HTTPS ──────→│ API Gateway → app API Lambda       │
                                   │ scheduled Lambdas (watchdog,       │
                                   │   Gmail renewal)                   │
                                   └────────────────────────────────────┘
```

### 5.1 The relay on the Raspberry Pi

The relay is the program on the Pi. It exists only for the sources that
cannot call a URL: it holds their connections and forwards what arrives. It
does not parse, filter or decide anything. Gmail and Instagram do not pass
through it.

- **Forwarding.** Each incoming item is wrapped in a small JSON envelope and
  POSTed to the ingest endpoint:

  ```json
  { "source": "whatsapp", "account": "+15550123456",
    "receivedAt": 1765300000, "raw": { } }
  ```

  `raw` is what the source delivered, untouched: the WhatsApp client's
  message object, or a Matrix event from a bridge.
- **Queue.** If the endpoint cannot be reached, envelopes are kept on disk
  and sent in order when it is back. Nothing is dropped. **(my call)**
- **Heartbeat.** The relay reports regularly that it is alive and the state
  of each connection. **(my call)**
- **Commands.** The relay only makes outgoing connections; nothing at home is
  opened to the internet. It fetches pending commands from the cloud
  (produce a WhatsApp pairing code, unlink) by polling.
  **(my call)**
- **Sessions.** The WhatsApp session and any bridge sessions live on the
  Pi's disk and survive restarts. **(my call)**
- **Packaging.** One Docker Compose setup that runs the same on the Pi and
  on a development machine. **(my call)**
- The relay authenticates to the endpoint with a secret created when the Pi
  is first paired with the backend. **(my call)**

### 5.2 Sources

**Gmail (direct).** Any number of Gmail accounts, each linked from the app
with "Sign in with Google", read-only. Gmail push (`users.watch`) publishes
to a Pub/Sub topic, which POSTs to the ingest endpoint; the backend then
fetches the new messages from the Gmail API. Only mail arriving in the inbox
counts. A scheduled Lambda renews each account's watch, which expires after
7 days. The Google OAuth app must be set to "In production", because in
"Testing" the sign-in expires every 7 days. A work (Google Workspace)
account may need its administrator to approve the app.

**WhatsApp (through the Pi).** The open-source client Baileys **(my call)**, linked to the
owner's account as a companion device. It only receives. Linking is done once
from the app with a pairing code. One-to-one messages, group messages and
calls are forwarded. If the Pi is offline, WhatsApp holds messages and
delivers them on reconnect; after about two weeks offline WhatsApp unlinks
the device and it has to be linked again.

**LinkedIn, Facebook, Instagram: baseline (direct).** Their notification
emails, arriving through any linked Gmail account. A parser per platform
recognises them by sender and turns them into message records with the real
sender's name and the message preview. If such an email cannot be parsed it
is kept as a normal email. The owner turns on email notifications for
messages on each platform.

**Instagram: official webhooks (direct).** Tested before anything is built
on it: a creator account, a Meta app, and a check whether messages from
people without a role on the app arrive. If they do, Meta POSTs each message
to the ingest endpoint and this replaces the Instagram emails. If not, the
emails stay.

**Bridge trial (through the Pi).** After the rest works, a time-boxed trial
runs a local Matrix server with the mautrix bridges for Instagram, Messenger
and LinkedIn on the Pi. A small forwarder passes each Matrix message event
through the relay like WhatsApp. The trial answers: do the logins hold, do
the accounts get flagged, how much memory does it take. A bridge that is
kept replaces the emails for its platform. The Matrix server is local only
and not federated. **(trial scope is my call)**

### 5.3 Ingest on Lambda

Everything arrives at one ingest endpoint behind API Gateway: Google's
push, Meta's webhook and the relay's envelopes. Each caller is verified:
Google's signed token, Meta's signature header, the relay's secret. For a
Gmail push the function first fetches the new messages, since the push only
says that something changed. Then, for each item, in this order:

1. **Store the raw payload** exactly as received. This is the source of
   truth: tests are built from these, and stored payloads can be replayed
   after a parser fix or a rule change.
2. **Normalise** it to the common message record with the `normalise`
   function for its source.
3. **Filter** it (5.5).
4. **Store the message** with its verdict.
5. **Push** if it passed.

Ingest is idempotent: a caller may send the same item twice, and the second
one changes nothing. Messages sent by the owner are dropped. **(my calls)**

### 5.4 The common message record

```ts
type Message = {
  platform: "whatsapp" | "gmail" | "instagram" | "linkedin" | "facebook";
  account: string;                       // which linked account it arrived on
  id: string;                            // the platform's own message id
  sender: { id: string; name: string };  // phone number, email address, ...
  chat: { type: "direct" | "group"; id: string; name?: string };
  kind: "message" | "call";
  subject?: string;                      // email only
  text: string;
  labels?: string[];                     // Gmail only
  receivedAt: number;
  verdict: { pass: boolean; reason: string };
  seen: boolean;
  openLink?: string;                     // opens the chat in the original app
};
```

Text only. A media message is stored as a placeholder such as "[photo]" or
"[voice message]", plus its caption if it has one. Raw payloads and messages
are deleted automatically after 90 days. **(my calls)**

What each source's raw payload looks like:

- **Gmail:** the push is JSON holding only the account's address and a
  history id. The messages fetched from the Gmail API are JSON with
  `labelIds`, a plain-text `snippet`, a list of headers (`From`, `Subject`,
  ...) and a MIME tree whose bodies are base64url. `From` is split into name
  and address; the text comes from the `text/plain` part, or from the HTML
  part with tags stripped.
- **Instagram webhook:** JSON with `entry[].messaging[]`, each holding
  `sender.id`, `timestamp` and `message.text`. The sender id is an
  Instagram-scoped id; one extra API call turns it into a username.
- **WhatsApp:** a Baileys message object. `key.remoteJid` is the chat
  (ending in `@s.whatsapp.net` for a person, `@g.us` for a group),
  `key.participant` is the sender inside a group, `pushName` is the display
  name, and the text is in `message.conversation`,
  `message.extendedTextMessage.text` or a media message's `caption`.
- **Bridges:** a Matrix `m.room.message` event with `sender`, `room_id`,
  `origin_server_ts` and `content.body`.

The exact shapes are taken from each library's and platform's documentation
at build time and pinned down by tests on real recorded payloads.

### 5.5 Filters

The filter engine is a pure function: a message and the owner's settings go
in, a verdict comes out. It does no I/O.

**Evaluation.** In order, first match wins:

1. Group message in a group that is not allowed: no pass.
2. Group message in an allowed group: pass, reason "group: <name>".
3. People: the sender matches an identity of a person on the list: pass,
   reason "person: <name>". A person is a name plus any number of identities
   (WhatsApp number, email addresses, Instagram account, display name on
   LinkedIn and Facebook).
4. Rules, in the order the owner arranged them: the first rule whose
   conditions hold: pass, reason "rule: <name>".
5. Nothing matched: no pass.

**Groups.** Only groups the owner has allowed can notify. A group is not
allowed until the owner allows it in the app. In an allowed group every
message passes **(my call: every message, not only those that would also
match a person or a rule)**.

**Calls (my call).** A WhatsApp call from a listed person passes as a
"missed call", because WhatsApp itself is silenced on the phone. Other calls
do not pass.

**Rules.** A rule is a name, a list of conditions, and whether all or any of
them must hold. Rules are stored as JSON:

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

| Field | Example |
|---|---|
| `platform` | `gmail` |
| `account` | which linked account |
| `sender.id` | `+15550123456`, `billing@example.com` |
| `sender.name` | `Mom` |
| `chat.type` | `direct` or `group` |
| `chat.id`, `chat.name` | a WhatsApp group |
| `kind` | `message` or `call` |
| `subject` | email only |
| `text` | message text |
| `labels` | Gmail only, for example `IMPORTANT`, `CATEGORY_PROMOTIONS` |

Operators: `is`, `isNot`, `in`, `contains`, `containsAny`, `startsWith`,
`endsWith`, `matches` (regular expression). Text comparisons ignore case.
The owner said the shape is "something similar"; the exact fields and
operators are **(my call)**.

**Testing a rule in the app (my call).** While editing a rule, the app shows
which stored messages from the last days it would have passed. This is the
same replay as in 5.3.

**Tests.** The owner wants the filter engine and the parsers proven by tests
written against the platforms' documentation. The engine is tested with a
table of message-and-rule cases. Each `normalise` function and each email
parser is tested with recorded raw payloads.

### 5.6 Noticing failures

- **A direct source stops** (Gmail access revoked, a watch renewal fails,
  the Instagram token expires): the backend sees it itself and sends a push
  naming it.
- **WhatsApp on the Pi drops** (logged out): the relay reports it in its
  heartbeat and the backend sends a push.
- **The Pi itself goes quiet** (power, internet, crash): a scheduled Lambda
  checks the time of the last heartbeat and sends a push when it is too old.
  This check runs in the cloud, so it works when the Pi does not. Gmail keeps
  flowing meanwhile.
- **Push itself is broken:** a push cannot report that. Every time the app is
  opened it shows when the relay and each connection last worked and warns if
  this phone's push subscription has lapsed. This leaves one accepted gap: if
  push stops working, the owner finds out the next time the app is opened.

**(all my calls)**

### 5.7 Notifications

Web Push to the installed home-screen web app, sent from Lambda.

- Title: sender and platform, for example "Mom · WhatsApp".
- Body: the start of the message text.
- Tapping opens the app on that message.
- The icon badge shows the number of passed messages not yet seen.

### 5.8 The app

A web app installed to the iPhone home screen. The owner asked for the most
resource-efficient framework, so it is built with Svelte **(my call)**: it
compiles to plain JavaScript with almost no runtime. Three screens:

```
┌──────────────────────────┐
│ Passed │ Everything else │ ⚙ │
├──────────────────────────┤
│ Mom · WhatsApp     14:02 │
│ Are you coming Sunday?   │
│ person: Mom              │
├──────────────────────────┤
│ Bank · Gmail       11:40 │
│ Payment due 12 December  │
│ rule: Payment reminders  │
└──────────────────────────┘
```

- **Passed:** messages that notified, newest first, each with its reason.
- **Everything else:** messages that did not pass.
- **Settings:** people and their identities; allowed groups; the rules, with
  the rule test; status of the relay and of each connection, linking and
  unlinking; turning notifications on for this phone.

Opening a message shows its text and a button to open the conversation in
the original app. There is no reply box.

### 5.9 Onboarding and linking

The owner wants a good onboarding and does not want to link platforms on the
backend. All account linking happens in the app. The first time the app is
opened it walks through these steps, one screen each; everything from step 4
on can be skipped and done later from Settings **(order and details are my
call)**:

```
1. Add to Home Screen      how-to, shown when opened in Safari
2. Sign in                 the single owner account
3. Turn on notifications   asks iOS permission, sends a test push
4. Gmail                   "Sign in with Google"; "Add another account"
5. LinkedIn, Facebook,     checklist: turn on message emails and say
   Instagram               which Gmail account they go to
6. WhatsApp                shows whether the Raspberry Pi is online, then
                           a pairing code to enter in WhatsApp
                           (Linked devices → Link with phone number)
7. People                  add the first people and their identities
8. Groups                  switch on the WhatsApp groups that may notify
9. Rules                   starter rules to switch on and edit, such as
                           "Payment reminders"
10. Done                   summary with a status light per connection
```

- WhatsApp uses a pairing code, not a QR code, because the app and WhatsApp
  are on the same phone.
- Each linking step shows live status: waiting, linked, or what went wrong.
- The Google sign-in finishes on the backend and the app picks up the result
  by checking status, so linking works even if iOS opens the sign-in page
  outside the home-screen app.
- For WhatsApp the app sends the request to the backend, the relay picks it
  up as a command, and the pairing code and result come back the same way.
- If the Instagram webhook test succeeds, a "Sign in with Instagram" step is
  added after Gmail.
- Settings offers the same linking screens later, plus unlinking.

Three things stay outside the app, each done once and covered by a setup
guide: deploying the backend to AWS; registering SocialTrap with Google (and
with Meta, if Instagram webhooks are used) to get the client id and secret
that the sign-in buttons need; and installing the relay on the Pi and pairing
it with the backend. During the bridge trial, bridge logins are also done on
the Pi; in-app linking for bridges is designed only if they are kept.

### 5.10 AWS (my calls)

- API Gateway in front of Lambda, as the owner specified. Its free allowance
  ends after 12 months; after that it costs well under a cent a month at
  this volume. A Lambda function URL is the alternative that stays at exactly
  zero. The builder confirms current allowances and tells the owner before
  picking anything other than API Gateway.
- Lambda for ingest, the app's API, the push sender, the watchdog and the
  Gmail watch renewal.
- DynamoDB for raw payloads, messages, people, groups, rules, push
  subscriptions, relay state and pending commands.
- Scheduled triggers for the watchdog and the Gmail renewal.
- Sign-in for the single owner account, with sign-up disabled.
- Google and Instagram tokens and push keys stored encrypted, never in the
  repository.
- The web app served as static files over HTTPS.
- Everything defined as code with AWS CDK.
- TypeScript for the Lambda code, the relay, the web app and the
  infrastructure.

## 6. Build order

Each step leaves something usable.

1. Cloud core: ingest endpoint, storage, filter engine, push, the web app
   with onboarding. Proven with recorded payloads before any real source
   exists.
2. Gmail: the first real end-to-end path. No Raspberry Pi needed yet.
3. LinkedIn, Facebook and Instagram notification-email parsers.
4. The relay on the Pi with WhatsApp.
5. The Instagram webhook test, and the connector if it passes.
6. The bridge trial.

## 7. Running cost

| Part | Cost |
|---|---|
| Lambda, DynamoDB, scheduled triggers | Nothing, inside AWS's permanent free allowances at one person's volume |
| API Gateway | Nothing for 12 months, then well under a cent a month |
| Gmail API, Pub/Sub, Instagram API | Nothing |
| Raspberry Pi 5 | The owner's hardware and a few watts of electricity |
| Apple, WhatsApp, bridges | Nothing |

An AWS account opened on or after 15 July 2025 has to be on the paid plan to
keep running after six months. Usage inside the permanent free allowances
still costs nothing on that plan.

## 8. Open points

- **AWS region:** not chosen yet. The owner picks it before the first deploy.
- **Sample emails:** build step 3 needs a few real LinkedIn, Facebook and
  Instagram message-notification emails from the owner's inbox, in the
  language the accounts use, to write and test the parsers against. It is
  not confirmed that Facebook and Instagram still send one for every message.
- **Instagram access level:** unknown until the test in build step 5.
- **Bridges:** the state of the LinkedIn bridge was not verified. The trial
  settles whether any of the three bridges is kept.

## 9. Who does what (my call)

The builder has no access to the owner's AWS account, Raspberry Pi, Google,
Meta, WhatsApp or social accounts. Each build step therefore ends with tested code
plus a short setup guide. The owner does the deploy, the Pi install and the
linking, and the live end-to-end check is done together after that.

## 10. Left to the builder

- Repository layout and package boundaries.
- Table design and indexes.
- How the relay polls for commands and how often it sends heartbeats, within
  the free allowances.
- Which sign-in mechanism protects the app's API.
- How the static web app is hosted within the free allowances.
- The starter rules offered during onboarding.
