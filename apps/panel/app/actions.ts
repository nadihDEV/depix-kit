'use server';
import {
  type DivergenceCode,
  fromDepositStatus,
  fromNotFound,
  fromWithdrawStatus,
  manualNote,
} from '@depix-kit/reconcile';
import { DepixNotFoundError } from '@depix-kit/sdk';
import { revalidatePath } from 'next/cache';
import { getRuntime } from '@/lib/runtime';

const kindOf = (v: FormDataEntryValue | null) => (v === 'withdraw' ? 'withdraw' : 'deposit');

export async function syncNow() {
  const rt = await getRuntime();
  await rt.runOnce();
  revalidatePath('/', 'layout');
}

export async function queryNow(form: FormData) {
  const rt = await getRuntime();
  const kind = kindOf(form.get('kind'));
  const id = String(form.get('id') ?? '');
  if (!id || id.startsWith('attempt:')) return;
  try {
    if (kind === 'deposit') {
      const { data } = await rt.client.depositStatus(id);
      await rt.store.append(fromDepositStatus(data, { at: Date.now() }));
    } else {
      const { data } = await rt.client.withdrawStatus(id);
      await rt.store.append(fromWithdrawStatus(data, { at: Date.now() }));
    }
  } catch (err) {
    if (err instanceof DepixNotFoundError)
      await rt.store.append(fromNotFound(kind, id, { at: Date.now() }));
    else throw err;
  }
  revalidatePath('/', 'layout');
}

export async function addNote(form: FormData) {
  const rt = await getRuntime();
  const kind = kindOf(form.get('kind'));
  const id = String(form.get('id') ?? '');
  const text = String(form.get('text') ?? '')
    .slice(0, 500)
    .trim();
  const code = String(form.get('resolves') ?? '');
  if (!id) return;
  await rt.store.append(
    manualNote(
      kind,
      id,
      {
        ...(text ? { text } : {}),
        ...(code ? { resolves: code === 'all' ? 'all' : [code as DivergenceCode] } : {}),
        by: 'painel',
      },
      { at: Date.now() },
    ),
  );
  revalidatePath('/', 'layout');
}

export async function trackWithdrawal(form: FormData) {
  const id = String(form.get('id') ?? '').trim();
  if (!/^[\w-]{4,80}$/.test(id)) return;
  const rt = await getRuntime();
  await rt.store.append(
    manualNote('withdraw', id, { text: 'Importado manualmente', by: 'painel' }, { at: Date.now() }),
  );
  revalidatePath('/', 'layout');
}
