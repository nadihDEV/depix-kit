# @depix-kit/simulator

> **Unofficial.** Independent, not affiliated with or endorsed by the API operator. All data is fictitious.
> The simulator never talks to the real API.

Local mock of the Pix2DePix API, built from the public documentation
(https://docs.eulen.app). Behaviour that the docs do not describe is a
configuration option and is listed as an assumption in `src/config.ts`
(`CONFIG_SOURCES`).

```sh
pnpm --filter @depix-kit/simulator dev     # http://127.0.0.1:4010/api
```

| Env var                    | Default     | Meaning                         |
| -------------------------- | ----------- | ------------------------------- |
| `DEPIX_SIM_PORT`           | `4010`      | Port                            |
| `DEPIX_SIM_HOST`           | `127.0.0.1` | Loopback only                   |
| `DEPIX_SIM_SCENARIO`       | `demo`      | See `GET /_sim/scenarios`       |
| `DEPIX_SIM_SEED`           | `42`        | Deterministic data              |
| `DEPIX_SIM_TIME_SCALE`     | `1`         | Simulated time speed            |
| `DEPIX_SIM_WEBHOOK_BASE`   | none        | Your receiver, loopback only    |
| `DEPIX_SIM_WEBHOOK_SECRET` | fictitious  | Basic secret, at least 16 chars |

The control API under `/_sim` lets you pay deposits, open MED claims, fund or
return withdrawals, advance the clock and redeliver webhooks. It does not exist
in the real API.
