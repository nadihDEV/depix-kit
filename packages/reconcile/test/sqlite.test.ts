import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { fromDepositStatus, fromNotFound, manualNote } from '../src/observe.js';
import { project } from '../src/project.js';
import { SqliteObservationStore } from '../src/sqlite.js';
import { T0 } from './helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'depix-kit-reconcile-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const dep = {
  qrId: 'q1',
  status: 'pending',
  valueInCents: 1,
  payerName: '',
  payerTaxNumber: '',
  payerEUID: '',
  pixKey: '',
  expiration: '',
};

describe('SqliteObservationStore', () => {
  it('stores, reads back and survives reopening', async () => {
    const file = join(dir, 'obs.db');
    const a = new SqliteObservationStore(file);
    const first = await a.append(fromDepositStatus(dep, { at: T0 }));
    await a.append(fromNotFound('withdraw', 'w1', { at: T0 + 1 }));
    await a.append(manualNote('deposit', 'q1', { text: 'hello' }, { at: T0 + 2 }));
    a.setJson('state', { cursor: 5 });
    a.setJson('state', { cursor: 6 });
    expect(first).toMatchObject({ seq: 1, entityId: 'q1', rawStatus: 'pending' });
    expect(first).not.toHaveProperty('webhookId');
    a.close();

    const b = new SqliteObservationStore(file);
    expect(await b.entities()).toEqual([
      { entity: 'deposit', entityId: 'q1' },
      { entity: 'withdraw', entityId: 'w1' },
    ]);
    const obs = await b.byEntity('deposit', 'q1');
    expect(obs.map((o) => o.source)).toEqual(['poll_status', 'manual']);
    expect(project(obs, { now: T0 + 3 })?.history.at(-1)?.note).toBe('hello');
    expect((await b.since(1)).map((o) => o.seq)).toEqual([2, 3]);
    expect((await b.since(0, 1)).map((o) => o.seq)).toEqual([1]);
    expect(b.getJson('state')).toEqual({ cursor: 6 });
    expect(b.getJson('missing')).toBeUndefined();
    b.close();
  });
});
