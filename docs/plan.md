# SocialTrap build roadmap

The design is in `docs/superpowers/specs/2026-12-09-socialtrap-design.md`.
The architecture picture is in `docs/architecture/`. This file says in what
order the design gets built, what each step touches, and what each step
needs. Each step is one GitHub issue, built by its own session.

## Layout

One repository, npm workspaces, TypeScript everywhere, Node 22.

| Path | What lives there |
|---|---|
| `packages/core` | Shared types and contracts, the normalisers, the filter engine. Pure code: no I/O, no AWS SDK. |
| `packages/backend` | The Lambda handlers: ingest, app API, watchdog. |
| `infra` | The AWS CDK app. |
| `packages/web` | The Svelte home-screen web app. |
| `packages/relay` | The program that runs on the Raspberry Pi. |
| `docs/api.md` | The HTTP contract between relay, backend and web app. |
| `docs/setup/` | One setup guide per part, written by the step that builds it. |

One command checks everything: `npm run check` (lint, types, tests, builds,
`cdk synth`). Step 1 creates it; every later step keeps it green.

## Steps

| Step | What | Touches | Needs |
|---|---|---|---|
| 1 | Project skeleton and CI | root config, `.github/workflows`, `AGENTS.md`, empty packages | nothing |
| 2 | Shared contracts and the filter engine | `packages/core`, `docs/api.md` | 1 |
| 3 | Backend on AWS | `packages/backend`, `infra`, `docs/setup/aws.md` | 2 |
| 4 | Web app | `packages/web` | 2 |
| 5 | Relay for the Raspberry Pi | `packages/relay`, `docs/setup/raspberry-pi.md` | 2 |
| 6 | Mail over IMAP | `packages/relay` (mail source), `packages/core` (email normaliser) | 5 |
| 7 | WhatsApp | `packages/relay` (WhatsApp source), `packages/core` (WhatsApp normaliser) | 6 |
| 8 | Notification-email parsers for LinkedIn, Facebook, Instagram | `packages/core` (email normaliser) | 6, and sample emails from the owner |

Steps 3, 4 and 5 are built side by side: they share only the lockfile. Steps
6 and 7 both change the relay's source list and the normaliser list in
`packages/core`, so 7 follows 6. Step 8 waits for real sample emails.

## Not built by a builder session

These need the owner's accounts, hardware or a person, and are tracked in
the "Manual checks" issue:

- Deploy the backend to the owner's AWS account and pick the region.
- Install the relay on the Raspberry Pi 5 and pair it with the backend.
- Link the mail accounts and WhatsApp from the app, on the real phone.
- Check which Gmail labels IMAP exposes on a real account.
- Provide sample LinkedIn, Facebook and Instagram notification emails
  (needed before step 8).
- The Instagram webhook access test (creator account, Meta app).
- The bridge trial on the Pi (Matrix server and mautrix bridges).

## Rules for every step

- No AI services and no paid services anywhere.
- Every connector is read-only. Nothing is ever sent through the owner's
  WhatsApp, mail or social accounts.
- No secrets, tokens, real phone numbers, real addresses or real message
  content in the repository, including test fixtures. Fixtures are made up
  or scrubbed.
- Normalisers, parsers and the filter engine are proven by tests written
  against the platforms' and libraries' documentation.
- A step that makes a design choice the design left open writes it down in
  its pull request and, where it affects other steps, in `docs/api.md`.
