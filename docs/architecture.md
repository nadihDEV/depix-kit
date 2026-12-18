# Architecture

> depix-kit is an unofficial project with no relationship to [removido]. Every API behavior described here comes from the public documentation at [docs.eulen.app](https://docs.eulen.app/). Source codes in brackets, like [DEP] or [WH], point to the table in [sources.md](sources.md). Behaviors the docs do not state are marked **assumption**; the full list is in [behaviors.md](behaviors.md).

## Decisions at a glance

| Topic            | Decision                                                                                                                 | Why                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Monorepo         | pnpm workspaces and Turborepo. Four packages (`sdk`, `simulator`, `reconcile`, `cli`) and one private app (`panel`)      | Turbo runs `dev` in parallel and caches builds. Reconciliation logic stays reusable outside the panel |
| Schemas          | One place, `@depix-kit/sdk` (Zod 4). Every schema carries `source` or `assumption` in `.meta()`                          | One set of types for SDK, simulator and panel, and the docs generator reads the citations from it     |
| SDK              | ESM only, Node 22.13+, injectable `fetch`. Its only dependency is `zod`                                                  | Small, edge-friendly, testable in memory                                                              |
| Retry            | A declarative table with a source on every row. A POST is never repeated blindly. Recovery is an explicit call           | The API has no idempotency key and no client reference                                                |
| Reconciliation   | A pure package with no I/O: append-only observations, a projection, a divergence taxonomy and a budgeted polling planner | Status is not monotonic. The timeline comes for free and tests are deterministic                      |
| Panel            | Next.js 16 (App Router), Tailwind 4, next-themes. Storage in `node:sqlite` behind an interface                           | SQLite ships with Node, so `pnpm install` needs no native build                                       |
| Simulator        | Hono, testable in memory through `app.fetch`. Scenarios, a deterministic seed and a `/_sim` control API                  | Same Request/Response model as the SDK. Integration tests need no open port                           |
| Production guard | Three layers: SDK, CLI and panel; plus a repository scan and blocked egress in tests                                     | Makes "never call the production API" checkable by machines                                           |
| Tooling          | TypeScript 7 (`tsc`), Biome 2, Vitest 5 with v8 coverage, fast-check, Playwright                                         | One linter and formatter, strict types (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`)     |

## Diagram

```mermaid
flowchart LR
  subgraph repo["depix-kit"]
    SDK["@depix-kit/sdk<br/>client · auth · retry · schemas<br/>address · webhooks · errors"]
    REC["@depix-kit/reconcile<br/>(pure, no I/O)<br/>observations · projection · divergences · planner"]
    SIM["@depix-kit/simulator<br/>Hono · scenarios · /_sim<br/>webhook dispatcher"]
    CLI["@depix-kit/cli"]
    PANEL["apps/panel (private)<br/>Next.js 16 · node:sqlite"]
  end
  CLI -->|SDK| SIM
  PANEL -->|"SDK (server only)"| SIM
  SIM -->|"webhooks, Basic secret"| PANEL
  PANEL --> REC
  CLI --> REC
  REC -. types .-> SDK
  SIM -. responses validated by .-> SDK
  PROD[("production API")]
  SDK -.-x|"blocked by default"| PROD
  CLI -.-x|"always blocked"| PROD
  PANEL -.-x|"always blocked"| PROD
```

```
pnpm dev ─► turbo builds the packages
          ├─► simulator :4010  (scenario "demo", seed 42) ──webhooks──┐
          └─► panel     :3000  (Next dev + reconciler)          ◄────┘
                 └─ SDK ─► http://127.0.0.1:4010/api  (loopback only)
```

## Layout

```
packages/sdk        @depix-kit/sdk        client, auth, transport, retry, errors, schemas, address, webhooks
packages/reconcile  @depix-kit/reconcile  pure engine; optional node:sqlite store at /sqlite
packages/simulator  @depix-kit/simulator  bin depix-sim
packages/cli        @depix-kit/cli        bin depix-kit
apps/panel          private, never published
tools/              check-forbidden, gen-docs, no-egress
docs/               architecture.md, sources.md and behaviors.md (generated)
```

## Source traceability

1. `sources.ts` maps short codes to documentation URLs.
2. Every schema declares `.meta({ source })` or `.meta({ source, assumption })`.
3. Behaviors are data tables with a source per row: retry rules, webhook rules, the status graph, rate limits, the divergence list and the polling schedule.
4. `pnpm docs:gen` reads those tables from the built packages and writes `docs/sources.md` and `docs/behaviors.md`. CI fails if the generated files are out of date.

Enums are open: an unknown status from the API is kept as a raw string and flagged for review, never thrown away. Objects are parsed loosely, because the docs describe the API as append-only [ERR].

## SDK

```ts
const client = createDepixClient({
  baseUrl,                           // required, no default
  credentials: { clientId, clientSecret },
  tokenStore?, logger?, clock?, fetch?, timeouts?, onAttempt?,
  allowProduction?: false,           // never set in this repository
});
client.ping() · client.userInfo() · client.deposit() · client.depositStatus(id) · client.deposits(range)
client.withdraw() · client.withdrawStatus(id) · client.recoverDeposit(attempt, { knownIds })
```

**Errors.** Every error has a `kind` and an `outcome`: `not_created`, `indeterminate`, `final` or `retryable`. One parser handles the three error envelopes in the docs and decides on status, `messageCode` and `denialCode`, never on the message text [ERR].

**Retry.**

| Situation                                  | GET                      | POST                                                             | Source        |
| ------------------------------------------ | ------------------------ | ---------------------------------------------------------------- | ------------- |
| 401                                        | refresh, retry once      | refresh, retry once (**assumption**: rejected before processing) | [AUTH]        |
| 429                                        | wait for `Retry-After`   | wait, retry once                                                 | [ERR] [LIM]   |
| 503 with `Retry-After`                     | wait, retry              | `not_created`, retry once                                        | [ERR] [RETRY] |
| 500, 502, 503 without it, timeout, network | backoff with full jitter | **indeterminate, no retry**                                      | [RETRY]       |
| 400, 403, 404, 413, 422, 520, non-JSON     | final                    | final                                                            | [ERR] [FW]    |

Timeouts are 15 s for reads and 45 s for writes (**assumption**, configurable: the server limit is not documented).

**Write-ahead attempts.** Before a POST is sent, the SDK hands an `OperationAttempt` (operation, start time, request without secrets) to `onAttempt`. If the process dies mid-request, the attempt is still on disk and can be recovered.

**Deposit recovery.** `recoverDeposit` lists deposits in a window around the attempt (splitting it if the 200-row cap is hit), drops ids you already know, queries each candidate and scores it on amount and expiration. It returns `found`, `ambiguous` or `not_found` and never re-sends on its own. A lost QR code never reached a payer, so it expires at no cost [DEP].

**Withdrawals.** There is no list endpoint [WD], so an indeterminate withdrawal cannot be recovered. Always send `timeout`; after it passes, an unfunded withdrawal has expired and a manual retry is safe.

**Auth.** RS256 JWT with single-use refresh tokens [AUTH]. Refresh is single-flight inside a process, and a `TokenStore` with `withLock` coordinates across processes. A rotated refresh token is never presented again, because replay revokes the session.

**Webhooks.** `verifyWebhook` compares the `Authorization` header against one or more secrets in constant time (the docs specify Basic with a literal secret, not an HMAC [WH]). `createWebhookHandler` returns a `Request → Response` function, deduplicates by `X-Webhook-Id`, and answers 200 only after `onEvent` resolves, because only 200 and 201 count as delivered.

## Reconciliation

**Observations.** Each input is stored once and never edited: `create_response`, `webhook`, `poll_status`, `poll_list`, `med_webhook`, `attempt`, `manual`. Payloads are redacted and hashed.

**Projection.** `project(observations)` gives status, timeline, divergences and the next poll time. The latest status query is the authority; a webhook moves the status only provisionally until a query agrees. A table of expected transitions with sources covers `pending → under_review → approved → depix_sent`, `approved/depix_sent → refunded` (MED), `sent → returned` and `error → sending → sent` [ST]. A transition outside the graph is a divergence, never an exception.

**Divergences.** Seventeen codes, each with a severity, an action and sources: `DUPLICATE_WEBHOOK`, `DUPLICATE_PAYLOAD`, `WEBHOOK_NOT_CONFIRMED`, `STATUS_MISMATCH`, `MISSING_WEBHOOK`, `NOT_IN_LIST`, `UNEXPECTED_TRANSITION`, `OUT_OF_ORDER`, `POST_TERMINAL_CHANGE`, `UNKNOWN_STATUS`, `AMOUNT_MISMATCH`, `ORPHAN_MED`, `STALE_PENDING`, `INDETERMINATE_CREATE`, `REMOTE_NOT_FOUND`, `LIST_TRUNCATED`, `WEBHOOK_AUTH_FAILED`. Details and sources in [behaviors.md](behaviors.md).

**Planner.** Pure and budgeted. A token bucket per endpoint at 80% of the documented limit [LIM]; a 429 pauses only that endpoint. Priority goes to webhooks awaiting confirmation, then indeterminate creates, then pending items close to expiry, then recent changes. Settled items are polled less and less often until a watch horizon of 90 days (**assumption**: the docs don't give the MED window). The `/deposits` sweep walks one-hour windows with 15 minutes of overlap, and a window that still returns 200 rows at the minimum size raises `LIST_TRUNCATED`.

## Simulator

Hono app with the `/api` routes (auth, ping, deposit, deposit-status, deposits, user-info, withdraw, withdraw-status), the three error envelopes, `X-Request-ID` and `X-Nonce`. RS256 keys are generated at boot, so no key is stored in the repository. Every response is validated with the SDK schemas in tests.

Scenarios: `demo` (default: seven days of history covering every divergence), `manual`, `happy`, `post-timeout-created`, `maintenance`, `flaky-network`, `compliance-blocked`, `rate-limited`, `edge-rejection`, `webhooks-backoff-24h`, `webhooks-single-attempt`, `webhooks-chaos`, `med`, `withdraw-returned`, `withdraw-error-then-sent`, `under-bank-review`, `unknown-status`, `deposits-overflow`.

The docs disagree on webhook retries and ordering, so both readings are scenarios: `webhooks-backoff-24h` follows the guide and `webhooks-single-attempt` follows the endpoint specs. Webhooks are sent only to loopback targets.

The `/_sim` control API pays QR codes, opens MEDs, funds or returns withdrawals, moves the clock, switches scenario and resends webhooks. It accepts only local `Host` headers and JSON bodies.

Fictitious data everywhere: names marked "FICTÍCIO", Pix keys under `@exemplo.invalid` (RFC 2606), CPFs made of repeated digits, ids prefixed `sim`, bank transaction ids prefixed `SIMFAKE`.

## Panel

Server components read projections from the reconciler running inside the Next.js process (`instrumentation.ts`). Pages: overview, deposits, withdrawals, transaction timeline, divergences, MEDs, CSV export, and a simulator control page in development. The UI is in Portuguese, with light and dark themes. `proxy.ts` refuses any `Host` that is not local (421), as protection against DNS rebinding.

## CLI

`depix-kit` with `ping`, `deposit create|status|list|recover`, `withdraw create|status`, `address validate`, `webhook verify`, `reconcile run|show` and `sim ...`. Output is plain text or `--json`. It only talks to loopback hosts.

## Production guard

1. The SDK has no default URL and refuses the production host unless `allowProduction: true` is passed. Nothing in this repository passes it.
2. The CLI and the panel accept only loopback hosts, with no override.
3. `tools/check-forbidden.ts` scans the repository for the production host and for secrets, and tests run with outbound network blocked (`tools/no-egress.ts`).

## Tests and CI

- Vitest for unit and integration, with coverage thresholds of 90% on the SDK and reconcile. fast-check for properties such as address checksums and payload hashing.
- Playwright end to end against a fresh simulator and panel, with screenshots.
- CI on GitHub Actions: lint, forbidden-content scan, typecheck, tests, build, generated docs up to date, and the e2e job.
