import { describe, expect, it } from 'vitest';
import {
  CONFIG_SOURCES,
  createRng,
  createSimulator,
  DEFAULT_CONFIG,
  fakePerson,
  fakeQrPayload,
  getScenario,
  nextBackoff,
  SCENARIOS,
  SimClock,
} from '../src/index.js';
import { setup } from './helpers.js';

describe('demo scenario', () => {
  it('is reproducible and full of fictitious, clearly marked data', async () => {
    const a = createSimulator({ scenario: 'demo', seed: 42 });
    const b = createSimulator({ scenario: 'demo', seed: 42 });
    const ids = (s: typeof a) => [...s.engine.state.deposits.keys()];
    expect(ids(a)).toEqual(ids(b));
    const deposits = [...a.engine.state.deposits.values()];
    expect(deposits.length).toBeGreaterThan(40);
    const statuses = new Set(deposits.map((d) => d.status));
    for (const s of [
      'depix_sent',
      'expired',
      'refunded',
      'under_bank_review',
      'delayed',
      'unknown',
    ])
      expect(statuses).toContain(s);
    for (const d of deposits) {
      expect(d.depixAddress).toContain('fake');
      if (d.payer) {
        expect(d.payer.name).toMatch(/^FICTÍCIO /);
        expect(d.payer.taxNumber).toMatch(/^(\d)\1{10}$/);
      }
    }
    const withdrawals = [...a.engine.state.withdrawals.values()];
    expect(withdrawals.length).toBeGreaterThan(5);
    const outbox = a.engine.webhooks.outbox;
    expect(outbox.some((o) => o.type === 'med')).toBe(true);
    expect(outbox.some((o) => o.state === 'dropped')).toBe(true);
    expect(JSON.stringify(outbox)).not.toMatch(/@(?!exemplo\.invalid)[a-z]+\.[a-z]/);
  });

  it('replays queued history when a receiver registers', async () => {
    const { deliveries } = setup({ scenario: 'demo' });
    expect(deliveries).toHaveLength(0);
    const { sim, events } = setup({ scenario: 'demo' });
    await sim.tick();
    expect(events.length).toBeGreaterThan(100);
  });

  it('switches scenario at runtime and keeps registrations', async () => {
    const { control, sim } = setup();
    const r = await control('/scenario', { name: 'demo' });
    expect(r.body).toMatchObject({ ok: true, scenario: 'demo' });
    expect(sim.engine.state.deposits.size).toBeGreaterThan(40);
    expect(sim.engine.webhooks.registrations.size).toBe(3);
    expect((await control('/scenario', { name: 'nope' })).status).toBe(409);
    expect(((await control('/scenarios')).body.scenarios as unknown[]).length).toBe(
      Object.keys(SCENARIOS).length,
    );
    expect((await control('/health')).body.scenario).toBe('demo');
  });
});

describe('control API', () => {
  it('forces statuses, returns withdrawals, advances the clock and manages webhooks', async () => {
    const { client, control, sim, clock } = setup();
    const { data } = await client.deposit({ amountInCents: 5000 });
    expect((await control(`/deposits/${data.id}/status`, { status: 'teleported' })).status).toBe(
      200,
    );
    expect((await client.depositStatus(data.id)).data.status).toBe('teleported');
    const w = await client.withdraw({
      pixKey: 'k@exemplo.invalid',
      taxNumber: '44444444444',
      depositAmountInCents: 5000,
      timeout: 1200,
    });
    expect((await control(`/withdrawals/${w.data.withdrawalId}/return`, {})).status).toBe(200);
    expect(
      (
        await control(`/withdrawals/${w.data.withdrawalId}/status`, {
          status: 'unknown',
          silent: true,
        })
      ).status,
    ).toBe(200);
    expect((await control('/withdrawals')).body.withdrawals).toHaveLength(1);
    for (const p of [
      '/deposits/x/pay',
      '/deposits/x/med',
      '/deposits/x/status',
      '/withdrawals/x/fund',
      '/withdrawals/x/return',
      '/withdrawals/x/status',
    ]) {
      expect((await control(p, { status: 'x' })).status).toBe(404);
    }
    const before = clock.now();
    await control('/clock/advance', { ms: 60_000 });
    expect(clock.now()).toBeGreaterThanOrEqual(before + 60_000);
    expect((await control('/tick', {})).status).toBe(200);
    expect(
      (
        await control('/webhooks', {
          type: 'other',
          url: 'http://127.0.0.1/x',
          secret: 'x'.repeat(16),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await control('/webhooks', {
          type: 'deposit',
          url: 'https://example.com/x',
          secret: 'x'.repeat(16),
        })
      ).body.error,
    ).toMatch(/loopback/);
    expect(
      (await control('/webhooks', { type: 'deposit', url: 'nope', secret: 'x'.repeat(16) })).status,
    ).toBe(400);
    expect(
      (await control('/webhooks', { type: 'deposit', url: 'http://127.0.0.1/x', secret: 'short' }))
        .status,
    ).toBe(400);
    const del = await sim.app.fetch(
      new Request('http://127.0.0.1/_sim/webhooks/med', { method: 'DELETE' }),
    );
    expect(del.status).toBe(200);
    expect(sim.engine.webhooks.registrations.has('med')).toBe(false);
    expect(() => sim.registerWebhook('med', 'http://10.0.0.1/x', 'x'.repeat(20))).toThrow(
      /loopback/,
    );
  });
});

describe('building blocks', () => {
  it('scenarios, backoff, fixtures and config sources', () => {
    expect(() => getScenario('nope')).toThrow(/Unknown scenario/);
    expect(getScenario(undefined).name).toBe('happy');
    expect([1, 2, 3, 10].map(nextBackoff)).toEqual([4000, 8000, 16000, 900000]);
    expect(fakePerson(createRng(1)).name).toMatch(/^FICTÍCIO/);
    expect(fakeQrPayload('simqr1', 1500)).toContain('15.00');
    for (const key of Object.keys(DEFAULT_CONFIG))
      expect(CONFIG_SOURCES[key as keyof typeof DEFAULT_CONFIG]).toBeDefined();
  });

  it('SimClock scales time and advances', async () => {
    const c = new SimClock(1000);
    const t0 = c.now();
    await c.sleep(1000);
    expect(c.now() - t0).toBeGreaterThanOrEqual(900);
    c.advance(5000);
    expect(c.now() - t0).toBeGreaterThanOrEqual(5900);
    const ctrl = new AbortController();
    const p = c.sleep(1e9, ctrl.signal);
    ctrl.abort(new Error('stop'));
    await expect(p).rejects.toThrow('stop');
    const pre = new AbortController();
    pre.abort(new Error('pre'));
    await expect(c.sleep(1, pre.signal)).rejects.toThrow('pre');
  });
});
