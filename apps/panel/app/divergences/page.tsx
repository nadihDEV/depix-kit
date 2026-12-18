import { DIVERGENCES } from '@depix-kit/reconcile';
import Link from 'next/link';
import { syncNow } from '@/app/actions';
import { PageHeader } from '@/components/page-header';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { StatCard } from '@/components/ui/card';
import { Table, Td, THead, Th, Tr } from '@/components/ui/table';
import { getProjections, getRuntime } from '@/lib/runtime';
import { cn, formatDate, relative, shortId } from '@/lib/utils';
import { actionFor, SEVERITY_TONE, sortBySeverity, titleFor } from '@/lib/view';

export default async function Divergences({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const tab = (await searchParams).tab;
  const view = tab === 'resolved' || tab === 'all' ? tab : 'open';
  const rt = await getRuntime();
  const now = Date.now();
  const all = (await getProjections()).flatMap((p) => p.divergences.map((d) => ({ d, p })));
  const open = all.filter((x) => !x.d.resolved);
  const shown = (
    view === 'open' ? open : view === 'resolved' ? all.filter((x) => x.d.resolved) : all
  ).sort((a, b) => sortBySeverity(a.d, b.d));
  const count = (s: string) => open.filter((x) => x.d.severity === s).length;
  return (
    <>
      <PageHeader
        title="Divergências"
        subtitle="Tudo o que webhooks, GETs e a lista de depósitos não concordam. Cada regra cita a documentação ou diz que é suposição."
      >
        <form action={syncNow}>
          <Button type="submit">Rodar conciliação</Button>
        </form>
      </PageHeader>
      <section aria-label="Indicadores" className="flex gap-4">
        <StatCard label="Erros" value={String(count('error'))} detail="precisam de ação" />
        <StatCard
          label="Revisão manual"
          value={String(count('review'))}
          detail="status fora da lista documentada"
        />
        <StatCard
          label="Avisos"
          value={String(count('warn'))}
          detail="webhook sem GET, mudança pós-final…"
        />
        <StatCard
          label="Informativos"
          value={String(count('info'))}
          detail="repetições ignoradas, casos documentados"
        />
      </section>
      {rt.global.length > 0 && (
        <p className="rounded-lg border border-danger/30 bg-danger-soft px-3.5 py-2 text-[13px] text-danger">
          {rt.global[0] && `${titleFor(rt.global[0])} (${rt.global[0].code})`}
        </p>
      )}
      {rt.rejected.length > 0 && (
        <p
          role="alert"
          className="rounded-lg border border-danger/30 bg-danger-soft px-3.5 py-2 text-[13px] text-danger"
        >
          {rt.rejected.length} webhook(s) recusado(s) antes da leitura do corpo. Último motivo:{' '}
          <code className="font-mono">{rt.rejected[0]?.reason}</code> (
          {relative(rt.rejected[0]?.at, now)}). Confira o segredo compartilhado.
        </p>
      )}
      <nav aria-label="Filtro" className="flex gap-1 self-start rounded-lg bg-muted p-1">
        {(
          [
            ['open', `Abertas (${open.length})`],
            ['resolved', 'Resolvidas'],
            ['all', 'Todas'],
          ] as const
        ).map(([k, l]) => (
          <Link
            key={k}
            href={`/divergences?tab=${k}`}
            aria-current={view === k ? 'page' : undefined}
            className={cn(
              'rounded-md px-3 py-1.5 text-[13px]',
              view === k ? 'bg-background font-medium' : 'text-muted-foreground',
            )}
          >
            {l}
          </Link>
        ))}
      </nav>
      <Table>
        <THead>
          <tr>
            <Th>Código</Th>
            <Th>Item</Th>
            <Th>Desde</Th>
            <Th>O que aconteceu</Th>
            <Th>O que fazer</Th>
            <Th>
              <span className="sr-only">Abrir</span>
            </Th>
          </tr>
        </THead>
        <tbody>
          {shown.length === 0 && (
            <Tr>
              <Td colSpan={6} className="py-10 text-center text-muted-foreground">
                Nenhuma divergência.
              </Td>
            </Tr>
          )}
          {shown.map(({ d, p }) => (
            <Tr key={`${p.entity}-${p.entityId}-${d.code}-${d.at}`}>
              <Td>
                <Badge tone={d.resolved ? 'neutral' : SEVERITY_TONE[d.severity]}>{d.code}</Badge>
              </Td>
              <Td className="whitespace-nowrap font-mono">{shortId(p.entityId)}</Td>
              <Td className="whitespace-nowrap">{formatDate(d.at)}</Td>
              <Td className="max-w-sm">
                <p>{titleFor(d)}</p>
                {d.message !== DIVERGENCES[d.code].title && (
                  <p className="font-mono text-xs text-muted-foreground" lang="en">
                    {d.message}
                  </p>
                )}
              </Td>
              <Td className="max-w-xs text-muted-foreground">{actionFor(d)}</Td>
              <Td>
                <Link
                  className={buttonVariants({ variant: 'ghost', size: 'sm' })}
                  href={`/tx/${p.entity}/${encodeURIComponent(p.entityId)}`}
                >
                  Abrir
                </Link>
              </Td>
            </Tr>
          ))}
        </tbody>
      </Table>
    </>
  );
}
