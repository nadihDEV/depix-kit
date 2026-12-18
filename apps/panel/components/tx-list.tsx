import type { Projection } from '@depix-kit/reconcile';
import Link from 'next/link';
import { syncNow } from '@/app/actions';
import { PageHeader } from '@/components/page-header';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { StatCard } from '@/components/ui/card';
import { Input, Select } from '@/components/ui/input';
import { Table, Td, THead, Th, Tr } from '@/components/ui/table';
import { formatCents, formatDate, relative, shortId } from '@/lib/utils';
import {
  amountOf,
  applyFilters,
  type Filters,
  type Kind,
  networkOf,
  openDivergences,
  SEVERITY_TONE,
  statusTone,
  summarize,
} from '@/lib/view';

const STATUSES: Record<Kind, string[]> = {
  deposit: [
    'pending',
    'under_review',
    'under_bank_review',
    'approved',
    'depix_sent',
    'no_depix_to_send',
    'expired',
    'delayed',
    'will_refund',
    'error',
    'canceled',
    'refunded',
    'unknown',
  ],
  withdraw: [
    'unsent',
    'sending',
    'sent',
    'returned',
    'error',
    'canceled',
    'refunded',
    'replaced',
    'unknown',
  ],
};

export function TxList({
  kind,
  all,
  filters,
  now,
  children,
}: {
  kind: Kind;
  all: Projection[];
  filters: Filters;
  now: number;
  children?: React.ReactNode;
}) {
  const mine = all.filter((p) => p.entity === kind);
  const rows = applyFilters(all, kind, filters);
  const s = summarize(mine);
  const qs = new URLSearchParams(
    Object.entries({ kind, ...filters }).filter(
      (e): e is [string, string] => typeof e[1] === 'string',
    ),
  );
  const isDep = kind === 'deposit';
  return (
    <>
      <PageHeader
        title={isDep ? 'Depósitos' : 'Saques'}
        subtitle={
          isDep
            ? 'Pix → DePix. O status confirmado vem de GET /deposit-status; webhook fica provisório até a confirmação.'
            : 'DePix → Pix. A API não lista saques: entram aqui os criados pelo painel ou pela CLI, os que chegam por webhook e os importados à mão.'
        }
      >
        <a className={buttonVariants({ variant: 'outline' })} href={`/api/export?${qs}`}>
          Exportar CSV
        </a>
        <form action={syncNow}>
          <Button type="submit">Sincronizar agora</Button>
        </form>
      </PageHeader>
      <section aria-label="Indicadores" className="flex gap-4">
        <StatCard
          label={isDep ? 'Depósitos registrados' : 'Saques registrados'}
          value={String(s.total)}
          detail={`${formatCents(s.volume)} em valor`}
        />
        <StatCard
          label="Aguardando confirmação"
          value={String(s.unconfirmed)}
          detail="webhook recebido, GET pendente"
        />
        <StatCard
          label="Divergências abertas"
          value={String(s.divergences)}
          detail={`${s.errors} erros · ${s.review} revisão · ${s.warn} avisos`}
        />
        {isDep ? (
          <StatCard
            label="MED abertos"
            value={String(s.med)}
            detail="desfecho não informado pela API"
          />
        ) : (
          <StatCard
            label="Devolvidos"
            value={String(
              mine.filter((p) => p.status === 'returned' || p.status === 'refunded').length,
            )}
            detail="returned ou refunded"
          />
        )}
      </section>
      <search>
        <form className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="q">
            Buscar
          </label>
          <Input
            id="q"
            name="q"
            defaultValue={filters.q}
            placeholder={isDep ? 'Buscar por qrId, bankTxId ou valor' : 'Buscar por id ou valor'}
            className="w-80"
          />
          <label className="sr-only" htmlFor="status">
            Status
          </label>
          <Select id="status" name="status" defaultValue={filters.status ?? ''}>
            <option value="">Status: todos</option>
            {STATUSES[kind].map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </Select>
          <label className="sr-only" htmlFor="only">
            Mostrar
          </label>
          <Select id="only" name="only" defaultValue={filters.only ?? ''}>
            <option value="">Mostrar: tudo</option>
            <option value="divergent">Só com divergência</option>
            <option value="unconfirmed">Só não confirmados</option>
          </Select>
          <Button type="submit" variant="outline">
            Filtrar
          </Button>
          <div className="flex-1" />
          <Link
            className={buttonVariants({ variant: 'ghost' })}
            href={isDep ? '/deposits' : '/withdrawals'}
          >
            Limpar filtros
          </Link>
        </form>
      </search>
      {children}
      <Table>
        <THead>
          <tr>
            <Th>{isDep ? 'qrId' : 'id'}</Th>
            <Th title="A API não informa a data de criação na listagem; é quando o painel viu a operação pela primeira vez.">
              Primeiro registro
            </Th>
            <Th>Valor</Th>
            {!isDep && <Th>Rede</Th>}
            <Th>Status</Th>
            <Th>Confirmação</Th>
            <Th>Divergências</Th>
            <Th>Próx. consulta</Th>
          </tr>
        </THead>
        <tbody>
          {rows.length === 0 && (
            <Tr>
              <Td colSpan={8} className="py-10 text-center text-muted-foreground">
                Nada por aqui ainda. Com o simulador rodando, a primeira varredura leva alguns
                segundos.
              </Td>
            </Tr>
          )}
          {rows.map((p) => {
            const divs = openDivergences(p);
            return (
              <Tr key={p.entityId} className="hover:bg-muted/50">
                <Td className="whitespace-nowrap font-mono">
                  <Link
                    className="underline-offset-4 hover:underline"
                    href={`/tx/${kind}/${encodeURIComponent(p.entityId)}`}
                  >
                    {shortId(p.entityId)}
                  </Link>
                </Td>
                <Td>{formatDate(p.createdAt)}</Td>
                <Td className="font-mono tabular-nums">{formatCents(amountOf(p))}</Td>
                {!isDep && <Td>{networkOf(p)}</Td>}
                <Td>
                  {p.status ? (
                    <Badge tone={statusTone(p.status)}>{p.status}</Badge>
                  ) : p.attempt ? (
                    <Badge tone="danger">POST sem resposta</Badge>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </Td>
                <Td>
                  {p.confirmed ? (
                    <span className="text-success">Confirmado</span>
                  ) : p.provisional ? (
                    <Badge tone="warning">provisório (webhook)</Badge>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </Td>
                <Td>
                  <div className="flex flex-wrap gap-1">
                    {divs.length === 0 ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      divs.slice(0, 3).map((d) => (
                        <Badge key={`${d.code}-${d.at}`} tone={SEVERITY_TONE[d.severity]}>
                          {d.code}
                        </Badge>
                      ))
                    )}
                    {divs.length > 3 && <Badge>+{divs.length - 3}</Badge>}
                  </div>
                </Td>
                <Td className="text-muted-foreground">
                  {p.entityId.startsWith('attempt:') ? 'recuperar' : relative(p.nextPollAt, now)}
                </Td>
              </Tr>
            );
          })}
        </tbody>
      </Table>
      <p className="text-xs text-muted-foreground">
        Mostrando {rows.length} de {mine.length}.
      </p>
    </>
  );
}
