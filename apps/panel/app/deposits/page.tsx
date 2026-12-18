import { TxList } from '@/components/tx-list';
import { getProjections } from '@/lib/runtime';
import { parseFilters } from '@/lib/view';

export default async function Deposits({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <TxList
      kind="deposit"
      all={await getProjections()}
      filters={parseFilters(await searchParams)}
      now={Date.now()}
    />
  );
}
