import type { EntityKind, NewObservation, Observation } from './types.js';

export interface EntityRef {
  entity: EntityKind;
  entityId: string;
}

/**
 * Append-only log of observations. The panel implements it on SQLite; this
 * package ships an in-memory version for tests and the CLI.
 */
export interface ObservationStore {
  append(observation: NewObservation): Promise<Observation>;
  byEntity(entity: EntityKind, entityId: string): Promise<Observation[]>;
  entities(): Promise<EntityRef[]>;
  /** Observations with `seq > afterSeq`, oldest first. */
  since(afterSeq: number, limit?: number): Promise<Observation[]>;
}

const key = (entity: EntityKind, id: string) => `${entity}\u0000${id}`;

export class MemoryObservationStore implements ObservationStore {
  readonly #all: Observation[] = [];
  readonly #byKey = new Map<string, Observation[]>();

  async append(observation: NewObservation): Promise<Observation> {
    const stored: Observation = Object.freeze({
      ...observation,
      seq: this.#all.length + 1,
    }) as Observation;
    this.#all.push(stored);
    const k = key(stored.entity, stored.entityId);
    const list = this.#byKey.get(k);
    if (list) list.push(stored);
    else this.#byKey.set(k, [stored]);
    return stored;
  }

  async byEntity(entity: EntityKind, entityId: string): Promise<Observation[]> {
    return [...(this.#byKey.get(key(entity, entityId)) ?? [])];
  }

  async entities(): Promise<EntityRef[]> {
    const seen: EntityRef[] = [];
    for (const list of this.#byKey.values()) {
      const first = list[0];
      if (first) seen.push({ entity: first.entity, entityId: first.entityId });
    }
    return seen;
  }

  async since(afterSeq: number, limit = Number.POSITIVE_INFINITY): Promise<Observation[]> {
    return this.#all.slice(Math.max(0, afterSeq), Math.max(0, afterSeq) + limit);
  }
}
