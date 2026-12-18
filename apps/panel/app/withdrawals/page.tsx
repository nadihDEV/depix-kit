import { trackWithdrawal } from '@/app/actions';
import { TxList } from '@/components/tx-list';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { getProjections } from '@/lib/runtime';
import { parseFilters } from '@/lib/view';

export default async function Withdrawals({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <TxList
      kind="withdraw"
      all={await getProjections()}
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
