/**
 * `ObservationStore` on `node:sqlite` (Node 22.13+). This is the only module
 * of the package that touches disk, and the main entry does not import it:
 * use `@depix-kit/reconcile/sqlite`. The CLI and the panel share one file.
 */
import { DatabaseSync } from 'node:sqlite';
import type { EntityRef, ObservationStore } from './store.js';
import type { EntityKind, NewObservation, Observation, ObservationSource } from './types.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS observations (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  entity TEXT NOT NULL CHECK (entity IN ('deposit', 'withdraw')),
  entity_id TEXT NOT NULL,
  source TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  raw_status TEXT,
  webhook_id TEXT,
  payload TEXT NOT NULL,
  payload_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS observations_entity ON observations (entity, entity_id, seq);
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

interface Row {
  seq: number;
  entity: EntityKind;
  entity_id: string;
  source: ObservationSource;
  observed_at: number;
  raw_status: string | null;
  webhook_id: string | null;
  payload: string;
  payload_hash: string;
}

function toObservation(r: Row): Observation {
  return {
    seq: Number(r.seq),
    entity: r.entity,
    entityId: r.entity_id,
    source: r.source,
    observedAt: Number(r.observed_at),
    ...(r.raw_status !== null ? { rawStatus: r.raw_status } : {}),
    ...(r.webhook_id !== null ? { webhookId: r.webhook_id } : {}),
    payload: JSON.parse(r.payload) as Record<string, unknown>,
    payloadHash: r.payload_hash,
  };
}

export class SqliteObservationStore implements ObservationStore {
  readonly db: DatabaseSync;

  /** `path` is a file, or `:memory:`. */
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA);
  }

  async append(o: NewObservation): Promise<Observation> {
    const r = this.db
      .prepare(
        `INSERT INTO observations (entity, entity_id, source, observed_at, raw_status, webhook_id, payload, payload_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .get(
        o.entity,
        o.entityId,
        o.source,
        o.observedAt,
        o.rawStatus ?? null,
        o.webhookId ?? null,
        JSON.stringify(o.payload),
        o.payloadHash,
      ) as unknown as Row;
    return toObservation(r);
  }

  async byEntity(entity: EntityKind, entityId: string): Promise<Observation[]> {
    const rows = this.db
      .prepare('SELECT * FROM observations WHERE entity = ? AND entity_id = ? ORDER BY seq')
      .all(entity, entityId) as unknown as Row[];
    return rows.map(toObservation);
  }

  async entities(): Promise<EntityRef[]> {
    const rows = this.db
      .prepare(
        'SELECT entity, entity_id FROM observations GROUP BY entity, entity_id ORDER BY MIN(seq)',
      )
      .all() as unknown as Array<{ entity: EntityKind; entity_id: string }>;
    return rows.map((r) => ({ entity: r.entity, entityId: r.entity_id }));
  }

  async since(afterSeq: number, limit = -1): Promise<Observation[]> {
    const rows = this.db
      .prepare('SELECT * FROM observations WHERE seq > ? ORDER BY seq LIMIT ?')
      .all(afterSeq, limit) as unknown as Row[];
    return rows.map(toObservation);
  }

  /** Small JSON key-value table for runner state (budgets, sweep cursor). */
  getJson<T>(key: string): T | undefined {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row ? (JSON.parse(row.value) as T) : undefined;
  }

  setJson(key: string, value: unknown): void {
    this.db
      .prepare(
        'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(key, JSON.stringify(value));
  }

  close(): void {
    this.db.close();
  }
}
