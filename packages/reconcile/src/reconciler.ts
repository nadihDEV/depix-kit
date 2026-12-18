import {
  DepixRateLimitError,
  type DepositListItem,
  type DepositStatusObj,
  type WithdrawStatusObj,
} from '@depix-kit/sdk';
import { attemptIdOf, isAttemptEntityId, pollOnce, type Redactor } from './observe.js';
import {
  type Budgets,
  checkSweep,
  initialBudgets,
  pause,
  planPolls,
  planSweep,
} from './planner.js';
import { type Projection, type ProjectOptions, project } from './project.js';
import type { ObservationStore } from './store.js';
import type { Divergence, EntityKind, NewObservation, Observation } from './types.js';

/** The subset of `DepixClient` the reconciler calls. Read-only on purpose. */
export interface ReconcileClient {
  depositStatus(id: string): Promise<{ data: DepositStatusObj }>;
  withdrawStatus(id: string): Promise<{ data: WithdrawStatusObj }>;
  depositsAll(query: {
    start: Date;
    end: Date;
  }): Promise<{ items: DepositListItem[]; truncated: boolean; queries: number }>;
}

export interface ReconcileState {
  budgets: Budgets;
  /** End of the last swept `GET /deposits` window (ms). */
  sweepCursor: number;
  /** Next time a sweep is due (ms). */
  nextSweepAt: number;
  /** Deposits created before this were already checked for absence from the list (ms). */
  absenceCursor?: number | undefined;
}

export interface RunReport {
  polled: number;
  deferred: number;
  sweptWindows: number;
  appended: number;
  errors: Array<{ entity?: EntityKind; entityId?: string; message: string }>;
  /** Divergences that belong to no single entity (list truncation). */
  global: Divergence[];
  state: ReconcileState;
  wakeAt: number | null;
}

export interface ReconcilerOptions extends Omit<ProjectOptions, 'now'> {
  store: ObservationStore;
  /** Needed only by `runOnce`; projecting the store works without it. */
  client?: ReconcileClient;
  now?: () => number;
  redact?: Redactor;
  /** How often to sweep `GET /deposits`. Default 5 minutes. */
  sweepEveryMs?: number;
  /** How far back the first sweep looks. Default 24 hours. */
  initialLookbackMs?: number;
}

/**
 * Thin runner around the pure rules: loads observations, projects them, asks
 * the planner what to query, calls the client, and appends what it saw. It
 * only ever reads from the API.
 */
export class Reconciler {
  readonly #o: ReconcilerOptions;
  readonly #now: () => number;

  constructor(options: ReconcilerOptions) {
    this.#o = options;
    this.#now = options.now ?? Date.now;
  }

  initialState(now = this.#now()): ReconcileState {
    const back = this.#o.initialLookbackMs ?? 24 * 3_600_000;
    return { budgets: initialBudgets(now), sweepCursor: now - back, nextSweepAt: now };
  }

  async projectOne(entity: EntityKind, id: string, now = this.#now()): Promise<Projection | null> {
    return project(await this.#o.store.byEntity(entity, id), this.#projectOptions(now));
  }

  /**
   * Projects every entity. A write-ahead attempt recorded before its API id
   * was known (`attempt:<id>`) is left out once the same attempt shows up
   * linked to a real deposit or withdrawal.
   */
  async projectAll(now = this.#now()): Promise<Projection[]> {
    const options = this.#projectOptions(now);
    const linked = new Set<string>();
    const pending: Array<{ attemptId: string; observations: Observation[] }> = [];
    const out: Projection[] = [];
    // One ordered read, grouped in memory (instead of one query per entity).
    const groups = new Map<string, Observation[]>();
    for (const o of await this.#o.store.since(0)) {
      const key = `${o.entity}\u0000${o.entityId}`;
      const g = groups.get(key);
      if (g) g.push(o);
      else groups.set(key, [o]);
    }
    for (const observations of groups.values()) {
      const entityId = (observations[0] as Observation).entityId;
      if (isAttemptEntityId(entityId)) {
        pending.push({ attemptId: attemptIdOf(entityId), observations });
        continue;
      }
      for (const o of observations)
        if (o.source === 'attempt' && typeof o.payload.attemptId === 'string')
          linked.add(o.payload.attemptId);
      const p = project(observations, options);
      if (p) out.push(p);
    }
    for (const a of pending) {
      if (linked.has(a.attemptId)) continue;
      const p = project(a.observations, options);
      if (p) out.push(p);
    }
    return out;
  }

  async runOnce(state: ReconcileState = this.initialState()): Promise<RunReport> {
    const client = this.#o.client;
    if (!client) throw new Error('Reconciler.runOnce needs a client; projecting does not.');
    const now = this.#now();
    const errors: RunReport['errors'] = [];
    const global: Divergence[] = [];
    let appended = 0;
    const append = async (o: NewObservation) => {
      await this.#o.store.append(o);
      appended++;
    };
    const at = () => this.#now();
    const obsOpts = () => ({ at: at(), ...(this.#o.redact ? { redact: this.#o.redact } : {}) });

    const projections = await this.projectAll(now);
    const plan = planPolls(now, projections, state.budgets);
    let budgets = plan.budgets;

    let polled = 0;
    for (const poll of plan.polls) {
      // A 429 earlier in this round paused only that endpoint; skip its remaining polls.
      if (budgets[poll.endpoint].pausedUntil !== undefined) continue;
      polled++;
      try {
        await append(await pollOnce(client, poll.entity, poll.entityId, obsOpts()));
      } catch (err) {
        if (err instanceof DepixRateLimitError) {
          budgets = {
            ...budgets,
            [poll.endpoint]: pause(budgets[poll.endpoint], at(), err.retryAfterMs),
          };
          errors.push({ entity: poll.entity, entityId: poll.entityId, message: err.message });
        } else {
          errors.push({
            entity: poll.entity,
            entityId: poll.entityId,
            message: String((err as Error).message ?? err),
          });
        }
      }
    }

    let sweptWindows = 0;
    let { sweepCursor, nextSweepAt, absenceCursor } = state;
    if (now >= nextSweepAt) {
      const known = projections
        .filter(
          (p) =>
            p.entity === 'deposit' &&
            p.createdKnown &&
            p.createdAt !== undefined &&
            !isAttemptEntityId(p.entityId),
        )
        .map((p) => ({ qrId: p.entityId, createdAt: p.createdAt as number }));
      for (const window of planSweep(sweepCursor, now)) {
        const bucket = budgets.deposits;
        if (bucket.pausedUntil !== undefined || bucket.tokens < 1) break;
        try {
          const list = await client.depositsAll({
            start: new Date(window.start),
            end: new Date(window.end),
          });
          budgets = {
            ...budgets,
            deposits: { ...bucket, tokens: Math.max(0, bucket.tokens - list.queries) },
          };
          const result = checkSweep({
            window,
            items: list.items,
            truncated: list.truncated,
            known,
            at: at(),
            ...(absenceCursor !== undefined ? { checkFrom: absenceCursor } : {}),
            ...(this.#o.redact ? { redact: this.#o.redact } : {}),
          });
          for (const o of result.observations) await append(o);
          global.push(...result.divergences);
          sweepCursor = window.end;
          absenceCursor = result.checkedTo;
          sweptWindows++;
        } catch (err) {
          if (err instanceof DepixRateLimitError)
            budgets = { ...budgets, deposits: pause(bucket, at(), err.retryAfterMs) };
          errors.push({ message: String((err as Error).message ?? err) });
          break;
        }
      }
      nextSweepAt = now + (this.#o.sweepEveryMs ?? 5 * 60_000);
    }

    const nextState: ReconcileState = { budgets, sweepCursor, nextSweepAt, absenceCursor };
    const wakeAt = plan.wakeAt === null ? nextSweepAt : Math.min(plan.wakeAt, nextSweepAt);
    return {
      polled,
      deferred: plan.deferred,
      sweptWindows,
      appended,
      errors,
      global,
      state: nextState,
      wakeAt,
    };
  }

  #projectOptions(now: number): ProjectOptions {
    const {
      store: _s,
      client: _c,
      now: _n,
      redact: _r,
      sweepEveryMs: _e,
      initialLookbackMs: _l,
      ...rest
    } = this.#o;
    return { ...rest, now };
  }
}
