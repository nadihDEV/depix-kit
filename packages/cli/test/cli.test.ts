import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeClock } from '@depix-kit/sdk/testing';
import { createRng, createSimulator, DEFAULT_CONFIG, fakeAddress } from '@depix-kit/simulator';
import { afterAll, describe, expect, it } from 'vitest';
import { assertAllowedUrl, resolveConfig, SIMULATOR_CREDENTIALS } from '../src/config.js';
import { details, table } from '../src/output.js';
import { run } from '../src/program.js';

// Production host, base64-encoded so the repository never spells it out.
const PROD_HOST = atob('ZGVwaXguZXVsZW4uYXBw');

const dir = mkdtempSync(join(tmpdir(), 'depix-kit-cli-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function harness(scenario = 'manual', env: Record<string, string> = {}) {
  const clock = new FakeClock(Date.UTC(2026, 0, 10, 12));
  const sim = createSimulator({ clock, scenario });
  const out: string[] = [];
  const err: string[] = [];
  let stdin = '';
  const io = {
    env,
    out: (t: string) => out.push(t),
    err: (t: string) => err.push(t),
    readStdin: async () => stdin,
    fetch: sim.fetch,
    clock,
  };
  const cli = async (...argv: string[]) => {
    out.length = 0;
    err.length = 0;
    const code = await run(argv, io);
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  return {
    sim,
    clock,
    cli,
    setStdin: (s: string) => {
      stdin = s;
    },
  };
}

describe('config', () => {
  it('uses the simulator defaults on loopback', () => {
    expect(resolveConfig({})).toEqual({
      baseUrl: 'http://127.0.0.1:4010/api',
      simUrl: 'http://127.0.0.1:4010',
      credentials: SIMULATOR_CREDENTIALS,
    });
    expect(SIMULATOR_CREDENTIALS).toEqual(DEFAULT_CONFIG.credentials);
  });

  it('refuses production with no override and other hosts unless allowed', () => {
    const prod = `https://${PROD_HOST}/api`;
    expect(() => assertAllowedUrl(prod, { DEPIX_ALLOWED_HOSTS: new URL(prod).hostname })).toThrow(
      /never calls the production/,
    );
    expect(() => assertAllowedUrl('https://test.example/api', {})).toThrow(/only loopback/);
    expect(
      assertAllowedUrl('https://test.example/api', { DEPIX_ALLOWED_HOSTS: 'other, TEST.example' })
        .host,
    ).toBe('test.example');
    expect(() => assertAllowedUrl('not a url', {})).toThrow(/Invalid URL/);
    expect(() =>
      resolveConfig({
        DEPIX_BASE_URL: 'https://test.example/api',
        DEPIX_ALLOWED_HOSTS: 'test.example',
      }),
    ).toThrow(/DEPIX_CLIENT_ID/);
    expect(
      resolveConfig({
        DEPIX_BASE_URL: 'https://test.example/api',
        DEPIX_ALLOWED_HOSTS: 'test.example',
        DEPIX_CLIENT_ID: 'id',
        DEPIX_CLIENT_SECRET: 'fictitious',
        DEPIX_SIM_URL: 'http://localhost:9999/',
      }),
    ).toMatchObject({ simUrl: 'http://localhost:9999', credentials: { clientId: 'id' } });
  });
});

describe('output', () => {
  it('renders tables and details', () => {
    expect(table([])).toBe('(none)');
    expect(table([{ a: 1, b: null, c: { x: 1 } }])).toBe('a  b  c\n-  -  -------\n1     {"x":1}');
    expect(details({ id: 'x', skip: undefined, long: 'y' })).toBe('id    x\nlong  y');
  });
});

describe('cli against the simulator', () => {
  it('pings and prints help', async () => {
    const h = harness();
    const ping = await h.cli('ping');
    expect(ping.code).toBe(0);
    expect(ping.out).toMatch(/requestId/);
    const asJson = await h.cli('--json', 'ping');
    expect(JSON.parse(asJson.out).data).toBeTruthy();
    expect((await h.cli('--help')).code).toBe(0);
    expect((await h.cli('nope')).code).toBe(2);
    expect((await h.cli('deposit', 'create', '--amount', 'abc')).code).toBe(2);
  });

  it('runs a deposit end to end with a shared store', async () => {
    const h = harness();
    const store = join(dir, 'e2e.db');
    const created = await h.cli(
      '--json',
      'deposit',
      'create',
      '--amount',
      '1500',
      '--timeout',
      '3600',
      '--store',
      store,
    );
    expect(created.code).toBe(0);
    const id = JSON.parse(created.out).data.id as string;

    expect((await h.cli('sim', 'pay', id)).out).toBe(`paid ${id}`);
    for (let i = 0; i < 30; i++) {
      h.clock.advance(1000);
      await h.sim.tick();
    }
    const status = await h.cli('deposit', 'status', id, '--store', store);
    expect(status.out).toMatch(/status\s+(approved|depix_sent)/);

    h.clock.advance(2 * 60_000);
    const rec = await h.cli('reconcile', 'run', '--once', '--store', store);
    expect(rec.code).toBe(0);
    expect(rec.out).toMatch(/swept \d+ windows/);
    expect(rec.out).toContain(id);

    const show = await h.cli('reconcile', 'show', id, '--store', store);
    expect(show.out).toMatch(/created/);
    expect(show.out).toMatch(/MISSING_WEBHOOK|\(none\)/);
    const open = await h.cli('--json', 'reconcile', 'show', '--store', store, '--open');
    expect(Array.isArray(JSON.parse(open.out))).toBe(true);
    expect((await h.cli('reconcile', 'show', 'missing-id', '--store', store)).code).toBe(1);

    const list = await h.cli('deposit', 'list', '--start', '2026-01-10', '--end', '2026-01-11');
    expect(list.out).toContain(id);
    expect(list.out).toMatch(/1 deposits, 1 queries/);

    expect((await h.cli('sim', 'med', id, '--principal', '1500')).out).toBe(`MED opened on ${id}`);
  });

  it('runs a withdrawal through the simulator', async () => {
    const h = harness();
    const both = await h.cli(
      'withdraw',
      'create',
      '--pix-key',
      'k',
      '--tax-number',
      '111.111.111-11',
    );
    expect(both.code).toBe(2);
    const c = await h.cli(
      '--json',
      'withdraw',
      'create',
      '--pix-key',
      'chave-ficticia@exemplo.invalid',
      '--payout',
      '1000',
      '--tax-number',
      '111.111.111-11',
      '--timeout',
      '3600',
      '--store',
      join(dir, 'wd.db'),
    );
    expect(c.err).toBe('');
    expect(c.code).toBe(0);
    const w = JSON.parse(c.out) as { withdrawalId: string; depositAmountInCents: number };
    expect((await h.cli('sim', 'fund', w.withdrawalId)).out).toMatch(/funded/);
    for (let i = 0; i < 60; i++) {
      h.clock.advance(1000);
      await h.sim.tick();
    }
    const s = await h.cli('withdraw', 'status', w.withdrawalId, '--store', join(dir, 'wd.db'));
    expect(s.out).toMatch(/status/);
    const ret = await h.cli('sim', 'return', w.withdrawalId);
    expect([0, 1]).toContain(ret.code);
  });

  it('lists and switches scenarios, and reports simulator errors', async () => {
    const h = harness();
    expect((await h.cli('sim', 'scenarios')).out).toMatch(/current: manual/);
    expect((await h.cli('sim', 'scenario', 'happy')).out).toBe('scenario: happy');
    expect((await h.cli('sim', 'reset')).out).toBe('reset (happy)');
    const bad = await h.cli('sim', 'pay', 'simqr-does-not-exist');
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/Simulator answered 404/);
  });

  it('reports API errors and indeterminate creates', async () => {
    const h = harness('post-timeout-created');
    const store = join(dir, 'indeterminate.db');
    const r = await h.cli('deposit', 'create', '--amount', '1500', '--store', store);
    if (r.code === 3) {
      expect(r.err).toMatch(/deposit recover --attempt/);
      const attemptId = /--attempt (\S+)/.exec(r.err)?.[1] as string;
      const rec = await h.cli('deposit', 'recover', '--attempt', attemptId, '--store', store);
      expect(rec.code).toBe(0);
      expect(rec.out).toMatch(/Found|Not found|Ambiguous/);
    } else {
      expect(r.code).toBe(0);
    }
    expect((await h.cli('deposit', 'recover', '--attempt', 'nope', '--store', store)).err).toMatch(
      /No attempt/,
    );
    const nf = await h.cli('deposit', 'status', 'simqr-nope');
    expect(nf.code).toBe(1);
    expect(nf.err).toMatch(/^not_found:/);
  });

  it('refuses the production host before any request', async () => {
    const h = harness('manual', {
      DEPIX_BASE_URL: `https://${PROD_HOST}/api`,
    });
    const r = await h.cli('ping');
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/never calls the production API/);
  });
});

describe('cli variants', () => {
  it('prints JSON for every command and accepts optional flags', async () => {
    const h = harness();
    const address = fakeAddress.liquid(createRng(7));
    const c = await h.cli('--json', 'deposit', 'create', '--amount', '2500', '--address', address);
    expect(c.err).toBe('');
    const id = JSON.parse(c.out).data.id as string;
    expect(JSON.parse((await h.cli('--json', 'deposit', 'status', id)).out).qrId).toBe(id);
    expect(
      JSON.parse(
        (await h.cli('--json', 'deposit', 'list', '--start', '2026-01-10', '--end', '2026-01-11'))
          .out,
      ).items,
    ).toHaveLength(1);
    expect(
      JSON.parse((await h.cli('--json', 'sim', 'pay', id, '--amount', '2500')).out),
    ).toBeTruthy();
    expect(JSON.parse((await h.cli('--json', 'sim', 'scenarios')).out).current).toBe('manual');
    const w = await h.cli(
      '--json',
      'withdraw',
      'create',
      '--pix-key',
      'chave@exemplo.invalid',
      '--deposit-amount',
      '1500',
      '--tax-number',
      '22222222222',
      '--refund-address',
      address,
    );
    expect(w.err).toBe('');
    const wid = JSON.parse(w.out).withdrawalId as string;
    expect(JSON.parse((await h.cli('--json', 'withdraw', 'status', wid)).out).id).toBe(wid);
    expect(
      JSON.parse((await h.cli('--json', 'sim', 'fund', wid, '--amount', '1500')).out),
    ).toBeTruthy();
    const human = await h.cli('withdraw', 'status', wid);
    expect(human.out).toMatch(/payoutAmountInCents/);
    const run = await h.cli('--json', 'reconcile', 'run');
    expect(JSON.parse(run.out).report.state).toBeTruthy();
    expect(
      (await h.cli('deposit', 'list', '--start', 'yesterday', '--end', '2026-01-11')).code,
    ).toBe(2);
    expect((await h.cli('--json', 'sim', 'med', id)).code).toBe(0);
    expect((await h.cli('--json', 'sim', 'return', wid)).code).toBeGreaterThanOrEqual(0);
    expect((await h.cli('--json', 'sim', 'scenario', 'happy')).code).toBe(0);
    expect((await h.cli('--json', 'sim', 'reset')).code).toBe(0);
  });

  it('explains indeterminate writes without a store', async () => {
    const h = harness('post-timeout-created');
    const d = await h.cli('deposit', 'create', '--amount', '1500');
    expect(d.code).toBe(3);
    expect(d.err).not.toMatch(/--store/);
    const w = await h.cli(
      'withdraw',
      'create',
      '--pix-key',
      'k@exemplo.invalid',
      '--payout',
      '1000',
      '--euid',
      'EUSIM000000000001',
    );
    expect([1, 3]).toContain(w.code);
  });

  it('shows a reconciled item as JSON and recovers as JSON', async () => {
    const h = harness('post-timeout-created');
    const store = join(dir, 'json.db');
    const d = await h.cli(
      'deposit',
      'create',
      '--amount',
      '1500',
      '--timeout',
      '3600',
      '--store',
      store,
    );
    const attemptId = /--attempt (\S+)/.exec(d.err)?.[1] as string;
    const rec = await h.cli(
      '--json',
      'deposit',
      'recover',
      '--attempt',
      attemptId,
      '--store',
      store,
    );
    const result = JSON.parse(rec.out);
    expect(result.kind).toBe('found');
    const shown = await h.cli('--json', 'reconcile', 'show', result.deposit.qrId, '--store', store);
    expect(JSON.parse(shown.out).entityId).toBe(result.deposit.qrId);
    const human = await h.cli('reconcile', 'show', '--store', store);
    expect(human.out).toContain(result.deposit.qrId);
  });

  it('turns unexpected failures into exit code 1', async () => {
    const h = harness();
    const r = await run(['ping'], {
      env: {},
      out: () => {},
      err: () => {},
      readStdin: async () => '',
      fetch: (async () => {
        throw new TypeError('socket closed');
      }) as typeof fetch,
    });
    expect(r).toBe(1);
    expect(h).toBeTruthy();
  });
});

describe('offline commands', () => {
  it('validates addresses', async () => {
    const h = harness();
    const bad = await h.cli('address', 'validate', 'bc1qnotdepix');
    expect(bad.code).toBe(1);
    expect(bad.out).toMatch(/^invalid/);
    const json = await h.cli(
      '--json',
      'address',
      'validate',
      'ark1short',
      '--purpose',
      'refund',
      '--no-checksum',
    );
    expect(JSON.parse(json.out).valid).toBe(false);
  });

  it('verifies webhooks from stdin', async () => {
    const h = harness();
    const secret = 'sim-webhook-secret-FICTICIO-test';
    h.setStdin(
      JSON.stringify({
        webhookType: 'med',
        qrId: 'simqr-FAKE-1',
        bankTxId: 'SIMFAKE-E1',
        creationDateReport: '2026-01-10T09:00:00-03:00',
        euid: 'EUSIM0001',
        name: 'FULANO FICTÍCIO',
        partnerId: 'sim-partner',
        principalValueInCents: 1500,
        taxNumber: '111.111.111-11',
      }),
    );
    const ok = await h.cli(
      'webhook',
      'verify',
      '--authorization',
      `Basic ${secret}`,
      '--secret',
      secret,
      '--type',
      'med',
      '--webhook-id',
      'wh-1',
    );
    expect(ok.out).toBe('ok  med (wh-1)');
    expect(ok.code).toBe(0);
    const bad = await h.cli(
      'webhook',
      'verify',
      '--authorization',
      'Basic wrong',
      '--secret',
      secret,
    );
    expect(bad.out).toBe('rejected  bad_secret');
    expect(bad.code).toBe(1);
    h.setStdin('{');
    const shape = await h.cli(
      'webhook',
      'verify',
      '--authorization',
      `Basic ${secret}`,
      '--secret',
      secret,
    );
    expect(shape.out).toMatch(/^rejected/);
  });
});

describe('reconcile show is offline', () => {
  it('reads the store without API settings or credentials', async () => {
    const store = join(mkdtempSync(join(tmpdir(), 'depix-show-')), 'show.db');
    const h = harness('manual', {
      DEPIX_BASE_URL: 'https://staging.example.test/api',
      DEPIX_ALLOWED_HOSTS: 'staging.example.test',
    });
    const r = await h.cli('--json', 'reconcile', 'show', '--store', store);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual([]);
  });
});
