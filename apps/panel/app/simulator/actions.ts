'use server';
import { fromAttempt, fromDepositCreated, fromWithdrawCreated } from '@depix-kit/reconcile';
import { DepixIndeterminateOperationError } from '@depix-kit/sdk';
import { revalidatePath } from 'next/cache';
import { getRuntime } from '@/lib/runtime';

/**
 * Simulator-only controls. Every call goes to the local simulator's `/_sim`
 * control API, which does not exist on the real API. Refused when the panel
 * does not point at a loopback simulator.
 */
async function sim(path: string, body?: unknown): Promise<void> {
  const rt = await getRuntime();
  if (!rt.config.simUrl) throw new Error('Simulator controls are disabled: no local simulator.');
  const res = await fetch(`${rt.config.simUrl}/_sim${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(j.error ?? `simulator answered ${res.status}`);
  }
}

const done = async () => {
  const rt = await getRuntime();
  await rt.runOnce();
  revalidatePath('/', 'layout');
};

const idOf = (form: FormData) => {
  const id = String(form.get('id') ?? '');
  if (!/^[\w-]{1,80}$/.test(id)) throw new Error('invalid id');
  return id;
};

const cents = (form: FormData, key: string) => {
  const raw = String(form.get(key) ?? '')
    .replace(',', '.')
    .trim();
  if (!raw) return undefined;
  const n = Math.round(Number(raw) * 100);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

export async function setScenario(form: FormData) {
  await sim('/scenario', { name: String(form.get('name') ?? 'demo') });
  await done();
}

export async function payDeposit(form: FormData) {
  const amountInCents = cents(form, 'amount');
  await sim(`/deposits/${idOf(form)}/pay`, amountInCents ? { amountInCents } : {});
  await done();
}

export async function openMed(form: FormData) {
  const principalValueInCents = cents(form, 'amount');
  await sim(`/deposits/${idOf(form)}/med`, principalValueInCents ? { principalValueInCents } : {});
  await done();
}

export async function fundWithdrawal(form: FormData) {
  await sim(`/withdrawals/${idOf(form)}/fund`);
  await done();
}

export async function returnWithdrawal(form: FormData) {
  await sim(`/withdrawals/${idOf(form)}/return`);
  await done();
}

export async function advanceClock(form: FormData) {
  const minutes = Math.min(Math.max(Number(form.get('minutes') ?? 0), 1), 7 * 24 * 60);
  await sim('/clock/advance', { ms: minutes * 60_000 });
  await done();
}

export async function redeliver(form: FormData) {
  await sim(`/webhooks/${idOf(form)}/redeliver`);
  await done();
}

/** Creates a deposit through the SDK, as an integrator would, and records it. */
export async function createDeposit(form: FormData) {
  const rt = await getRuntime();
  if (!rt.config.simUrl) throw new Error('disabled');
  const amountInCents = cents(form, 'amount') ?? 5_000;
  try {
    const { data, attempt } = await rt.client.deposit({ amountInCents });
    await rt.store.append(fromAttempt(attempt));
    await rt.store.append(fromDepositCreated(data, { at: Date.now() }));
  } catch (err) {
    if (err instanceof DepixIndeterminateOperationError)
      await rt.store.append(fromAttempt(err.attempt));
    else throw err;
  }
  await done();
}

/** Creates a withdrawal with a fictitious Pix key. The API has no list, so the panel tracks it from here. */
export async function createWithdrawal(form: FormData) {
  const rt = await getRuntime();
  if (!rt.config.simUrl) throw new Error('disabled');
  const payoutAmountInCents = cents(form, 'amount') ?? 2_000;
  try {
    const { data, attempt } = await rt.client.withdraw({
      pixKey: 'chave-pix-FICTICIA@exemplo.invalid',
      payoutAmountInCents,
      taxNumber: '111.111.111-11',
      timeout: 1_800,
    });
    await rt.store.append(fromAttempt(attempt));
    await rt.store.append(fromWithdrawCreated(data, { at: Date.now() }));
  } catch (err) {
    if (err instanceof DepixIndeterminateOperationError)
      await rt.store.append(fromAttempt(err.attempt));
    else throw err;
  }
  await done();
}
