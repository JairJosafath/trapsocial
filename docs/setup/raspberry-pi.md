# Setting up the relay on the Raspberry Pi

The relay is the program that runs at home on the Raspberry Pi 5. It holds
the connections that cannot call a URL by themselves (mail over IMAP,
WhatsApp) and forwards what arrives to the backend. It does not read, filter
or decide anything, and it never sends anything through your accounts.

It only makes outgoing connections. You do not open a port on your router,
and nothing on the Pi listens for the internet.

You need:

- A Raspberry Pi 5 with the 64-bit Raspberry Pi OS, on your home network,
  that stays switched on. A wired connection is the most reliable.
- The backend deployed (`docs/setup/aws.md`). That guide ends with the
  backend's address, the **API URL**. You need it in step 3.
- The app open on your phone or computer, signed in. It gives you the pairing
  code in step 5.

Everything below is typed in a terminal on the Pi (directly, or over SSH).

## 1. Install Docker

Skip this if `docker compose version` already prints a version.

```sh
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER"
```

Log out and in again (or restart the Pi) so that your user may use Docker.
Docker starts by itself when the Pi starts, and it restarts the relay with it.

## 2. Get the code

```sh
git clone https://github.com/JairJosafath/trapsocial.git
cd trapsocial/packages/relay
```

The rest of this guide is typed in this folder, `trapsocial/packages/relay`.

## 3. Say where the backend is

```sh
cp .env.example .env
nano .env
```

Set `SOCIALTRAP_API_URL` to the API URL from the AWS setup guide, without a
slash at the end. Leave `SOCIALTRAP_TEST_SOURCE_SECONDS` empty. The `.env`
file holds no secret.

## 4. Build and start

```sh
docker compose up -d --build
```

The first build takes a few minutes on the Pi. After it:

```sh
docker compose logs -f relay
```

shows the relay starting and saying that it is **not paired yet**. That is
right at this point. Leave the log with Ctrl-C; the relay keeps running.

## 5. Pair it with the backend

1. In the app, open Settings and ask for a relay pairing code. The app shows
   8 letters and digits. The code works once, for 10 minutes.
2. On the Pi:

   ```sh
   docker compose run --rm relay pair
   ```

   Type the code when it asks. Capitals, spaces and dashes do not matter.

It answers `Paired.` The relay that is already running notices within a few
seconds; you do not restart anything. The relay now holds a long random
secret from the backend. The secret is kept on the Pi, in the relay's data
volume, and nowhere else; the code is worth nothing any more.

If it says the backend refused the code, the code was mistyped, used before
or older than 10 minutes: ask the app for a new one and try again. After 5
wrong codes the backend refuses every code for 15 minutes.

## 6. Check that it works

```sh
docker compose logs --tail 20 relay
```

should show `paired with https://…`. In the app, the status screen shows the
relay as online within a minute. From here on you link mail accounts and
WhatsApp from the app, not on the Pi.

```sh
docker compose run --rm relay status
```

shows whether the relay is paired, how many items wait to be sent (`Queued`)
and how many the backend would not take (`Rejected`).

## What is kept on the Pi

One Docker volume, `socialtrap_data`, mounted in the container as `/data`:

| In the volume   | What it is                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------- |
| `settings.json` | The backend's address and the relay secret. Readable by the relay's user only.                                |
| `queue/`        | Items that have arrived and are not yet stored by the backend, one file each, oldest first.                   |
| `rejected/`     | Items the backend said it will never accept, each with a file that says why. Nothing is thrown away silently. |
| `sessions/`     | What a connection needs to survive a restart, such as the WhatsApp session.                                   |

Mail passwords are not kept on the Pi: the relay asks the backend for the
linked accounts each time it starts.

If your internet connection or the backend is away, items wait in `queue/`
and are sent in the order they arrived as soon as it is back: after 1 second,
then 2, 4, and so on, at most every 5 minutes. A restart of the Pi does not
lose them. While the Pi itself is off nothing arrives; the backend notices
that the relay is quiet and the app tells you.

## Everyday commands

All in `trapsocial/packages/relay`:

| To                      | Type                                                               |
| ----------------------- | ------------------------------------------------------------------ |
| See what it is doing    | `docker compose logs -f relay`                                     |
| See paired and queued   | `docker compose run --rm relay status`                             |
| Stop it                 | `docker compose stop`                                              |
| Start it again          | `docker compose up -d`                                             |
| Update to a new version | `git pull`, then `docker compose up -d --build`                    |
| Pair again              | a new code from the app, then `docker compose run --rm relay pair` |

The log never contains the secret, a password or the content of a message.

## If something is wrong

- **The log says the backend refused the relay secret (401).** The relay was
  paired again from somewhere else, or the backend was set up anew. Nothing is
  lost: the relay keeps everything in its queue and sends nothing. Pair it
  again (step 5) and it carries on.
- **The log says it could not forward, or the heartbeat failed.** The backend
  cannot be reached: check the Pi's internet connection and the address in
  `.env`. After changing `.env`, run `docker compose up -d` again. The relay
  keeps trying by itself.
- **The app shows the relay as offline, but the Pi is on.** Look at the log
  for one of the two lines above. `docker compose ps` shows whether the
  container is running.
- **`Rejected` is not 0.** The backend refused an item for good. It is kept in
  the volume under `rejected/` with the reason, and the log names it. This
  should not happen; it is worth reporting.
- **Start from nothing.** `docker compose down -v` removes the container and
  the volume: the pairing, the queue and the sessions. You then pair and link
  everything again.

## On a development machine

The same Compose file runs on a laptop (amd64 or arm64). To try the whole
path without any real account, switch on the built-in test source: in `.env`
set

```sh
SOCIALTRAP_TEST_SOURCE_SECONDS=10
```

and the relay emits a made-up item every 10 seconds. These items travel as
source `matrix` with the account `test-source`; the backend stores their raw
payload and makes no message of them. Never set this on the Pi.

Without Docker, from the root of the repository:

```sh
npm ci
npx tsc -b packages/relay
SOCIALTRAP_API_URL=http://localhost:3000 SOCIALTRAP_DATA_DIR=./relay-data \
  node packages/relay/dist/main.js pair
SOCIALTRAP_API_URL=http://localhost:3000 SOCIALTRAP_DATA_DIR=./relay-data \
  node packages/relay/dist/main.js
```

| Variable                         | Meaning                                                                                |
| -------------------------------- | -------------------------------------------------------------------------------------- |
| `SOCIALTRAP_API_URL`             | The backend's base URL. When it is not set, the address stored at pairing is used.     |
| `SOCIALTRAP_DATA_DIR`            | Where settings, queue and sessions live. `/data` in the container, `./data` otherwise. |
| `SOCIALTRAP_TEST_SOURCE_SECONDS` | Switches the test source on and sets its pace. Development only.                       |
