# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/). Nothing has been published to npm yet.

## [Unreleased]

### Added

- `@depix-kit/sdk`: typed client for the Pix2DePix API with Zod schemas that cite the public docs, RS256 token refresh (single-flight, cross-process lock), a retry table with a source per row, write-ahead attempts, `recoverDeposit`, per-network address validation with bech32 and blech32 checksums, and webhook verification with a web-standard handler.
- `@depix-kit/simulator`: local stand-in for the API with 18 scenarios (timeouts, maintenance, rate limits, duplicate and out-of-order webhooks, MEDs, returned withdrawals, list overflow), a webhook dispatcher that follows either reading of the docs, and a `/_sim` control API.
- `@depix-kit/reconcile`: pure reconciliation engine with append-only observations, projection into status and timeline, 17 divergence types, a polling planner held to 80% of the documented rate limits, and an optional `node:sqlite` store.
- `@depix-kit/cli`: `depix-kit` command for API calls, recovery, address and webhook checks, reconciliation and simulator control.
- Reconciliation panel (`apps/panel`): deposits, withdrawals, transaction timeline, divergences, MEDs, CSV export, simulator controls, light and dark themes. `pnpm dev` runs it with the simulator and no configuration.
- Production guard in three layers, a forbidden-content scan, blocked egress in tests, Playwright end-to-end tests and generated `docs/sources.md` and `docs/behaviors.md`.
