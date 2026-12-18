import {
  attemptEntityId,
  DIVERGENCES,
  fromAttempt,
  fromDepositCreated,
  fromDepositStatus,
  fromWithdrawCreated,
  fromWithdrawStatus,
  MemoryObservationStore,
  type ObservationStore,
  type Projection,
  type ReconcileClient,
  Reconciler,
  type ReconcileState,
} from '@depix-kit/reconcile';
import {
  type AddressPurpose,
  createDepixClient,
  type DepixClient,
  DepixError,
  DepixIndeterminateOperationError,
  type OperationAttempt,
  systemClock,
  validateAddress,
  verifyWebhook,
  type WebhookType,
  type WithdrawRequest,
} from '@depix-kit/sdk';
import { Command, CommanderError, InvalidArgumentError, Option } from 'commander';
import { CliError, resolveConfig } from './config.js';
import { details, emit, type Io, table } from './output.js';

const STATE_KEY = 'reconcile-state';

type StoreHandle = {
  store: ObservationStore;
  getState(): ReconcileState | undefined;
  setState(s: ReconcileState): void;
  close(): void;
};

async function openStore(path: string | undefined): Promise<StoreHandle> {
  if (!path) {
    const store = new MemoryObservationStore();
    let state: ReconcileState | undefined;
    return {
      store,
      getState: () => state,
      setState: (s) => {
        state = s;
      },
      close() {},
    };
  }
  const { SqliteObservationStore } = await import('@depix-kit/reconcile/sqlite');
  const store = new SqliteObservationStore(path);
  return {
    store,
    getState: () => store.getJson<ReconcileState>(STATE_KEY),
    setState: (s) => store.setJson(STATE_KEY, s),
    close: () => store.close(),
  };
}

const int = (name: string) => (v: string) => {
  const n = Number(v);
  if (!Number.isInteger(n)) throw new InvalidArgumentError(`${name} must be an integer.`);
  return n;
};

const date = (v: string) => {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new InvalidArgumentError(`Not a date: ${v}`);
  return d;
};

function summarize(p: Projection) {
  const open = p.divergences.filter((d) => !d.resolved);
  return {
    entity: p.entity,
    id: p.entityId,
    status: p.status ?? '',
    confirmed: p.confirmed ? 'yes' : 'no',
    med: p.medOpened ? 'yes' : '',
    divergences: open.map((d) => d.code).join(','),
    nextPoll: p.nextPollAt === null ? 'stopped' : new Date(p.nextPollAt).toISOString(),
  };
}

/** `reconcile show` only reads the store; it must not need API settings or credentials. */
const OFFLINE_CLIENT: ReconcileClient = {
  depositStatus: () => Promise.reject(new CliError('offline')),
  withdrawStatus: () => Promise.reject(new CliError('offline')),
  depositsAll: () => Promise.reject(new CliError('offline')),
};

export function buildProgram(io: Io): Command {
  const clock = io.clock ?? systemClock;
  const now = () => clock.now();
  const program = new Command('depix-kit')
    .description(
      'Unofficial depix-kit CLI. Talks to the local simulator (or another allowed test host), never to the production API.',
    )
    .option('--json', 'print JSON instead of tables', false)
    .exitOverride()
    .configureOutput({
      writeOut: (s) => io.out(s.trimEnd()),
      writeErr: (s) => io.err(s.trimEnd()),
    })
    .showHelpAfterError();

  const json = (cmd: Command) => Boolean(cmd.optsWithGlobals().json);

  let client: DepixClient | undefined;
  const config = () => resolveConfig(io.env);
  const api = (onAttempt?: (a: OperationAttempt) => Promise<void>): DepixClient => {
    if (client && !onAttempt) return client;
    const c = config();
    const created = createDepixClient({
      baseUrl: c.baseUrl,
      credentials: c.credentials,
      clock,
      ...(io.fetch ? { fetch: io.fetch } : {}),
      ...(onAttempt ? { onAttempt } : {}),
    });
    if (!onAttempt) client = created;
    return created;
  };

  const sim = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
    const c = config();
    const f = io.fetch ?? fetch;
    const res = await f(`${c.simUrl}/_sim${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok)
      throw new CliError(
        `Simulator answered ${res.status}: ${String(data.error ?? JSON.stringify(data))}`,
      );
    return data;
  };

  program
    .command('ping')
    .description('GET /ping')
    .action(async (_o, cmd: Command) => {
      const { data, meta } = await api().ping();
      emit(io, json(cmd), { data, meta }, () => details({ ...data, requestId: meta.requestId }));
    });

  // ---- deposits -----------------------------------------------------------
  const deposit = program.command('deposit').description('Pix → DePix deposits');
  const storeOpt = () =>
    new Option('--store <file>', 'SQLite file shared with the panel').env('DEPIX_STORE');

  deposit
    .command('create')
    .description('POST /deposit (creates a Pix QR code)')
    .requiredOption('--amount <cents>', 'amount in cents', int('amount'))
    .option('--address <addr>', 'DePix payout address (default: the partner account)')
    .option('--timeout <seconds>', 'QR lifetime, 1200..86400', int('timeout'))
    .addOption(storeOpt())
    .action(
      async (
        o: { amount: number; address?: string; timeout?: number; store?: string },
        cmd: Command,
      ) => {
        const h = await openStore(o.store);
        try {
          const c = api(async (a) => {
            await h.store.append(fromAttempt(a));
          });
          try {
            const { data, attempt } = await c.deposit({
              amountInCents: o.amount,
              ...(o.address ? { depixAddress: o.address } : {}),
              ...(o.timeout ? { timeout: o.timeout } : {}),
            });
            await h.store.append(fromDepositCreated(data, { at: now() }));
            emit(io, json(cmd), { data, attemptId: attempt.attemptId }, () =>
              details({ id: data.id, qrCopyPaste: data.qrCopyPaste, attemptId: attempt.attemptId }),
            );
          } catch (err) {
            if (err instanceof DepixIndeterminateOperationError)
              throw new CliError(
                `${err.message}\nDo not create it again. Run: depix-kit deposit recover --attempt ${err.attempt.attemptId}${o.store ? ` --store ${o.store}` : ''}`,
                3,
              );
            throw err;
          }
        } finally {
          h.close();
        }
      },
    );

  deposit
    .command('status <id>')
    .description('GET /deposit-status')
    .addOption(storeOpt())
    .action(async (id: string, o: { store?: string }, cmd: Command) => {
      const { data } = await api().depositStatus(id);
      if (o.store) {
        const h = await openStore(o.store);
        await h.store.append(fromDepositStatus(data, { at: now() }));
        h.close();
      }
      emit(io, json(cmd), data, () => details(data));
    });

  deposit
    .command('list')
    .description('GET /deposits over a range, splitting it when the 200-row cap is hit')
    .requiredOption('--start <date>', 'start (inclusive), RFC 3339 or YYYY-MM-DD', date)
    .requiredOption('--end <date>', 'end (exclusive)', date)
    .action(async (o: { start: Date; end: Date }, cmd: Command) => {
      const r = await api().depositsAll({ start: o.start, end: o.end });
      emit(io, json(cmd), r, () => {
        const note = r.truncated
          ? '\nWARNING: some 1-minute windows still returned 200 rows; the list is incomplete.'
          : '';
        return `${table(r.items, ['qrId', 'status', 'bankTxId'])}\n${r.items.length} deposits, ${r.queries} queries${note}`;
      });
    });

  deposit
    .command('recover')
    .description('Find the deposit an indeterminate POST may have created. Never resends.')
    .requiredOption('--attempt <id>', 'attempt id printed by "deposit create"')
    .addOption(storeOpt().makeOptionMandatory())
    .action(async (o: { attempt: string; store: string }, cmd: Command) => {
      const h = await openStore(o.store);
      try {
        const obs = await h.store.byEntity('deposit', attemptEntityId({ attemptId: o.attempt }));
        const last = obs.filter((x) => x.source === 'attempt').at(-1);
        if (!last) throw new CliError(`No attempt ${o.attempt} in ${o.store}.`);
        const p = last.payload;
        const request = (p.request ?? {}) as Record<string, unknown>;
        const attempt: OperationAttempt = {
          attemptId: o.attempt,
          op: 'deposit',
          startedAt: Number(p.startedAt),
          request,
          match: {
            ...(typeof request.amountInCents === 'number'
              ? { amountInCents: request.amountInCents }
              : {}),
            ...(typeof request.timeout === 'number' ? { timeoutSeconds: request.timeout } : {}),
          },
          outcome: 'indeterminate',
        };
        const known = new Set(
          (await h.store.entities()).filter((e) => e.entity === 'deposit').map((e) => e.entityId),
        );
        const result = await api().recoverDeposit(attempt, { knownIds: known });
        if (result.kind === 'found') {
          await h.store.append(fromDepositStatus(result.deposit, { at: now() }));
          await h.store.append(
            fromAttempt({
              ...attempt,
              outcome: 'created',
              remoteId: result.deposit.qrId,
              finishedAt: now(),
            }),
          );
        }
        emit(io, json(cmd), result, () => {
          if (result.kind === 'found')
            return `Found: ${result.deposit.qrId} (${result.deposit.status})`;
          if (result.kind === 'ambiguous')
            return `Ambiguous: ${result.candidates.map((c) => c.qrId).join(', ')}. Check them by hand.`;
          return `Not found among ${result.scanned} candidates${result.truncated ? ' (list truncated)' : ''}. It is probably safe to create it again.`;
        });
      } finally {
        h.close();
      }
    });

  // ---- withdrawals --------------------------------------------------------
  const withdraw = program.command('withdraw').description('DePix → Pix withdrawals');
  withdraw
    .command('create')
    .description('POST /withdraw. Give exactly one of --payout or --deposit-amount.')
    .requiredOption('--pix-key <key>', 'destination Pix key')
    .option('--payout <cents>', 'amount the Pix key receives', int('payout'))
    .option('--deposit-amount <cents>', 'amount of DePix you will send', int('deposit-amount'))
    .option('--tax-number <cpf|cnpj>', 'owner of the Pix key')
    .option('--euid <euid>', 'owner of the Pix key, as an end-user id')
    .option('--refund-address <lq1…>', 'Liquid address for refunds')
    .option('--timeout <seconds>', 'funding window, 1200..86400', int('timeout'))
    .addOption(storeOpt())
    .action(async (o: Record<string, string | number | undefined>, cmd: Command) => {
      if ((o.payout === undefined) === (o.depositAmount === undefined))
        throw new CliError('Give exactly one of --payout or --deposit-amount.', 2);
      const amount =
        o.payout !== undefined
          ? { payoutAmountInCents: o.payout as number }
          : { depositAmountInCents: o.depositAmount as number };
      const body = {
        pixKey: String(o.pixKey),
        ...amount,
        ...(o.taxNumber ? { taxNumber: String(o.taxNumber) } : {}),
        ...(o.euid ? { euid: String(o.euid) } : {}),
        ...(o.refundAddress ? { refundAddress: String(o.refundAddress) } : {}),
        ...(o.timeout ? { timeout: o.timeout as number } : {}),
      } as WithdrawRequest;
      const h = await openStore(o.store as string | undefined);
      try {
        const c = api(async (a) => {
          await h.store.append(fromAttempt(a));
        });
        try {
          const { data } = await c.withdraw(body);
          await h.store.append(fromWithdrawCreated(data, { at: now() }));
          emit(io, json(cmd), data, () => details(data));
        } catch (err) {
          if (err instanceof DepixIndeterminateOperationError)
            throw new CliError(
              `${err.message}\nDo not create it again. Check "depix-kit withdraw status" with the id if you have one, or ask support.`,
              3,
            );
          throw err;
        }
      } finally {
        h.close();
      }
    });

  withdraw
    .command('status <id>')
    .description('GET /withdraw-status')
    .addOption(storeOpt())
    .action(async (id: string, o: { store?: string }, cmd: Command) => {
      const { data } = await api().withdrawStatus(id);
      if (o.store) {
        const h = await openStore(o.store);
        await h.store.append(fromWithdrawStatus(data, { at: now() }));
        h.close();
      }
      emit(io, json(cmd), data, () => details(data));
    });

  // ---- offline helpers ----------------------------------------------------
  program
    .command('address')
    .description('Address helpers (offline)')
    .command('validate <address>')
    .description('Check the network prefix and checksum of a payout or refund address')
    .addOption(
      new Option('--purpose <purpose>', 'what the address is for')
        .choices(['deposit', 'split', 'refund'])
        .default('deposit'),
    )
    .option('--no-checksum', 'only check the prefix')
    .action(
      async (address: string, o: { purpose: AddressPurpose; checksum: boolean }, cmd: Command) => {
        const r = validateAddress(address, {
          purpose: o.purpose,
          checksum: o.checksum ? 'strict' : 'off',
        });
        emit(io, json(cmd), r, () =>
          r.valid
            ? `valid  ${r.network} (${r.level})${r.warnings.map((w) => `\nwarning: ${w}`).join('')}`
            : `invalid  ${r.code}: ${r.message}`,
        );
        if (!r.valid) process.exitCode = 1;
      },
    );

  program
    .command('webhook')
    .description('Webhook helpers (offline)')
    .command('verify')
    .description('Verify a webhook body read from stdin, like your endpoint would')
    .requiredOption(
      '--authorization <value>',
      'the Authorization header received, e.g. "Basic <secret>"',
    )
    .addOption(
      new Option('--type <type>', 'expected webhookType').choices(['deposit', 'withdraw', 'med']),
    )
    .addOption(
      new Option('--secret <secret>', 'the secret you registered')
        .env('DEPIX_WEBHOOK_SECRET')
        .makeOptionMandatory(),
    )
    .option('--webhook-id <id>', 'the X-Webhook-Id header received')
    .action(
      async (
        o: { authorization: string; type?: WebhookType; secret: string; webhookId?: string },
        cmd: Command,
      ) => {
        const r = await verifyWebhook({
          ...(o.type ? { type: o.type } : {}),
          headers: {
            authorization: o.authorization,
            ...(o.webhookId ? { 'x-webhook-id': o.webhookId } : {}),
          },
          rawBody: await io.readStdin(),
          secrets: [o.secret],
        });
        emit(io, json(cmd), r, () =>
          r.ok
            ? `ok  ${r.event.webhookType}${r.webhookId ? ` (${r.webhookId})` : ''}`
            : `rejected  ${r.reason}${r.detail ? `: ${r.detail}` : ''}`,
        );
        if (!r.ok) process.exitCode = 1;
      },
    );

  // ---- reconciliation -----------------------------------------------------
  const reconcile = program
    .command('reconcile')
    .description('Reconcile webhooks, queries and lists');
  reconcile
    .command('run')
    .description('Query what is due and sweep GET /deposits, within 80% of the rate limits')
    .option('--once', 'run a single round (the only mode for now)', true)
    .addOption(storeOpt())
    .action(async (o: { store?: string }, cmd: Command) => {
      const h = await openStore(o.store);
      try {
        const r = new Reconciler({ store: h.store, client: api(), now });
        const report = await r.runOnce(h.getState() ?? r.initialState());
        h.setState(report.state);
        const items = (await r.projectAll()).map(summarize);
        emit(io, json(cmd), { report, items }, () => {
          const head = `polled ${report.polled}, deferred ${report.deferred}, swept ${report.sweptWindows} windows, ${report.appended} new observations`;
          const errs = report.errors.map(
            (e) => `error: ${e.entityId ? `${e.entityId}: ` : ''}${e.message}`,
          );
          const glob = report.global.map((d) => `${d.code}: ${d.message}`);
          return [head, ...errs, ...glob, '', table(items)].join('\n');
        });
      } finally {
        h.close();
      }
    });

  reconcile
    .command('show [id]')
    .description('Show projections from the store (no API calls)')
    .addOption(storeOpt().makeOptionMandatory())
    .option('--open', 'only items with unresolved divergences')
    .action(async (id: string | undefined, o: { store: string; open?: boolean }, cmd: Command) => {
      const h = await openStore(o.store);
      try {
        const r = new Reconciler({ store: h.store, client: OFFLINE_CLIENT, now });
        if (id) {
          const p = (await r.projectOne('deposit', id)) ?? (await r.projectOne('withdraw', id));
          if (!p) throw new CliError(`Nothing recorded for ${id}.`);
          emit(io, json(cmd), p, () =>
            [
              details(summarize(p)),
              '',
              table(
                p.history.map((e) => ({
                  at: new Date(e.at).toISOString(),
                  kind: e.kind,
                  status: e.status ?? '',
                  note: e.provisional ? 'provisional' : (e.note ?? ''),
                })),
              ),
              '',
              table(
                p.divergences.map((d) => ({
                  code: d.code,
                  severity: d.severity,
                  resolved: d.resolved ? 'yes' : '',
                  message: d.message,
                  action: DIVERGENCES[d.code].action,
                })),
              ),
            ].join('\n'),
          );
          return;
        }
        let items = await r.projectAll();
        if (o.open) items = items.filter((p) => p.divergences.some((d) => !d.resolved));
        emit(io, json(cmd), items.map(summarize), () => table(items.map(summarize)));
      } finally {
        h.close();
      }
    });

  // ---- simulator control --------------------------------------------------
  const s = program.command('sim').description('Drive the local simulator (its /_sim control API)');
  s.command('scenarios')
    .description('List scenarios')
    .action(async (_o, cmd: Command) => {
      const d = await sim('GET', '/scenarios');
      emit(
        io,
        json(cmd),
        d,
        () =>
          `current: ${String(d.current)}\n\n${table(d.scenarios as Record<string, unknown>[], ['name', 'description'])}`,
      );
    });
  s.command('scenario <name>')
    .description('Switch scenario (resets data, keeps webhook registrations)')
    .action(async (name: string, _o, cmd: Command) => {
      emit(io, json(cmd), await sim('POST', '/scenario', { name }), () => `scenario: ${name}`);
    });
  s.command('reset')
    .description('Reset data by re-applying the current scenario')
    .action(async (_o, cmd: Command) => {
      const name = String((await sim('GET', '/scenarios')).current);
      emit(io, json(cmd), await sim('POST', '/scenario', { name }), () => `reset (${name})`);
    });
  s.command('pay <qrId>')
    .description('Pay a pending deposit')
    .option('--amount <cents>', 'amount paid, if different', int('amount'))
    .action(async (id: string, o: { amount?: number }, cmd: Command) => {
      const d = await sim(
        'POST',
        `/deposits/${encodeURIComponent(id)}/pay`,
        o.amount ? { amountInCents: o.amount } : {},
      );
      emit(io, json(cmd), d, () => `paid ${id}`);
    });
  s.command('med <qrId>')
    .description('Open a MED claim on a deposit')
    .option('--principal <cents>', 'principalValueInCents', int('principal'))
    .action(async (id: string, o: { principal?: number }, cmd: Command) => {
      const d = await sim(
        'POST',
        `/deposits/${encodeURIComponent(id)}/med`,
        o.principal ? { principalValueInCents: o.principal } : {},
      );
      emit(io, json(cmd), d, () => `MED opened on ${id}`);
    });
  s.command('fund <withdrawalId>')
    .description('Send DePix to a withdrawal deposit address')
    .option('--amount <cents>', 'amount sent, if different', int('amount'))
    .action(async (id: string, o: { amount?: number }, cmd: Command) => {
      const d = await sim(
        'POST',
        `/withdrawals/${encodeURIComponent(id)}/fund`,
        o.amount ? { amountInCents: o.amount } : {},
      );
      emit(io, json(cmd), d, () => `funded ${id}: ${JSON.stringify(d.result ?? d)}`);
    });
  s.command('return <withdrawalId>')
    .description('Make the receiver send a sent withdrawal back')
    .action(async (id: string, _o, cmd: Command) => {
      emit(
        io,
        json(cmd),
        await sim('POST', `/withdrawals/${encodeURIComponent(id)}/return`),
        () => `returned ${id}`,
      );
    });

  return program;
}

/** Runs the CLI and returns the exit code. Never throws. */
export async function run(argv: readonly string[], io: Io): Promise<number> {
  process.exitCode = undefined;
  const program = buildProgram(io);
  try {
    await program.parseAsync([...argv], { from: 'user' });
    const code = Number(process.exitCode ?? 0);
    process.exitCode = undefined;
    return code;
  } catch (err) {
    process.exitCode = undefined;
    if (err instanceof CommanderError) return err.exitCode === 0 ? 0 : 2;
    if (err instanceof CliError) {
      io.err(err.message);
      return err.exitCode;
    }
    if (err instanceof DepixError) {
      io.err(`${err.kind}: ${err.message}${err.requestId ? ` (request ${err.requestId})` : ''}`);
      return 1;
    }
    io.err(String((err as Error)?.message ?? err));
    return 1;
  }
}
