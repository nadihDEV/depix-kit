'use client';
import { Moon, Sun } from 'lucide-react';
import { ThemeProvider as Provider, useTheme } from 'next-themes';
import type * as React from 'react';
import { Button } from '@/components/ui/button';

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  return (
    <Provider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      {children}
    </Provider>
  );
}

export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const dark = resolvedTheme === 'dark';
  return (
    <Button
      variant="ghost"
      size="sm"
      className="w-full justify-start text-muted-foreground"
      onClick={() => setTheme(dark ? 'light' : 'dark')}
      aria-label="Alternar tema claro ou escuro"
    >
      <Sun className="hidden dark:block" />
      <Moon className="dark:hidden" />
      <span className="dark:hidden">Modo escuro</span>
      <span className="hidden dark:inline">Modo claro</span>
    </Button>
  );
}
