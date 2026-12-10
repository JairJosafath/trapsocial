# SocialTrap

SocialTrap gathers the messages that reach one person over WhatsApp, mail and
social networks, filters them with that person's own rules, and shows what is
left in one quiet home-screen web app. A Raspberry Pi at home holds the
read-only connections and forwards what it receives to a small backend on AWS;
the app reads from that backend and gets a Web Push when something matters.
No AI services, no paid services, and nothing is ever sent through the owner's
accounts.

- **Design:** [docs/superpowers/specs/2026-12-09-socialtrap-design.md](docs/superpowers/specs/2026-12-09-socialtrap-design.md)
- **Roadmap:** [docs/plan.md](docs/plan.md)
- **Architecture diagram:** [docs/architecture/socialtrap-architecture.png](docs/architecture/socialtrap-architecture.png)
  (source: [socialtrap-architecture.excalidraw](docs/architecture/socialtrap-architecture.excalidraw))

![SocialTrap architecture](docs/architecture/socialtrap-architecture.png)

## Layout

| Path               | What lives there                                                           |
| ------------------ | -------------------------------------------------------------------------- |
| `packages/core`    | Shared types and contracts, the normalisers, the filter engine. Pure code. |
| `packages/backend` | The Lambda handlers: ingest, app API, watchdog.                            |
| `infra`            | The AWS CDK app.                                                           |
| `packages/web`     | The Svelte home-screen web app.                                            |
| `packages/relay`   | The program that runs on the Raspberry Pi.                                 |

The packages are empty skeletons for now; the roadmap says which step fills
each one.

## Working on it

You need Node 22 (see `.nvmrc`).

```sh
npm ci
npm run check
```

`npm run check` is the one command that checks everything: lint and
formatting, type checks, tests, and the build of every workspace (including
`cdk synth`). CI runs the same command on every pull request.

| Command             | What it does                                                   |
| ------------------- | -------------------------------------------------------------- |
| `npm run lint`      | ESLint and `prettier --check`                                  |
| `npm run format`    | Rewrites files with Prettier                                   |
| `npm run typecheck` | `tsc -b` for the Node packages, `svelte-check` for the web app |
| `npm test`          | Every workspace's tests in one Vitest run                      |
| `npm run build`     | Builds every workspace; `infra` also runs `cdk synth`          |

Rules for contributors and coding agents are in [AGENTS.md](AGENTS.md).
