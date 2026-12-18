import type * as React from 'react';
import { cn } from '@/lib/utils';

const field =
  'h-9 rounded-lg border bg-background px-3 text-sm placeholder:text-muted-foreground disabled:opacity-50';

export function Input({ className, ...props }: React.ComponentProps<'input'>) {
  return <input className={cn(field, className)} {...props} />;
}

export function Select({ className, ...props }: React.ComponentProps<'select'>) {
  return <select className={cn(field, 'pr-8', className)} {...props} />;
}
