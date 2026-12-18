'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';

export interface NavEntry {
  href: string;
  label: string;
  count?: string;
}

export function Nav({ title, items }: { title: string; items: NavEntry[] }) {
  const path = usePathname();
  return (
    <div className="flex flex-col gap-1">
      <p className="px-2.5 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground">
        {title}
      </p>
      {items.map((i) => {
        const active = path === i.href || path.startsWith(`${i.href}/`);
        return (
          <Link
            key={i.href}
            href={i.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'flex h-[34px] items-center gap-2 rounded-md px-2.5 text-sm',
              active ? 'bg-muted font-medium' : 'text-muted-foreground hover:bg-muted/60',
            )}
          >
            <span className="flex-1">{i.label}</span>
            {i.count !== undefined && (
              <span className="font-mono text-xs text-muted-foreground">{i.count}</span>
            )}
          </Link>
        );
      })}
    </div>
  );
}
