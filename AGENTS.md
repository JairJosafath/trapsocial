# Instructions for agents (and people) working in this repository

SocialTrap is one person's quiet inbox for WhatsApp, mail and social
notifications. Read these before changing anything:

- The design: `docs/superpowers/specs/2026-12-09-socialtrap-design.md`
- The roadmap, with what each step touches: `docs/plan.md`
- The architecture picture: `docs/architecture/`

## Layout

One repository, npm workspaces, TypeScript everywhere, Node 22.

| Path               | What lives there                                                                               |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| `packages/core`    | Shared types and contracts, the normalisers, the filter engine. Pure code: no I/O, no AWS SDK. |
| `packages/backend` | The Lambda handlers: ingest, app API, watchdog.                                                |
| `infra`            | The AWS CDK app.                                                                               |
| `packages/web`     | The Svelte home-screen web app.                                                                |
| `packages/relay`   | The program that runs on the Raspberry Pi.                                                     |
| `docs/api.md`      | The HTTP contract between relay, backend and web app (written by step 2).                      |
| `docs/setup/`      | One setup guide per part, written by the step that builds it.                                  |

Layering: `packages/core` depends on nothing in this repository and does no
I/O (ESLint refuses `node:*` and AWS imports there). `backend`, `relay`, `web`
and `infra` may depend on `core`. They do not depend on each other, except
that `infra` may point at `backend`'s handlers to deploy them. What they share
goes through `core` and `docs/api.md`.

## The check

```sh
npm ci
npm run check
```

`npm run check` runs, in order: `lint` (ESLint, then `prettier --check`),
`typecheck` (`tsc -b`, then each workspace's own type check, which for the web
app is `svelte-check`), `test` (one Vitest run over every workspace), `build`
(every workspace; `infra` runs `cdk synth`) and `e2e` (the web app's Playwright
run against its mock API; it needs Chromium, which
`npx playwright install chromium` fetches). It must pass before every
push, and CI runs it on every pull request whatever its base branch. Keep it
green; a step that adds a new kind of check adds it to `npm run check`.

Never make the check pass by skipping, disabling or deleting a test, by
loosening the TypeScript or ESLint configuration, or by adding
`eslint-disable` / `@ts-ignore` / `@ts-expect-error` without a comment that
says why it is right.

## How the workspaces fit together

- Strict TypeScript, ES modules, `NodeNext` resolution: relative imports end
  in `.js`. Shared compiler options are in `tsconfig.base.json`.
- The Node packages (`core`, `backend`, `relay`, `infra`) are TypeScript
  project references listed in the root `tsconfig.json`; `tsc -b` builds them
  in order into each package's `dist/`. A new Node package must be added to
  the root `tsconfig.json` and the root `package.json` workspaces, and gets a
  `vitest.config.ts` like its neighbours'.
- Other packages import the shared code as `@socialtrap/core`. Tests and the
  web app's bundler read it from source (the alias in `vitest.shared.ts`), so
  they do not need a build first.
- Tests sit next to the code as `*.test.ts` (in `infra`, under `test/`) and
  run with Vitest.
- Add a dependency with `npm install <name> -w <workspace>` so it lands in the
  right `package.json`; commit `package-lock.json`. Tooling shared by all
  workspaces is in the root `package.json`.
- Formatting is Prettier's (`npm run format`). The design, roadmap and diagram
  under `docs/` are excluded from formatting on purpose.

## Rules for every step

From `docs/plan.md`; they hold for every change.

- No AI services and no paid services anywhere.
- Every connector is read-only. Nothing is ever sent through the owner's
  WhatsApp, mail or social accounts.
- No secrets, tokens, real phone numbers, real addresses or real message
  content in the repository, including test fixtures. Fixtures are made up or
  scrubbed.
- Normalisers, parsers and the filter engine are proven by tests written
  against the platforms' and libraries' documentation.
- A step that makes a design choice the design left open writes it down in its
  pull request and, where it affects other steps, in `docs/api.md`.

## What agents may not do

- Do not commit to `main` directly; work on a branch and open a pull request.
- Do not rebase or force-push a branch that other pull requests are stacked
  on.
- Do not deploy to AWS, run `cdk deploy` or `cdk bootstrap`, or touch the
  owner's accounts, Raspberry Pi or phone. Those are the manual checks listed
  in `docs/plan.md` under "Not built by a builder session".
- Do not change `docs/superpowers/specs/` or `docs/plan.md` to fit the code. If
  the code must differ from the design, say so in the pull request.
- Stay inside the paths your step touches (the "Touches" column of the
  roadmap). If you must change a shared file, keep the change small and say
  so in the pull request.
