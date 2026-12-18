import { TxList } from '@/components/tx-list';
import { getRuntime } from '@/lib/runtime';
import { parseFilters } from '@/lib/view';

export default async function Deposits({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const rt = await getRuntime();
  return (
    <TxList
      kind="deposit"
      all={await rt.projections()}
      filters={parseFilters(await searchParams)}
      now={Date.now()}
    />
  );
}
