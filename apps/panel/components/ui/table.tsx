import type * as React from 'react';
import { cn } from '@/lib/utils';

export function Table({ className, ...props }: React.ComponentProps<'table'>) {
  return (
    <div className="overflow-x-auto rounded-xl border bg-card">
      <table className={cn('w-full border-collapse text-[13px]', className)} {...props} />
    </div>
  );
}
export const THead = (p: React.ComponentProps<'thead'>) => <thead className="bg-muted" {...p} />;
export function Th({ className, ...props }: React.ComponentProps<'th'>) {
  return (
    <th
      scope="col"
      className={cn('px-4 py-2.5 text-left text-xs font-medium text-muted-foreground', className)}
      {...props}
    />
  );
}
export function Tr({ className, ...props }: React.ComponentProps<'tr'>) {
  return <tr className={cn('border-t first:border-t-0', className)} {...props} />;
}
export function Td({ className, ...props }: React.ComponentProps<'td'>) {
  return <td className={cn('px-4 py-3 align-middle', className)} {...props} />;
}
