# The relay

The program that runs on the Raspberry Pi (design 5.1). It holds connections
and forwards what arrives; it does not parse, filter or decide anything.
Installing and pairing it: `docs/setup/raspberry-pi.md`. What it says to the
backend: `docs/api.md`.

```
 sources ──emit──▶ queue on disk ──▶ forwarder ──POST /relay/envelopes──▶ backend
    ▲                                                                        │
    └── commands ◀── command runner ◀── heartbeat ◀──POST /relay/heartbeat───┘
```

| File                         | What it does                                                                                                |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `src/source.ts`              | The source interface: start, emit raw items, report connections, carry out commands.                        |
| `src/sources/index.ts`       | The source list. A new source is added here.                                                                |
| `src/sources/test-source.ts` | The built-in test source: made-up items, and the smallest example of a source.                              |
| `src/sources/mail/`          | The mail source: one read-only IMAP connection per linked account, `mail.link` and `mail.unlink`.           |
| `src/envelope.ts`            | Wraps an item in the envelope of `@socialtrap/core` and gives it its id.                                    |
| `src/queue.ts`               | The queue on disk: one file per envelope, in order, written before anything is sent.                        |
| `src/forwarder.ts`           | Sends the queue to ingest, in order, with retries; handles `accepted`, `duplicate`, `rejected`.             |
| `src/heartbeat.ts`           | The regular request: alive, connection states, and the commands that come back.                             |
| `src/commands.ts`            | Runs each command once in the source that knows its type and reports the result.                            |
| `src/pairing.ts`             | First-run pairing, and the gate that holds all sending back while the relay is not paired (or got a `401`). |
| `src/settings.ts`            | The settings file on the Pi: endpoint and secret.                                                           |
| `src/api-client.ts`          | The HTTP calls of `docs/api.md`. Outgoing only.                                                             |
| `src/relay.ts`               | Wires the parts together.                                                                                   |
| `src/cli.ts`, `src/main.ts`  | The command line: `run`, `pair`, `status`.                                                                  |
| `src/testing/`               | A fake backend (a real local HTTP server) and helpers for tests.                                            |

## Adding a source

1. Write a class that implements `Source` (`src/source.ts`), next to
   `src/sources/test-source.ts`.
   - `start(context)` sets up the connections and returns quickly.
   - Hand over each item with `await context.emit({ source, account, id, raw })`.
     It resolves when the item is on disk; only then acknowledge the item to
     the server it came from. Give `id` the source's own stable identifier, so
     an item delivered twice is stored once. Keep the envelope within
     `INGEST_LIMITS.envelopeBytes` by trimming before emitting.
   - `connections()` lists every connection with its state; call
     `context.statusChanged()` when that changes. Report `failed` only when
     retrying by itself will not help.
   - Name the command types it carries out in `commands` and answer them in
     `handleCommand`; throw a `CommandFailure` to answer with an error.
   - Keep what must survive a restart in `context.sessionDir`. Mail accounts
     come from `context.fetchAccounts()` at start and from `mail.link`
     commands after; their passwords are never written to disk.
2. Add it to `createSources` in `src/sources/index.ts`.
3. Test it against `FakeBackend` (`src/testing/fake-backend.ts`).

A source only reads. Nothing is ever sent through the owner's accounts.
