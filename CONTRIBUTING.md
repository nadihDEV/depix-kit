# Contributing

Thanks for helping. depix-kit is an unofficial community project, so a few rules matter more here than in most repositories.

## Ground rules

- **Never point anything at the production API.** Not in code, tests, examples or docs. Use the simulator. CI scans the repository for the production host and fails if it finds it.
- **No real data.** No real names, CPFs, Pix keys, addresses, tokens or credentials, not even in a test. Fictitious data follows the patterns in `packages/simulator/src/fixtures.ts`: names starting with "FICTÍCIO", repeated-digit CPFs such as `111.111.111-11`, Pix keys under `@exemplo.invalid`.
- **Cite every API behavior.** If you add or change how the SDK, simulator or reconciler handles the API, add the source (a code from `packages/sdk/src/sources.ts`) to the schema `.meta()` or to the rule table. If the docs don't say it, mark it as an assumption and make it configurable when you can.
- **No third-party branding.** No company names, logos, colors or domains other than the documentation links. CI checks this.

## Setup

```sh
pnpm install
pnpm dev     # simulator on :4010, panel on :3000
```

Node 22.13+ and pnpm 10 are required.

## Before you open a pull request

```sh
pnpm lint             # Biome (pnpm format fixes most of it)
pnpm typecheck
pnpm test             # coverage must stay at 90% or more for the SDK and reconcile
pnpm check:forbidden  # production host and secret scan
pnpm docs:gen         # if you touched a schema, a rule table or a source
pnpm test:e2e         # if you touched the panel
```

`pnpm test:e2e` needs Chromium. Run `pnpm --filter @depix-kit/panel exec playwright install chromium` once, or set `CHROME_PATH` to a local Chrome.

## Commits

Small commits with [Conventional Commits](https://www.conventionalcommits.org/) subjects and a scope: `feat(sdk): ...`, `fix(reconcile): ...`, `docs: ...`, `test(panel): ...`. One change per commit, so the history explains itself.

## Reporting a docs mismatch

If the public documentation changes, or the simulator behaves differently from it, open an issue with the page URL and the date you read it. That is the most useful contribution of all: every assumption in [docs/behaviors.md](docs/behaviors.md) is waiting for one.

## Security

Please don't open a public issue for a security problem. Use GitHub's private vulnerability reporting on this repository instead.
