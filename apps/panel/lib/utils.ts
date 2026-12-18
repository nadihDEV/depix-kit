import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const formatCents = (cents: number | undefined | null) =>
  typeof cents === 'number' ? brl.format(cents / 100) : '—';

const dt = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'America/Sao_Paulo',
});
const tm = new Intl.DateTimeFormat('pt-BR', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  timeZone: 'America/Sao_Paulo',
});
export const formatDate = (ms: number | undefined | null) =>
  typeof ms === 'number' ? dt.format(ms).replace(',', '') : '—';
export const formatTime = (ms: number) => tm.format(ms);

export function relative(ms: number | null | undefined, now: number): string {
  if (ms === null || ms === undefined) return 'parado';
  const d = ms - now;
  const abs = Math.abs(d);
  if (abs < 30_000) return 'agora';
  const unit =
    abs < 3_600_000
      ? `${Math.round(abs / 60_000)} min`
      : abs < 86_400_000
        ? `${Math.round(abs / 3_600_000)} h`
        : `${Math.round(abs / 86_400_000)} d`;
  return d > 0 ? `em ${unit}` : `há ${unit}`;
}

export function shortId(id: string): string {
  if (id.length <= 16) return id;
  return `${id.slice(0, 9)}…${id.slice(-4)}`;
}
