'use server';
import {
  fromAttempt,
  fromDepositCreated,
  fromWithdrawCreated,
  type NewObservation,
} from '@depix-kit/reconcile';
import { DepixIndeterminateOperationError, type OperationAttempt } from '@depix-kit/sdk';
import { revalidatePath } from 'next/cache';
import { getRuntime, type Runtime } from '@/lib/runtime';

/**
 * Simulator-only controls. Every call goes to the local simulator's `/_sim`
 * control API, which does not exist on the real API. Refused when the panel
 * does not point at a loopback simulator.
 */
async function simRuntime(): Promise<Runtime & { config: { simUrl: string } }> {
  const rt = await getRuntime();
  if (!rt.config.simUrl) throw new Error('Simulator controls are disabled: no local simulator.');
  return rt as Runtime & { config: { simUrl: string } };
}

/** Runs one change, then syncs and refreshes the panel. */
async function andSync(rt: Runtime, change: () => Promise<unknown>): Promise<void> {
  await change();
  await rt.runOnce();
  revalidatePath('/', 'layout');
}

async function sim(path: string, body: unknown = {}): Promise<void> {
  const rt = await simRuntime();
  await andSync(rt, async () => {
    const res = await fetch(`${rt.config.simUrl}/_sim${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(j.error ?? `simulator answered ${res.status}`);
    }
  });
}

const idOf = (form: FormData) => {
  const id = String(form.get('id') ?? '');
  if (!/^[\w-]{1,80}$/.test(id)) throw new Error('invalid id');
  return id;
};

const cents = (form: FormData, key = 'amount') => {
  const raw = String(form.get(key) ?? '')
    .replace(',', '.')
    .trim();
  if (!raw) return undefined;
  const n = Math.round(Number(raw) * 100);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

export async function setScenario(form: FormData) {
  await sim('/scenario', { name: String(form.get('name') ?? 'demo') });
}

export async function payDeposit(form: FormData) {
  const amountInCents = cents(form);
  await sim(`/deposits/${idOf(form)}/pay`, amountInCents ? { amountInCents } : {});
}

export async function openMed(form: FormData) {
  const principalValueInCents = cents(form);
  await sim(`/deposits/${idOf(form)}/med`, principalValueInCents ? { principalValueInCents } : {});
}

export async function fundWithdrawal(form: FormData) {
  await sim(`/withdrawals/${idOf(form)}/fund`);
}

export async function returnWithdrawal(form: FormData) {
  await sim(`/withdrawals/${idOf(form)}/return`);
}

export async function advanceClock(form: FormData) {
  const minutes = Math.min(Math.max(Number(form.get('minutes') ?? 0), 1), 7 * 24 * 60);
  await sim('/clock/advance', { ms: minutes * 60_000 });
}

export async function redeliver(form: FormData) {
  await sim(`/webhooks/${idOf(form)}/redeliver`);
}

/**
 * Creates through the SDK, as an integrator would, and records the
 * write-ahead attempt plus the response (or only the attempt when the outcome
 * is unknown).
 */
async function createAndRecord<T>(
  call: (rt: Runtime) => Promise<{ data: T; attempt: OperationAttempt }>,
  toObservation: (data: T, at: number) => NewObservation,
): Promise<void> {
  const rt = await simRuntime();
  await andSync(rt, async () => {
    try {
      const { data, attempt } = await call(rt);
      await rt.store.append(fromAttempt(attempt));
      await rt.store.append(toObservation(data, Date.now()));
    } catch (err) {
      if (!(err instanceof DepixIndeterminateOperationError)) throw err;
      await rt.store.append(fromAttempt(err.attempt));
    }
  });
}

export async function createDeposit(form: FormData) {
  const amountInCents = cents(form) ?? 5_000;
  await createAndRecord(
    (rt) => rt.client.deposit({ amountInCents }),
    (d, at) => fromDepositCreated(d, { at }),
  );
}

/** Fictitious Pix key and CPF. The API has no withdrawal list, so the panel tracks it from here. */
export async function createWithdrawal(form: FormData) {
  const payoutAmountInCents = cents(form) ?? 2_000;
  await createAndRecord(
    (rt) =>
      rt.client.withdraw({
        pixKey: 'chave-pix-FICTICIA@exemplo.invalid',
        payoutAmountInCents,
        taxNumber: '111.111.111-11',
        timeout: 1_800,
      }),
    (w, at) => fromWithdrawCreated(w, { at }),
  );
}
