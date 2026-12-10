# WhatsApp

SocialTrap reads WhatsApp through the relay on the Raspberry Pi. The relay
becomes a **linked device** of your WhatsApp account, like WhatsApp Web, using
the open-source client [Baileys](https://github.com/WhiskeySockets/Baileys).
This guide says what the relay does with it, how to link it, and what to check
with the real account.

Using an unofficial client is against WhatsApp's terms. The risk that WhatsApp
bans the number is low but real; you accepted it in the design (section 2).

## What the relay does, and what it never does

- It receives one-to-one messages, group messages and calls that come in, and
  forwards them to the backend, where the filter decides what reaches your
  phone.
- It only receives. It never sends a message, never marks anything as read,
  never sends "typing" or "online", and never answers or rejects a call. Your
  contacts see your messages as delivered to a device (two grey ticks), never
  as read (blue ticks), and you do not show as online because of the relay.
  The code holds no way to do any of these, and a test proves it.
- What WhatsApp itself needs from a linked device still happens: the device
  confirms that it received each message (that is what the grey ticks are),
  and when it connects it tells WhatsApp it is _not_ available.
- It forwards text and, for photos, videos, voice messages, documents and the
  like, a placeholder such as `[photo]` with the caption. Media is never
  downloaded.
- It starts with what arrives once it is linked. The chat history on your
  phone is not imported. Messages that arrive while the Pi is off are held by
  WhatsApp and delivered when it is back.
- Status updates, channels and your own messages are not shown.

## Linking

1. In the app: Settings → WhatsApp (or during the onboarding), enter your
   number in international form, `+15550123456`.
2. The app shows an eight-character pairing code, such as `ABCD-1234`.
3. On your phone: WhatsApp → Settings → Linked devices → Link a device →
   **Link with phone number instead**, and type the code.
4. The app shows WhatsApp as connected within a minute. In WhatsApp's list of
   linked devices the relay shows as Chrome on Ubuntu.

The code is valid for about two minutes. If it is not typed in time, the app
shows the WhatsApp connection as failed; ask for a new code.

The session (the keys of the linked device) is kept on the Pi in the data
volume, under `sessions/whatsapp/auth/`. Treat it like a password: whoever has
it can read your WhatsApp. A restart of the relay or the Pi does not need a
new link.

## Unlinking

In the app: Settings → WhatsApp → Unlink. The relay logs the device out, so it
disappears from WhatsApp's list of linked devices, and deletes the session on
the Pi. If the relay is not connected at that moment it can only delete the
session; remove the device on your phone yourself (Linked devices → tap it →
Log out).

Removing the device on your phone has the same effect: the app shows WhatsApp
as failed ("WhatsApp unlinked this device") and the session on the Pi is
deleted.

## When something goes wrong

The app's status screen shows the `whatsapp` connection, and you get a push
when it fails.

| What the app says                                       | What happened, and what to do                                                                                                                    |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Connecting                                              | The relay is setting up the connection or reconnecting after a drop, by itself, with a growing pause (2 seconds up to 5 minutes). Nothing to do. |
| WhatsApp unlinked this device                           | The device was logged out: on the phone, by WhatsApp, or after about two weeks without a connection. Link it again.                              |
| The pairing code was not entered in time                | Ask the app for a new code.                                                                                                                      |
| Another program opened this WhatsApp session            | A second relay (or a copy of the session) connected with the same keys. Stop the other one, then unlink and link again.                          |
| WhatsApp refused this linked device / no longer accepts | WhatsApp rejected the session. Unlink and link again. If it keeps happening, the number may be restricted.                                       |
| WhatsApp could not be reached                           | No connection for 30 minutes: the Pi's internet, or WhatsApp is down. The relay keeps trying and shows connected again by itself.                |

The relay's log (`docker compose logs relay`) says the same in more detail. It
never contains message content.

## To check on a real account

These are the manual checks for step 7 (docs/plan.md); a builder session has
no WhatsApp account and cannot run them.

- Link with a pairing code as above; the relay shows in Linked devices and the
  app shows WhatsApp connected.
- A message from a contact arrives in SocialTrap with the right name and text;
  on the sender's phone it shows two grey ticks, not blue, as long as you have
  not opened it on the phone.
- Your WhatsApp contacts do not see you "online" while only the relay is
  connected.
- A group message arrives with the group; `whatsapp.listGroups` (the groups list in
  Settings) lists your groups with their names.
- A message from someone WhatsApp shows by a hidden id (people you have not
  saved, in large groups) arrives with their number where WhatsApp makes it
  known, else with an id ending in `@lid`.
- A voice call and a video call that come in arrive as calls.
- A photo with a caption arrives as `[photo] caption`; a voice message as
  `[voice message]`.
- Messages sent while the Pi was off (stop the relay for a few minutes) arrive
  once it is back.
- Restart the relay: it reconnects without a new pairing.
- Unlink from the app: the device disappears from Linked devices.
