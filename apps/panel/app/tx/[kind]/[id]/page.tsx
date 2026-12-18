import { DIVERGENCES, isAttemptEntityId } from '@depix-kit/reconcile';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { addNote, queryNow } from '@/app/actions';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { getRuntime } from '@/lib/runtime';
import { cn, formatCents, formatDate, formatTime, relative } from '@/lib/utils';
import {
  actionFor,
  amountOf,
  type Kind,
  networkOf,
  SEVERITY_TONE,
  statusTone,
  titleFor,
} from '@/lib/view';

const KIND_LABEL: Record<string, string> = {
  created: 'Criado',
  status: 'Consulta',
  webhook: 'Webhook',
  webhook_duplicate: 'Webhook repetido',
  med: 'MED',
  attempt: 'Tentativa de POST',
  not_found: 'Não encontrado',
  note: 'Nota',
};
const SOURCE_LABEL: Record<string, string> = {
  poll_status: 'GET status',
  poll_list: 'GET /deposits',
  create_response: 'resposta do POST',
  webhook: 'webhook',
  med_webhook: 'webhook MED',
  attempt: 'registro antes do POST',
  poll_not_found: 'GET status (520)',
  manual: 'operador',
};

export default async function Detail({
  params,
}: {
  params: Promise<{ kind: string; id: string }>;
}) {
  const { kind: k, id: raw } = await params;
  if (k !== 'deposit' && k !== 'withdraw') notFound();
  const kind = k as Kind;
  const id = decodeURIComponent(raw);
  const rt = await getRuntime();
  const p = await rt.reconciler.projectOne(kind, id);
  if (!p) notFound();
  const now = Date.now();
  const facts: Array<[string, string, boolean]> = [
    ['Valor', formatCents(amountOf(p)), true],
    ...(kind === 'withdraw'
      ? ([['Rede', networkOf(p), false]] as Array<[string, string, boolean]>)
      : []),
    [
      'Pagador',
      [p.latest?.payerName, p.latest?.payerTaxNumber].filter(Boolean).join(' · ') || '—',
      false,
    ],
    ['bankTxId', String(p.latest?.bankTxId ?? '—'), true],
    ['Expiração', String(p.latest?.expiration ?? p.created?.expiration ?? '—'), false],
    ['Próxima consulta', relative(p.nextPollAt, now), false],
  ];
  const back = kind === 'deposit' ? '/deposits' : '/withdrawals';
  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <Link
        href={back}
        className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), 'self-start')}
      >
        ← {kind === 'deposit' ? 'Depósitos' : 'Saques'}
      </Link>
      <header>
        <p className="text-[13px] text-muted-foreground">
          {kind === 'deposit' ? 'Depósito' : 'Saque'}
        </p>
        <h1 className="break-all font-mono text-lg">{p.entityId}</h1>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {p.status && <Badge tone={statusTone(p.status)}>{p.status}</Badge>}
          {p.medOpened && <Badge tone="danger">MED aberto</Badge>}
          <span className={cn('text-xs', p.confirmed ? 'text-success' : 'text-warning')}>
            {p.confirmed
              ? `confirmado por GET ${relative(p.confirmedAt, now)}`
              : p.provisional
                ? 'provisório: webhook ainda sem GET'
                : 'ainda sem consulta'}
          </span>
        </div>
      </header>
      <Card>
        <dl>
          {facts.map(([k2, v, mono]) => (
            <div key={k2} className="flex gap-3 border-b px-3.5 py-2.5 text-[13px] last:border-b-0">
              <dt className="w-36 text-muted-foreground">{k2}</dt>
              <dd className={cn('break-all', mono && 'font-mono')}>{v}</dd>
            </div>
          ))}
        </dl>
      </Card>
      <section aria-labelledby="tl">
        <h2 id="tl" className="mb-3 text-[15px] font-semibold">
          Linha do tempo
        </h2>
        <ol className="relative flex flex-col">
          {p.history.map((e, i) => (
            <li key={e.seq} className="flex gap-3 pb-3.5">
              <div className="flex flex-col items-center pt-1.5">
                <span
                  className={cn(
                    'size-2.5 rounded-full',
                    e.kind === 'med' || e.kind === 'not_found'
                      ? 'bg-danger'
                      : e.provisional
                        ? 'bg-warning'
                        : e.status
                          ? 'bg-success'
                          : 'bg-muted-foreground',
                  )}
                />
                {i < p.history.length - 1 && <span className="mt-1 w-0.5 flex-1 bg-border" />}
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <time className="font-mono text-xs text-muted-foreground">
                    {formatTime(e.at)}
                  </time>
                  <span className="text-[13px] font-medium">{KIND_LABEL[e.kind] ?? e.kind}</span>
                  {e.status && <Badge tone={statusTone(e.status)}>{e.status}</Badge>}
                  {e.provisional && <Badge tone="warning">provisório</Badge>}
                </div>
                <p className="text-[13px] text-muted-foreground">
                  {SOURCE_LABEL[e.source] ?? e.source}
                  {e.webhookId ? ` · X-Webhook-Id ${e.webhookId.slice(0, 10)}…` : ''}
                  {e.note ? ` · ${e.note}` : ''}
                </p>
              </div>
            </li>
          ))}
        </ol>
      </section>
      <section aria-labelledby="dv" className="flex flex-col gap-3">
        <h2 id="dv" className="text-[15px] font-semibold">
          Divergências
        </h2>
        {p.divergences.length === 0 && <p className="text-sm text-muted-foreground">Nenhuma.</p>}
        {p.divergences.map((d) => (
          <Card
            key={`${d.code}-${d.at}`}
            className={cn('flex flex-col gap-1.5 px-3.5 py-3', d.resolved && 'opacity-70')}
          >
            <div className="flex items-center gap-2">
              <Badge tone={d.resolved ? 'neutral' : SEVERITY_TONE[d.severity]}>
                {d.code}
                {d.resolved ? ' (resolvida)' : ''}
              </Badge>
              <span className="flex-1 text-xs text-muted-foreground">{formatDate(d.at)}</span>
              {!d.resolved && (
                <form action={addNote}>
                  <input type="hidden" name="kind" value={kind} />
                  <input type="hidden" name="id" value={p.entityId} />
                  <input type="hidden" name="resolves" value={d.code} />
                  <Button type="submit" variant="outline" size="sm">
                    Marcar como resolvida
                  </Button>
                </form>
              )}
            </div>
            <p className="text-[13px] font-medium">{titleFor(d)}</p>
            {d.message !== DIVERGENCES[d.code].title && (
              <p className="font-mono text-xs text-muted-foreground" lang="en">
                {d.message}
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              {d.resolved
                ? `Resolvida${d.resolved.note ? `: ${d.resolved.note}` : ''}`
                : actionFor(d)}
            </p>
            {DIVERGENCES[d.code].meta.assumption && (
              <p className="text-xs text-muted-foreground">
                Suposição: {DIVERGENCES[d.code].meta.assumption}
              </p>
            )}
          </Card>
        ))}
      </section>
      <div className="flex flex-wrap items-center gap-2">
        <form action={queryNow}>
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="id" value={p.entityId} />
          <Button type="submit" disabled={isAttemptEntityId(p.entityId)}>
            Consultar agora
          </Button>
        </form>
        <form action={addNote} className="flex items-center gap-2">
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="id" value={p.entityId} />
          <label htmlFor="note" className="sr-only">
            Nota
          </label>
          <Input
            id="note"
            name="text"
            placeholder="Adicionar nota"
            maxLength={500}
            className="w-64"
          />
          <Button type="submit" variant="outline">
            Salvar nota
          </Button>
        </form>
      </div>
    </div>
  );
}
