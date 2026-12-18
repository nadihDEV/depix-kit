import { GeistMono } from 'geist/font/mono';
import { GeistSans } from 'geist/font/sans';
import type { Metadata } from 'next';
import type * as React from 'react';
import { Nav } from '@/components/nav';
import { ThemeProvider, ThemeToggle } from '@/components/theme';
import { getProjections, getRuntime } from '@/lib/runtime';
import { openDivergences } from '@/lib/view';
import './globals.css';

export const metadata: Metadata = {
  title: 'depix-kit · painel de conciliação (não oficial)',
  description: 'Painel de conciliação não oficial para integrações Pix2DePix. Dados fictícios.',
};
export const dynamic = 'force-dynamic';

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const rt = await getRuntime();
  rt.start();
  const all = await getProjections();
  const count = (f: (p: (typeof all)[number]) => boolean) => String(all.filter(f).length);
  const host = new URL(rt.config.baseUrl).host;
  const used = rt.last ? 48 - Math.floor(rt.last.report.state.budgets['deposit-status'].tokens) : 0;
  return (
    <html
      lang="pt-BR"
      suppressHydrationWarning
      className={`${GeistSans.variable} ${GeistMono.variable}`}
    >
      <body>
        <ThemeProvider>
          <div className="flex min-h-screen">
            <aside className="sticky top-0 flex h-screen w-62 shrink-0 flex-col gap-5 border-r bg-sidebar px-4 py-5">
              <div className="px-2.5">
                <p className="text-base font-semibold">depix-kit</p>
                <p className="text-xs text-muted-foreground">painel de conciliação</p>
              </div>
              <Nav
                title="OPERAÇÃO"
                items={[
                  {
                    href: '/deposits',
                    label: 'Depósitos',
                    count: count((p) => p.entity === 'deposit'),
                  },
                  {
                    href: '/withdrawals',
                    label: 'Saques',
                    count: count((p) => p.entity === 'withdraw'),
                  },
                  {
                    href: '/divergences',
                    label: 'Divergências',
                    count: String(all.flatMap(openDivergences).length),
                  },
                  { href: '/med', label: 'MED', count: count((p) => p.medOpened) },
                ]}
              />
              {rt.config.simUrl && (
                <Nav title="DESENVOLVIMENTO" items={[{ href: '/simulator', label: 'Simulador' }]} />
              )}
              <div className="flex-1" />
              <ThemeToggle />
              <div className="rounded-lg bg-muted p-2.5 text-[11px] leading-4 text-muted-foreground">
                <p className="text-xs font-medium text-foreground">
                  {rt.config.simUrl ? 'Fonte: simulador local' : 'Fonte: servidor de teste'}
                </p>
                <p className="font-mono">{host}</p>
                <p>Consultas: {used} de 48 por min (80%)</p>
                {rt.lastError && (
                  <p className="text-danger">Última rodada falhou: {rt.lastError.message}</p>
                )}
              </div>
            </aside>
            <main className="flex min-w-0 flex-1 flex-col gap-5 px-8 py-6">
              <p role="note" className="rounded-lg bg-notice-soft px-3.5 py-2 text-xs text-notice">
                Projeto não oficial, sem vínculo com a [removido]. Todos os dados são fictícios e vêm do
                simulador local.
              </p>
              {children}
            </main>
          </div>
        </ThemeProvider>
      </body>
    </html>
  );
}
