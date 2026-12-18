/**
 * Fictitious data generators. Everything produced here is fake and marked as
 * such: names start with "FICTÍCIO", e-mails use the reserved `.invalid` TLD
 * (RFC 2606), CPFs are repeated-digit sequences that no person can hold,
 * addresses carry a visible "fake" marker and ids start with "sim".
 */
import { CHARSET, encodeBech32, encodeBlech32 } from '@depix-kit/sdk';

/** Deterministic PRNG (mulberry32). Same seed, same data. */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Rng = () => number;

export const pick = <T>(rng: Rng, items: readonly T[]): T =>
  items[Math.floor(rng() * items.length)] as T;
export const int = (rng: Rng, min: number, max: number): number =>
  min + Math.floor(rng() * (max - min + 1));

const FIRST = [
  'Ana',
  'Bruno',
  'Carla',
  'Diego',
  'Elisa',
  'Fábio',
  'Gabi',
  'Heitor',
  'Iara',
  'João',
  'Lia',
  'Marcos',
];
const LAST = ['Exemplo', 'Teste', 'Modelo', 'Amostra', 'Simulado', 'Demonstração'];

export interface FakePerson {
  name: string;
  /** Repeated-digit CPF: passes the check-digit math, belongs to nobody. */
  taxNumber: string;
  euid: string;
  pixKey: string;
}

export function fakePerson(rng: Rng): FakePerson {
  const first = pick(rng, FIRST);
  const last = pick(rng, LAST);
  const digit = int(rng, 1, 9);
  const slug = `${first}.${last}`
    .toLowerCase()
    .normalize('NFD')
    .replace(/[^a-z.]/g, '');
  return {
    name: `FICTÍCIO ${first} ${last}`,
    taxNumber: String(digit).repeat(11),
    euid: `EUSIM${String(int(rng, 0, 999_999_999)).padStart(12, '0')}`,
    pixKey: rng() < 0.5 ? `${slug}@exemplo.invalid` : String(digit).repeat(11),
  };
}

const hex = (rng: Rng, n: number) =>
  Array.from({ length: n }, () => int(rng, 0, 15).toString(16)).join('');

/** Fake Pix end-to-end id. */
export const fakeBankTxId = (rng: Rng): string => `SIMFAKE-E${hex(rng, 24)}`;
/** Fake txid: starts with sixteen zeros so it is obviously not a real Liquid transaction. */
export const fakeTxId = (rng: Rng): string => `0000000000000000${hex(rng, 48)}`;
export const fakeId = (rng: Rng, kind: 'qr' | 'wd'): string => `sim${kind}${hex(rng, 26)}`;

function markerWords(rng: Rng, len: number): number[] {
  const marker = [...'fake'].map((c) => CHARSET.indexOf(c));
  const out: number[] = [];
  while (out.length < len) out.push(...(out.length % 12 === 0 ? marker : [int(rng, 0, 31)]));
  return out.slice(0, len);
}

/** Fictitious addresses with valid checksums and a "fake" marker. */
export const fakeAddress = {
  liquid: (rng: Rng): string => encodeBech32('ex', [0, ...markerWords(rng, 32)], 'bech32'),
  liquidConfidential: (rng: Rng): string =>
    encodeBlech32('lq', [0, ...markerWords(rng, 79)], 'blech32'),
  arkade: (rng: Rng): string => encodeBech32('ark', markerWords(rng, 104), 'bech32m'),
  spark: (rng: Rng): string => encodeBech32('spark', markerWords(rng, 60), 'bech32m'),
};

/** Fictitious Pix "copia e cola" payload, clearly marked. */
export function fakeQrPayload(id: string, amountInCents: number): string {
  return `00020101021226SIMULADOR-DEPIX-KIT-FICTICIO-NAO-PAGAR|${id}|${(amountInCents / 100).toFixed(2)}`;
}
