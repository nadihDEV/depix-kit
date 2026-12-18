'use server';
import { type DivergenceCode, isAttemptEntityId, manualNote, pollOnce } from '@depix-kit/reconcile';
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
  const id = String(form.get('id') ?? '');
  if (!id || isAttemptEntityId(id)) return;
  await rt.store.append(
    await pollOnce(rt.client, kindOf(form.get('kind')), id, { at: Date.now() }),
  );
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
