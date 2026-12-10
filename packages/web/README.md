# SocialTrap web app

The Svelte home-screen app: Passed, Everything else, message detail, Settings
and the eleven-step onboarding (design 5.7 to 5.9). It talks to the backend
through the contract in [`docs/api.md`](../../docs/api.md) and nothing else.

## Run it

```sh
npm run dev -w @socialtrap/web       # http://localhost:5173, mock API
npm run build -w @socialtrap/web     # packages/web/dist
npm run preview -w @socialtrap/web   # the built app on http://localhost:4173
```

Without `VITE_API_URL` the app runs in **demo mode** against the mock API in
`src/lib/mock/`: made-up data kept in the browser's storage, a pretend relay
that answers commands after a moment, and a yellow banner that says so. The
password is `demo`; the mail password `wrong` is refused, to show a failed
link. Clear the site's storage to start over. The service worker, and with it
notifications and offline use, only exists in the built app (`preview`), not in
`dev`.

## Build it for the real backend

```sh
VITE_API_URL=https://<the API's base URL> npm run build -w @socialtrap/web
```

`dist/` is plain static files with relative paths: it can be served from any
HTTPS host and any path. The host must serve `sw.js` and
`manifest.webmanifest` from the same folder as `index.html`, and should not
cache `index.html` and `sw.js` for long. The backend must allow the app's
origin (CORS), as the contract says.

## Tests

- `npm run test` (from the root): unit tests of the client, the mock backend
  and the helpers, and component tests of the screens, with Vitest.
- `npm run e2e`: Playwright runs the built app against the mock API in
  Chromium with an iPhone's screen: the whole onboarding, the three screens,
  install and offline. It needs Chromium once:
  `npx playwright install chromium`.

## How it is put together

| Path                    | What                                                                      |
| ----------------------- | ------------------------------------------------------------------------- |
| `src/lib/api.ts`        | One typed method per endpoint of the contract.                            |
| `src/lib/app.svelte.ts` | The shared state: session, status, unseen count, notifications.           |
| `src/lib/mock/`         | The mock backend and its made-up messages.                                |
| `src/lib/sw-logic.ts`   | What a push shows and what a tap opens; `src/sw.ts` is the worker itself. |
| `src/components/`       | The screens. The linking panels serve both onboarding and Settings.       |
| `e2e/`                  | The end-to-end tests.                                                     |

## To check by hand on a real iPhone

These cannot be proven in a builder session; they are in the pull request
too.

1. In Safari, the first screen explains Add to Home Screen; from the Home
   Screen the app opens full-screen, without Safari's bars, with the icon
   and name.
2. Nothing sits under the notch, the Dynamic Island or the home indicator, in
   portrait; the tab bar is easy to hit; no field zooms the page on focus.
3. Light and dark follow the phone's setting.
4. "Turn on notifications" shows the iOS permission question (iOS 16.4 or
   later, Home Screen only) and the test notification arrives.
5. A real push for a passed message shows "Sender · Platform" with the start
   of the text; tapping it opens that message, also when the app was closed.
6. The icon badge shows the number of unseen passed messages and clears after
   "Mark all seen".
7. The pairing code for WhatsApp can be selected and copied, and survives
   switching to WhatsApp and back.
8. "Open in WhatsApp" (and the other apps) leaves the app and opens the right
   conversation.
9. With flight mode on, the app still opens and says the server cannot be
   reached.
