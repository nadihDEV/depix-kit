import { trackWithdrawal } from '@/app/actions';
import { TxList } from '@/components/tx-list';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { getRuntime } from '@/lib/runtime';
import { parseFilters } from '@/lib/view';

export default async function Withdrawals({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const rt = await getRuntime();
  return (
    <TxList
      kind="withdraw"
      all={await rt.projections()}
      filters={parseFilters(await searchParams)}
      now={Date.now()}
    >
      <form action={trackWithdrawal} className="flex items-center gap-2">
        <label htmlFor="wid" className="text-sm text-muted-foreground">
          Acompanhar um saque pelo id:
        </label>
        <Input id="wid" name="id" placeholder="id do saque" className="w-72 font-mono" />
        <Button type="submit" variant="outline" size="sm">
          Adicionar
        </Button>
      </form>
    </TxList>
  );
}
