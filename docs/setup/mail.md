# Mail accounts

SocialTrap reads mail over IMAP, from the relay on the Raspberry Pi. This
guide says what a mail account needs before it can be linked, what the relay
does with it, and what to check on a real account. Linking itself happens in
the app (Settings, or step 5 of the onboarding): address, app password, and
for providers the app does not know, the IMAP server and port.

## What the relay does, and what it never does

- It keeps one connection per account, open on the inbox, and is told by the
  mail server when a message arrives (IMAP IDLE). Where a server has no IDLE,
  it asks every few minutes instead.
- For each new message it forwards the header lines and the text: the plain
  part (up to 64 KiB) and the HTML part (up to 128 KiB). Attachments, images
  and everything else stay on the mail server and are never downloaded.
- It only reads. The inbox is opened read-only (`EXAMINE`) and content is
  fetched with `BODY.PEEK`: a message SocialTrap has seen is still unread in
  your mail program. Nothing is sent, moved, deleted, flagged or marked.
- Only the inbox is watched. Mail that a filter at your provider files
  straight into another folder is not seen. (Gmail: a message that skips the
  inbox is not seen either; labels on inbox messages are forwarded.)
- When an account is linked, SocialTrap starts with the mail that arrives from
  then on. The mail already in the inbox is not imported.
- The password is stored encrypted in the backend and held in the relay's
  memory. It is never written to the Pi's disk. The Pi keeps one small file
  per account that says which message was forwarded last, so that after a
  restart, a power cut or a dropped connection it goes on from there and
  nothing is skipped or forwarded twice.

## What an account needs

IMAP over TLS (usually port 993) and a password the relay may log in with.
Most providers want an **app password** for this: a separate password made
for one program, which you can withdraw without changing your own.

| Provider       | IMAP server             | Port | What to do first                                                                                    |
| -------------- | ----------------------- | ---- | --------------------------------------------------------------------------------------------------- |
| Gmail          | `imap.gmail.com`        | 993  | Turn on 2-Step Verification, then make an app password (Google Account → Security → App passwords). |
| iCloud Mail    | `imap.mail.me.com`      | 993  | Make an app-specific password at account.apple.com (Sign-In and Security).                          |
| Yahoo Mail     | `imap.mail.yahoo.com`   | 993  | Make an app password (Account security → Generate app password).                                    |
| Fastmail       | `imap.fastmail.com`     | 993  | Make an app password with IMAP access (Settings → Privacy & Security).                              |
| Other provider | see the provider's help | 993  | Look for "IMAP settings" and "app password" in the provider's help.                                 |

These are the providers' usual settings at the time of writing; the provider's
own help page is the authority. A provider that only allows sign-in through
its own login page (OAuth) and no app passwords cannot be linked: SocialTrap
logs in with a user name and a password. Outlook.com and Microsoft 365 are
such providers for most accounts today.

The user name is the full address unless the provider says otherwise.

## When something goes wrong

The app shows each account's connection (Settings → status).

| The app shows                     | What it means                                                                                   | What to do                                                   |
| --------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| "refused the address or password" | The mail server did not accept the login. The relay has stopped trying, so nothing gets locked. | Make a new app password and link the account again.          |
| "could not be reached"            | The server name or port is wrong, or the server or the Pi's internet is down.                   | Check the server and port. The relay keeps trying by itself. |
| The account stays "connecting"    | A short drop. The relay reconnects with a growing pause, at most 5 minutes.                     | Nothing; it reports "could not be reached" after 30 minutes. |

Linking the same address again replaces its settings and keeps its place in
the inbox, so mail that arrived while the password was wrong still comes
through. Unlinking closes the connection and forgets the account.

## To check on a real account

These cannot be tested without a real mailbox and are part of the "Manual
checks" issue.

1. Link an account from the app and send it a mail from somewhere else: it
   shows up in the app within seconds, with the right sender name, subject and
   text, and it is still **unread** in your own mail program.
2. Send a mail with an attachment and one that is HTML only (most
   newsletters): the text is readable, nothing of the attachment appears.
3. Send a mail with accents or emoji in the subject and in the sender name.
4. Restart the relay (`docker compose restart`), send mail while it is down:
   it arrives after the restart, once.
5. Withdraw the app password at the provider: once the provider ends the
   running connection (some do at once, some take a while; restarting the
   relay forces it) the app reports the account as refused, and a push says
   so. Link it again with a new password.
6. Unlink the account: its connection disappears from the status.
7. **Gmail labels.** For a Gmail account, look at a message under "Everything
   else" or in a rule test and note which labels it carries. Expected from
   Gmail's IMAP documentation: your own labels by name and system labels with
   a backslash (`\Important`, `\Starred`, `\Sent`). `\Inbox` is not among them
   for a message read from the inbox. The inbox tabs (Promotions, Social,
   Updates, Forums) are **not** expected to appear as labels. Write down what
   you really see: rules on `labels` can only use what arrives here.
8. Leave it running for a day or two and check that the connection stays
   "connected" (providers end idle connections; the relay restarts IDLE every
   4 minutes and reconnects by itself).
