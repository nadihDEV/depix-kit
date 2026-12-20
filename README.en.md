# depix-kit

> **Unofficial project.** depix-kit is not affiliated with, endorsed by or maintained by [removido]. It never calls the production API, ships no credentials, and every piece of data in it is fictitious. Each API behavior is taken from [removido]'s public documentation at [docs.eulen.app](https://docs.eulen.app/) and cited in the code. Anything the docs do not say is marked as an assumption.

[Português](README.pt-BR.md) · [Architecture](docs/architecture.md) · [Behaviors and sources](docs/behaviors.md)

A toolkit for teams integrating the Pix2DePix API: a typed TypeScript SDK, a local simulator, a reconciliation panel and a CLI.

![The reconciliation panel running against the simulator](docs/media/panel.gif)

## The problem

Integrating a payments API is the easy part. Keeping your books right afterwards is where the work is. From the public docs:

- **No idempotency key and no client reference.** When a `POST /deposit` times out, you can't tell whether the QR code exists, and retrying may create a second one.
- **Webhooks are signals, not facts.** They use a shared secret, not a signature. The docs say retries and ordering are best effort, and they contradict each other on the details. A late webhook can describe an older state.
- **Status is not monotonic.** A deposit that looked final can become `refunded` after a MED (a Pix refund claim). A withdrawal marked `sent` can come back as `returned`.
- **Lists are capped.** `GET /deposits` returns at most 200 rows with no pagination, and there is no endpoint to list withdrawals at all.
- **There is no sandbox.** Testing these edge cases against the real API is not an option.

depix-kit treats every webhook, status query and list row as an observation, works out the confirmed state from them, and shows you each place where they disagree.

## Quickstart

Needs Node 22.13+ and pnpm 10.

```sh
pnpm install
pnpm dev
# open http://127.0.0.1:3000
```

`pnpm dev` starts the simulator on `:4010` with seven days of fictitious history, then starts the panel on `:3000`. The panel registers its own webhooks with the simulator and begins reconciling. Nothing to configure.

## What's inside

| Package                                      | What it is                                                                                                                                                              |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@depix-kit/sdk`](packages/sdk)             | Typed client: JWT refresh, a retry table with a cited source on every row, write-ahead attempts, deposit recovery, address validation per network, webhook verification |
| [`@depix-kit/simulator`](packages/simulator) | Local stand-in for the API, with scenarios (timeouts, duplicates, out-of-order webhooks, MEDs, rate limits) and a `/_sim` control API                                   |
| [`@depix-kit/reconcile`](packages/reconcile) | Pure reconciliation engine: append-only observations, projection, 17 divergence types, a polling planner that keeps to 80% of the rate limits                           |
| [`@depix-kit/cli`](packages/cli)             | `depix-kit` command for scripts and support: create, query, recover, verify webhooks, reconcile                                                                         |
| [`apps/panel`](apps/panel)                   | Next.js panel: deposit and withdrawal lists, a timeline per transaction, divergences, MEDs, CSV export, dark mode                                                       |

## Architecture

```mermaid
flowchart LR
  SDK["@depix-kit/sdk"]
  REC["@depix-kit/reconcile<br/>(pure, no I/O)"]
  SIM["@depix-kit/simulator"]
  CLI["@depix-kit/cli"]
  PANEL["apps/panel"]
  CLI -->|SDK| SIM
  PANEL -->|SDK, server only| SIM
  SIM -->|webhooks| PANEL
  PANEL --> REC
  CLI --> REC
  REC -. types .-> SDK
  PROD[("production API")]
  SDK -.-x|blocked by default| PROD
  CLI -.-x|always blocked| PROD
  PANEL -.-x|always blocked| PROD
```

The production host is blocked three times over. The SDK has no default URL and refuses the production host unless you pass `allowProduction: true`, which this repository never does. The CLI and the panel refuse it with no override. Tests run with outbound network blocked, and CI scans the repository for the host. More in [docs/architecture.md](docs/architecture.md).

## SDK examples

Create a deposit, and recover it if the response is lost:

```ts
import { createDepixClient, DepixIndeterminateOperationError } from '@depix-kit/sdk';

const client = createDepixClient({
  baseUrl: 'http://127.0.0.1:4010/api', // the simulator
  credentials: {
    clientId: process.env.DEPIX_CLIENT_ID!,
    clientSecret: process.env.DEPIX_CLIENT_SECRET!,
  },
  onAttempt: (attempt) => db.saveAttempt(attempt), // write-ahead record of every POST
});

try {
  const { data } = await client.deposit({ amountInCents: 1500, timeout: 3600 });
  console.log(data.id, data.qrCopyPaste);
} catch (err) {
  if (!(err instanceof DepixIndeterminateOperationError)) throw err;
  // The QR code may exist. Do not resend: look for it.
  const found = await client.recoverDeposit(err.attempt, { knownIds: await db.knownQrIds() });
  if (found.kind === 'found') console.log('it was created:', found.deposit.qrId);
}
```

Receive webhooks (any framework that speaks `Request` and `Response`):

```ts
import { createWebhookHandler } from '@depix-kit/sdk';

export const POST = createWebhookHandler({
  type: 'deposit',
  secrets: [process.env.DEPIX_WEBHOOK_SECRET!], // more than one lets you rotate
  async onEvent(event, { webhookId }) {
    await queue.push({ qrId: event.qrId, webhookId }); // then confirm with GET /deposit-status
  },
});
```

Check a payout address before using it:

```ts
import { validateAddress } from '@depix-kit/sdk';

const v = validateAddress(address, { purpose: 'deposit' });
if (!v.valid) throw new Error(v.message); // wrong network, bad checksum, unsupported prefix
```

## Retry strategy

The API has no idempotency key, so the SDK never repeats a write unless the API guarantees that nothing was created. The policy is a data table (`RETRY_RULES`), and every row cites the docs.

| Situation                                             | Reads                         | Writes                                |
| ----------------------------------------------------- | ----------------------------- | ------------------------------------- |
| 401                                                   | refresh the token, retry once | refresh the token, retry once*        |
| 429 with `Retry-After`                                | wait, retry                   | wait, retry                           |
| 503 with `Retry-After` (maintenance, nothing created) | wait, retry                   | wait, retry                           |
| 500, 502, 503 without `Retry-After`                   | backoff with jitter           | **stop: indeterminate**, run recovery |
| network failure or client timeout                     | backoff with jitter           | **stop: indeterminate***              |
| 4xx, 422 compliance, 520 business rejection           | fail                          | fail                                  |

\* Assumption, listed in [docs/behaviors.md](docs/behaviors.md).

An indeterminate deposit can be found with `recoverDeposit`, which lists deposits around the attempt and matches on the amount and expiration. A withdrawal can't be recovered that way, because no endpoint lists withdrawals. Always send `timeout`, so that an unknown withdrawal expires unfunded before you try again.

## How reconciliation works

1. Every input is stored as an observation and never changed: the create response, each webhook, each status query, each list row, each manual note.
2. A projection folds an item's observations into its state. A status query is the authority; a webhook stays provisional until a query confirms it.
3. When the inputs disagree, a divergence is raised with a severity, an action and its sources. Examples: a webhook the status query contradicts, a status change with no webhook, a deposit missing from the list, a MED on an unknown deposit.
4. A planner decides what to query next and keeps to 80% of each documented rate limit. New items are queried every minute, settled ones less often, and settled deposits are watched for 90 days because MEDs come late. The 90 days is an assumption you can configure.

## Development

```sh
pnpm test        # unit and integration tests (Vitest), coverage ≥ 90% on the SDK and reconcile
pnpm test:e2e    # Playwright: starts a fresh simulator and panel
pnpm lint        # Biome
pnpm typecheck
pnpm docs:gen    # regenerates docs/sources.md and docs/behaviors.md from the code
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Roadmap

- [ ] Publish the packages on npm (not done yet; it needs maintainer approval)
- [ ] OpenAPI document generated from the Zod schemas
- [ ] Postgres observation store next to SQLite
- [ ] Panel: sign-in, and the reconciler running as a separate worker
- [ ] Re-check the behaviors marked as assumptions as the public docs change
- [ ] English translation of the panel

## Credits

All API knowledge comes from [removido]'s public Pix2DePix documentation at [docs.eulen.app](https://docs.eulen.app/). Every page used is listed in [docs/sources.md](docs/sources.md). depix-kit is a community project and has no relationship with [removido].

## License

[MIT](LICENSE)
