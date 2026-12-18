import { getRuntime } from '@/lib/runtime';
import {
  amountOf,
  applyFilters,
  csvCell,
  type Kind,
  networkOf,
  openDivergences,
  parseFilters,
} from '@/lib/view';

export const dynamic = 'force-dynamic';

const HEADER = [
  'tipo',
  'id',
  'status',
  'status_confirmado',
  'confirmado_em',
  'valor_centavos',
  'rede',
  'bank_tx_id',
  'blockchain_tx_id',
  'med',
  'divergencias_abertas',
  'primeiro_registro_em',
];

/** CSV of the filtered list. Cells that would run as spreadsheet formulas are escaped. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const sp = Object.fromEntries(url.searchParams);
  const kind: Kind = sp.kind === 'withdraw' ? 'withdraw' : 'deposit';
  const rt = await getRuntime();
  const rows = applyFilters(await rt.projections(), kind, parseFilters(sp));
  const iso = (t: number | undefined) => (t === undefined ? '' : new Date(t).toISOString());
  const lines = [HEADER.join(',')];
  for (const p of rows) {
    lines.push(
      [
        kind,
        p.entityId,
        p.status,
        p.confirmedStatus,
        iso(p.confirmedAt),
        amountOf(p),
        networkOf(p),
        p.latest?.bankTxId,
        p.latest?.blockchainTxID,
        p.medOpened ? 'sim' : 'nao',
        openDivergences(p)
          .map((d) => d.code)
          .join(' '),
        iso(p.createdAt),
      ]
        .map(csvCell)
        .join(','),
    );
  }
  const name = `depix-kit-${kind === 'deposit' ? 'depositos' : 'saques'}-${new Date().toISOString().slice(0, 10)}.csv`;
  return new Response(`\uFEFF${lines.join('\r\n')}\r\n`, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'no-store',
    },
  });
}
