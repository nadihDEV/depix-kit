import Link from 'next/link';
import { PageHeader } from '@/components/page-header';
import { Badge } from '@/components/ui/badge';
import { Card, StatCard } from '@/components/ui/card';
import { Table, Td, THead, Th, Tr } from '@/components/ui/table';
import { getProjections, getRuntime } from '@/lib/runtime';
import { formatCents, formatDate, relative, shortId } from '@/lib/utils';
import { amountOf, openDivergences, SEVERITY_TONE, statusTone } from '@/lib/view';

export default async function Med() {
  const rt = await getRuntime();
  const meds = (await getProjections()).filter((p) => p.medOpened);
  const store = rt.store;
  const rows = await Promise.all(
    meds.map(async (p) => {
      const obs = (await store.byEntity('deposit', p.entityId)).filter(
        (o) => o.source === 'med_webhook',
      );
      const last = obs.at(-1);
      return {
        p,
        openedAt: last?.observedAt,
        principal: last?.payload.principalValueInCents as number | undefined,
      };
    }),
  );
  const now = Date.now();
  const principal = rows.reduce((s, r) => s + (r.principal ?? 0), 0);
  return (
    <>
      <PageHeader
        title="MED"
        subtitle="Reclamações de devolução Pix. O webhook só avisa a abertura; o desfecho não é documentado, então o painel segue consultando por 90 dias (suposição configurável)."
      />
      <section aria-label="Indicadores" className="flex gap-4">
        <StatCard
          label="MED abertos"
          value={String(meds.length)}
          detail="desde o início do registro"
        />
        <StatCard
          label="Valor principal"
          value={formatCents(principal)}
          detail="“nem sempre é o valor em disputa”"
        />
        <StatCard
          label="Depósitos já devolvidos"
          value={String(meds.filter((p) => p.status === 'refunded').length)}
          detail="status refunded confirmado"
        />
        <StatCard
          label="MED sem depósito conhecido"
          value={String(
            meds.filter((p) => p.divergences.some((d) => d.code === 'ORPHAN_MED' && !d.resolved))
              .length,
          )}
          detail="ORPHAN_MED"
        />
      </section>
      <Table>
        <THead>
          <tr>
            <Th>qrId</Th>
            <Th>Aberto em</Th>
            <Th>Principal</Th>
            <Th>Valor do depósito</Th>
            <Th>Status atual</Th>
            <Th>Divergências</Th>
            <Th>Acompanhamento</Th>
          </tr>
        </THead>
        <tbody>
          {rows.length === 0 && (
            <Tr>
              <Td colSpan={7} className="py-10 text-center text-muted-foreground">
                Nenhum MED recebido.
              </Td>
            </Tr>
          )}
          {rows.map(({ p, openedAt, principal: pr }) => (
            <Tr key={p.entityId}>
              <Td className="font-mono">
                <Link
                  className="hover:underline"
                  href={`/tx/deposit/${encodeURIComponent(p.entityId)}`}
                >
                  {shortId(p.entityId)}
                </Link>
              </Td>
              <Td>{formatDate(openedAt)}</Td>
              <Td className="font-mono">{formatCents(pr)}</Td>
              <Td className="font-mono">{formatCents(amountOf(p))}</Td>
              <Td>{p.status ? <Badge tone={statusTone(p.status)}>{p.status}</Badge> : '—'}</Td>
              <Td>
                <div className="flex flex-wrap gap-1">
                  {openDivergences(p).map((d) => (
                    <Badge key={d.code + d.at} tone={SEVERITY_TONE[d.severity]}>
                      {d.code}
                    </Badge>
                  ))}
                </div>
              </Td>
              <Td className="text-muted-foreground">
                próxima consulta {relative(p.nextPollAt, now)}
              </Td>
            </Tr>
          ))}
        </tbody>
      </Table>
      <Card className="px-4 py-3">
        <p className="text-[13px] font-medium">Por que “suposição”?</p>
        <p className="text-[13px] text-muted-foreground">
          A documentação pública descreve só o webhook de abertura do MED. Prazo e desfecho não são
          documentados, por isso o horizonte de 90 dias é uma configuração, não uma regra da API.
        </p>
      </Card>
    </>
  );
}
