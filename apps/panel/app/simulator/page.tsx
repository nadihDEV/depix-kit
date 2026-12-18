import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/page-header';
import { Badge, type Tone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input, Select } from '@/components/ui/input';
import { Table, Td, THead, Th, Tr } from '@/components/ui/table';
import { getRuntime } from '@/lib/runtime';
import { formatCents, formatTime, shortId } from '@/lib/utils';
import { statusTone } from '@/lib/view';
import {
  advanceClock,
  createDeposit,
  createWithdrawal,
  fundWithdrawal,
  openMed,
  payDeposit,
  redeliver,
  returnWithdrawal,
  setScenario,
} from './actions';

interface SimDeposit {
  qrId: string;
  status: string;
  valueInCents?: number;
  createdAt: number;
  meds?: unknown[];
}
interface SimWithdrawal {
  id: string;
  status: string;
  payoutAmountInCents?: number;
  createdAt: number;
}
interface SimOutbox {
  webhookId: string;
  type: string;
  entityId: string;
  createdAt: number;
  attempts: { status: number | 'error' }[];
  state: 'pending' | 'delivered' | 'failed' | 'dropped';
  note?: string;
}

const OUTBOX_TONE: Record<SimOutbox['state'], Tone> = {
  pending: 'warning',
  delivered: 'success',
  failed: 'danger',
  dropped: 'review',
};

async function get<T>(base: string, path: string): Promise<T | null> {
  try {
    const res = await fetch(`${base}/_sim${path}`, { cache: 'no-store' });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

export default async function Simulator() {
  const rt = await getRuntime();
  const base = rt.config.simUrl;
  if (!base) notFound();
  const [scen, deps, wds, hooks] = await Promise.all([
    get<{ current: string; scenarios: { name: string; description: string }[] }>(
      base,
      '/scenarios',
    ),
    get<{ deposits: SimDeposit[] }>(base, '/deposits'),
    get<{ withdrawals: SimWithdrawal[] }>(base, '/withdrawals'),
    get<{ outbox: SimOutbox[] }>(base, '/webhooks'),
  ]);
  if (!scen) {
    return (
      <>
        <PageHeader title="Simulador" subtitle="Controles do simulador local." />
        <Card className="p-6 text-sm">
          O simulador não respondeu em <code className="font-mono">{base}</code>. Rode{' '}
          <code className="font-mono">pnpm dev</code> na raiz do repositório.
        </Card>
      </>
    );
  }
  const deposits = (deps?.deposits ?? []).sort((a, b) => b.createdAt - a.createdAt).slice(0, 12);
  const withdrawals = (wds?.withdrawals ?? [])
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 12);
  const outbox = (hooks?.outbox ?? []).slice(-15).reverse();
  const current = scen.scenarios.find((s) => s.name === scen.current);

  return (
    <>
      <PageHeader
        title="Simulador"
        subtitle="Só em desenvolvimento. Estes botões usam a API de controle /_sim do simulador local, que não existe na API real."
      />

      <section aria-label="Controles" className="grid gap-4 lg:grid-cols-3">
        <Card className="space-y-3 p-5">
          <h2 className="font-semibold">Cenário</h2>
          <form action={setScenario} className="flex gap-2">
            <Select name="name" defaultValue={scen.current} aria-label="Cenário" className="flex-1">
              {scen.scenarios.map((s) => (
                <option key={s.name} value={s.name}>
                  {s.name}
                </option>
              ))}
            </Select>
            <Button type="submit" variant="outline">
              Aplicar
            </Button>
          </form>
          <p className="text-xs text-muted-foreground">{current?.description}</p>
        </Card>

        <Card className="space-y-3 p-5">
          <h2 className="font-semibold">Criar operação de teste</h2>
          <form action={createDeposit} className="flex gap-2">
            <Input
              name="amount"
              inputMode="decimal"
              placeholder="Valor (R$ 50,00)"
              aria-label="Valor do depósito em reais"
              className="flex-1"
            />
            <Button type="submit">Depósito</Button>
          </form>
          <form action={createWithdrawal} className="flex gap-2">
            <Input
              name="amount"
              inputMode="decimal"
              placeholder="Valor (R$ 20,00)"
              aria-label="Valor do saque em reais"
              className="flex-1"
            />
            <Button type="submit" variant="outline">
              Saque
            </Button>
          </form>
          <p className="text-xs text-muted-foreground">
            Criados pelo SDK, como um integrador faria. Dados fictícios.
          </p>
        </Card>

        <Card className="space-y-3 p-5">
          <h2 className="font-semibold">Relógio</h2>
          <form action={advanceClock} className="flex flex-wrap gap-2">
            {[
              ['5', '+5 min'],
              ['60', '+1 h'],
              ['1440', '+1 dia'],
            ].map(([m, label]) => (
              <Button key={m} type="submit" name="minutes" value={m} variant="outline">
                {label}
              </Button>
            ))}
          </form>
          <p className="text-xs text-muted-foreground">
            Avança o tempo do simulador para expirar QR codes e disparar retentativas de webhook.
          </p>
        </Card>
      </section>

      <section aria-label="Depósitos no simulador" className="space-y-2">
        <h2 className="font-semibold">Depósitos recentes no simulador</h2>
        <Table>
          <THead>
            <tr>
              <Th>qrId</Th>
              <Th>Criado</Th>
              <Th>Valor</Th>
              <Th>Status no simulador</Th>
              <Th className="text-right">Ações</Th>
            </tr>
          </THead>
          <tbody>
            {deposits.map((d) => (
              <Tr key={d.qrId}>
                <Td>
                  <Link
                    className="font-mono underline-offset-2 hover:underline"
                    href={`/tx/deposit/${d.qrId}`}
                  >
                    {shortId(d.qrId)}
                  </Link>
                </Td>
                <Td className="tabular-nums">{formatTime(d.createdAt)}</Td>
                <Td className="tabular-nums">
                  {d.valueInCents === undefined ? '—' : formatCents(d.valueInCents)}
                </Td>
                <Td>
                  <Badge tone={statusTone(d.status)}>{d.status}</Badge>
                </Td>
                <Td className="text-right">
                  <div className="flex justify-end gap-2">
                    {d.status === 'pending' && (
                      <form action={payDeposit}>
                        <input type="hidden" name="id" value={d.qrId} />
                        <Button type="submit" size="sm" variant="outline">
                          Pagar Pix
                        </Button>
                      </form>
                    )}
                    {['approved', 'depix_sent'].includes(d.status) && (
                      <form action={openMed}>
                        <input type="hidden" name="id" value={d.qrId} />
                        <Button type="submit" size="sm" variant="outline">
                          Abrir MED
                        </Button>
                      </form>
                    )}
                  </div>
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </section>

      <section aria-label="Saques no simulador" className="space-y-2">
        <h2 className="font-semibold">Saques recentes no simulador</h2>
        <Table>
          <THead>
            <tr>
              <Th>id</Th>
              <Th>Criado</Th>
              <Th>Pagamento</Th>
              <Th>Status no simulador</Th>
              <Th className="text-right">Ações</Th>
            </tr>
          </THead>
          <tbody>
            {withdrawals.map((w) => (
              <Tr key={w.id}>
                <Td>
                  <Link
                    className="font-mono underline-offset-2 hover:underline"
                    href={`/tx/withdraw/${w.id}`}
                  >
                    {shortId(w.id)}
                  </Link>
                </Td>
                <Td className="tabular-nums">{formatTime(w.createdAt)}</Td>
                <Td className="tabular-nums">
                  {w.payoutAmountInCents === undefined ? '—' : formatCents(w.payoutAmountInCents)}
                </Td>
                <Td>
                  <Badge tone={statusTone(w.status)}>{w.status}</Badge>
                </Td>
                <Td className="text-right">
                  <div className="flex justify-end gap-2">
                    {w.status === 'unsent' && (
                      <form action={fundWithdrawal}>
                        <input type="hidden" name="id" value={w.id} />
                        <Button type="submit" size="sm" variant="outline">
                          Enviar DePix
                        </Button>
                      </form>
                    )}
                    {w.status === 'sent' && (
                      <form action={returnWithdrawal}>
                        <input type="hidden" name="id" value={w.id} />
                        <Button type="submit" size="sm" variant="outline">
                          Pix devolvido
                        </Button>
                      </form>
                    )}
                  </div>
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </section>

      <section aria-label="Webhooks enviados" className="space-y-2">
        <h2 className="font-semibold">Webhooks enviados pelo simulador</h2>
        <Table>
          <THead>
            <tr>
              <Th>X-Webhook-Id</Th>
              <Th>Tipo</Th>
              <Th>Entidade</Th>
              <Th>Tentativas</Th>
              <Th>Estado</Th>
              <Th className="text-right">Ações</Th>
            </tr>
          </THead>
          <tbody>
            {outbox.length === 0 && (
              <Tr>
                <Td colSpan={6} className="py-8 text-center text-muted-foreground">
                  Nenhum webhook enviado ainda.
                </Td>
              </Tr>
            )}
            {outbox.map((o) => (
              <Tr key={`${o.webhookId}-${o.createdAt}-${o.note ?? ''}`}>
                <Td className="font-mono">{shortId(o.webhookId)}</Td>
                <Td>{o.type}</Td>
                <Td className="font-mono">{shortId(o.entityId)}</Td>
                <Td className="tabular-nums">
                  {o.attempts.length}{' '}
                  {o.attempts.at(-1) ? `(último: ${o.attempts.at(-1)?.status})` : ''}
                </Td>
                <Td>
                  <Badge tone={OUTBOX_TONE[o.state]}>{o.state}</Badge>
                  {o.note && <span className="ml-2 text-xs text-muted-foreground">{o.note}</span>}
                </Td>
                <Td className="text-right">
                  <form action={redeliver}>
                    <input type="hidden" name="id" value={o.webhookId} />
                    <Button type="submit" size="sm" variant="ghost">
                      Reenviar
                    </Button>
                  </form>
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </section>
    </>
  );
}
