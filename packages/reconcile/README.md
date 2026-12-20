# @depix-kit/reconcile

> **Unofficial.** Independent, not affiliated with or endorsed by the API operator. Examples use fictitious data.

Pure reconciliation rules for Pix2DePix integrations. No network or disk access:
you feed it observations (create responses, webhooks, status queries, list rows,
SDK write-ahead attempts, operator notes) and it returns, for each deposit or
withdrawal:

- the current status, and whether a status query has confirmed it;
- a timeline;
- divergences, each with a severity, an action and the docs it rests on;
- when to query it next.

A small `Reconciler` runner calls a read-only subset of the SDK on a budget of
80% of the documented rate limits and appends what it sees.

```ts
import { MemoryObservationStore, Reconciler, fromWebhook } from '@depix-kit/reconcile';

const store = new MemoryObservationStore();
const reconciler = new Reconciler({ store, client }); // client = createDepixClient(...)

// in your webhook handler
await store.append(fromWebhook(event, webhookId, { at: Date.now() }));

// on a timer
let state = reconciler.initialState();
const report = await reconciler.runOnce(state);
state = report.state;
```

Rules that the public documentation does not spell out (the full status graph,
which statuses always send a webhook, the MED window, polling intervals) are
exported with an `assumption` note and can be configured. See
`GRAPH_SOURCES`, `EXPECT_WEBHOOKS_SOURCES`, `SCHEDULE_SOURCES`, `LIMIT_SOURCES`
and `DIVERGENCES`.
