# @depix-kit/cli

> **Unofficial.** Independent, not affiliated with or endorsed by the API operator. It talks to the local
> simulator, or to a test host you list in `DEPIX_ALLOWED_HOSTS`. The production
> API host is refused with no override.

```sh
depix-kit ping
depix-kit deposit create --amount 1500 --store depix.db
depix-kit sim pay <qrId>
depix-kit reconcile run --once --store depix.db
depix-kit reconcile show --open --store depix.db
```

| Command                                                  | What it does                                                                                                                        |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `ping`                                                   | `GET /ping`                                                                                                                         |
| `deposit create\|status\|list\|recover`                  | Create a QR code, read one, list a range (splitting it past 200 rows), or find what an indeterminate POST created without resending |
| `withdraw create\|status`                                | Create or read a withdrawal                                                                                                         |
| `address validate <addr>`                                | Offline network and checksum check                                                                                                  |
| `webhook verify`                                         | Offline check of a body read from stdin, like your endpoint would do                                                                |
| `reconcile run\|show`                                    | One reconciliation round, or the stored view with divergences                                                                       |
| `sim scenarios\|scenario\|reset\|pay\|med\|fund\|return` | Drive the simulator                                                                                                                 |

Add `--json` before the command for machine-readable output. `--store <file>`
(or `DEPIX_STORE`) is a SQLite file the panel can share.

| Env var                                  | Default                                                  |
| ---------------------------------------- | -------------------------------------------------------- |
| `DEPIX_BASE_URL`                         | `http://127.0.0.1:4010/api`                              |
| `DEPIX_SIM_URL`                          | origin of `DEPIX_BASE_URL`                               |
| `DEPIX_CLIENT_ID`, `DEPIX_CLIENT_SECRET` | the simulator's fictitious credentials, on loopback only |
| `DEPIX_ALLOWED_HOSTS`                    | none (comma-separated)                                   |
| `DEPIX_WEBHOOK_SECRET`                   | none                                                     |

Exit codes: `0` ok, `1` error or rejection, `2` usage or refused host,
`3` the write may have happened (run `deposit recover`).
