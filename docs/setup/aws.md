# Setting up the backend on AWS

This is done once, by the owner, on the owner's own AWS account. Nothing in
this repository deploys by itself, and no builder session does it for you.

What you get: one CloudFormation stack, `SocialTrap`, with the ingest
endpoint, the app's API, the watchdog, the table, and the web app itself,
all behind one HTTPS address.

## What it costs

Everything in the stack is inside AWS's permanent free allowances at one
person's volume, with two exceptions that amount to less than a cent a month.
Check the figures on the [AWS Free Tier page](https://aws.amazon.com/free/)
before the first deploy; they are AWS's to change.

| Part                                 | Service                        | Allowance it uses                                                                                                                            |
| ------------------------------------ | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Ingest, app API, watchdog, web app   | Lambda                         | Always free: 1 million requests and 400 000 GB-seconds a month. The relay's heartbeat is about 86 000 requests a month.                      |
| Raw payloads, messages, settings     | DynamoDB, provisioned capacity | Always free: 25 GB, 25 read and 25 write units. The stack provisions exactly 25 and 25. On-demand capacity is _not_ free, so it is not used. |
| The watchdog's schedule              | EventBridge rule               | Scheduled rules are free.                                                                                                                    |
| Password hash, push keys, data key   | Parameter Store (SecureString) | Standard parameters are free; they are encrypted with the account's AWS-managed key.                                                         |
| Logs, kept one month                 | CloudWatch Logs                | Always free: 5 GB.                                                                                                                           |
| The HTTPS address                    | API Gateway (HTTP API)         | **Free for 12 months** (1 million requests a month), then about $1 per million requests: well under a cent a month here (design 5.10).       |
| The deployment packages (about 2 MB) | S3, in the bucket CDK makes    | **Not in a permanent allowance.** `cdk bootstrap` creates this bucket in every account that uses CDK. 2 MB costs about $0.00005 a month.     |

There is no EC2, no NAT gateway, no load balancer, no Secrets Manager, no
customer-managed KMS key and no CloudFront: none of them is needed.

If the other DynamoDB tables in the account already use provisioned capacity,
the 25 units are shared with them.

Set a budget alarm before anything else (Billing → Budgets → "Zero spend
budget"). It is free and tells you by email if anything ever costs money.

## Before you start

- An AWS account, and the [AWS CLI](https://docs.aws.amazon.com/cli/) signed
  in to it with rights to create the resources above (`aws sts
get-caller-identity` shows who you are).
- Node 22 (`.nvmrc`) and this repository.
- A region. Pick the one closest to you that you are happy to keep; moving
  later means starting again with an empty table. The examples use
  `eu-west-1`.

## 1. Build

```sh
npm ci
npm run build
```

This builds every part, including the web app into `packages/web/dist`, and
runs `cdk synth` once to prove the stack is sound.

## 2. Prepare the account for CDK (once per account and region)

```sh
cd infra
npx cdk bootstrap -c region=eu-west-1
```

## 3. Deploy

```sh
npx cdk deploy -c region=eu-west-1
```

CDK shows the IAM changes and asks before it makes them. When it is done it
prints the outputs:

```
SocialTrap.AppUrl = https://abc123xyz.execute-api.eu-west-1.amazonaws.com
SocialTrap.SecretsPrefix = /socialtrap
SocialTrap.WebApp = packages/web/dist
```

`AppUrl` is both the address of the web app and the **base URL** of the API
(`docs/api.md`). Keep it: the relay needs it as `SOCIALTRAP_API_URL`
(`docs/setup/raspberry-pi.md`).

## 4. Build the web app for that address and deploy again

The web app reads the API's address when it is built (`VITE_API_URL`), and
the address exists only after the first deploy. So, once:

```sh
cd ..
VITE_API_URL=https://abc123xyz.execute-api.eu-west-1.amazonaws.com npm run build
cd infra
npx cdk deploy -c region=eu-west-1
```

The address does not change on later deploys. Use the same `VITE_API_URL`
every time you build for a deploy.

## 5. Set your password

There is one account, yours, and no sign-up. The password is set from your
machine; AWS only ever gets a salted scrypt hash of it, stored encrypted.

```sh
cd ..
npm run set-password -w @socialtrap/backend -- --region eu-west-1
```

It asks for the password twice without showing it. At least 12 characters;
this password is all that stands between the internet and your messages, so
make it long and let a password manager keep it.

Run the same command again to change it. Phones that are signed in stay
signed in until you sign out on them.

Until this step is done, signing in answers "the password has not been set
yet".

## 6. Check that it works

```sh
APP=https://abc123xyz.execute-api.eu-west-1.amazonaws.com

# The web app
curl -sI "$APP/" | head -n 1                      # HTTP/2 200

# The API is there and wants a token
curl -s "$APP/app/status"                         # {"error":{"code":"unauthorized",…}}

# Sign in (type your password when asked; it is not kept in the shell history)
read -rs PASSWORD
TOKEN=$(curl -s "$APP/auth/sign-in" -H 'content-type: application/json' \
  -d "{\"password\":\"$PASSWORD\"}" | sed -E 's/.*"token":"([^"]+)".*/\1/')
unset PASSWORD
curl -s "$APP/app/status" -H "authorization: Bearer $TOKEN"
# {"now":…,"relay":{"paired":false,"online":false},"connections":[],"unseenPassed":0,"pushSubscriptions":0}
```

Then open `AppUrl` in Safari on the iPhone and follow the app's onboarding.
The next thing outside the app is the Raspberry Pi: `docs/setup/raspberry-pi.md`.

## Later

**Deploying a new version.** `git pull`, `npm ci`, build with your
`VITE_API_URL` as in step 4, `npx cdk deploy -c region=…`. The table, the
secrets and the address stay.

**Looking at what happened.** Each function logs one JSON line per event to
CloudWatch Logs (`/aws/lambda/SocialTrap-…`), kept for a month. The logs
name events and ids, never message text, passwords or tokens.

**What is stored where.**

- The DynamoDB table (`SocialTrap-Table…`): raw payloads and messages
  (deleted by themselves 90 days after they arrived), people, groups, rules,
  push subscriptions, the relay's state, the command queue. Mail passwords
  and command payloads in it are encrypted with a key that is not in the
  table. Session tokens, the relay's secret and pairing codes are stored
  only as hashes.
- Parameter Store, under `/socialtrap/`: `owner-password-hash`,
  `vapid-keys` (the Web Push key pair) and `data-key` (the key just
  mentioned). The backend creates the last two the first time it needs them.
  **Do not delete `data-key` or `vapid-keys`**: without the first, linked
  mail accounts have to be linked again; without the second, every phone has
  to turn notifications on again.

**Developing the web app against the deployed backend.** A browser on
another origin is refused unless you name it:
`npx cdk deploy -c region=… -c corsOrigins=http://localhost:5173`. Leave it
out again when you are done.

**Locked out.** Five wrong passwords lock sign-in for 15 minutes, for
everyone. Wait, or delete the item with `pk = ATTEMPTS`, `sk = signIn` from
the table.

**Taking it down.** `npx cdk destroy -c region=…` removes everything except
the table, which holds your data and is protected against deletion. To
remove that too: turn off deletion protection on the table in the DynamoDB
console and delete it, then delete the three parameters under `/socialtrap/`
in Systems Manager → Parameter Store.

## If something goes wrong

| What you see                                               | What to do                                                                                                                           |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `cdk deploy` says the account is not bootstrapped          | Step 2, with the same region.                                                                                                        |
| The web app shows "The web app was not built"              | `npm run build` did not run before the deploy. Step 4.                                                                               |
| Sign-in answers 409                                        | Step 5. If you used another stack name, pass the `SecretsPrefix` output as `--prefix`.                                               |
| The app cannot reach the API                               | It was built without `VITE_API_URL`, or with another address. Step 4.                                                                |
| `set-password` says access denied                          | The AWS CLI's identity needs `ssm:PutParameter` on `/socialtrap/*`.                                                                  |
| Requests are answered `429` by API Gateway, without a body | More than 20 requests a second reached the address. That ceiling is on purpose; it is `throttle` in `infra/lib/socialtrap-stack.ts`. |
