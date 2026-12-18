/**
 * Checksum primitives for the address formats DePix can be paid to.
 *
 * These come from the networks' own specifications, not from the Pix2DePix
 * docs: BIP-173 (bech32), BIP-350 (bech32m) and Elements' blech32, which
 * Liquid confidential addresses use. Lengths are not capped at 90 characters
 * because Arkade and Spark addresses are longer.
 */
export const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';

const BECH32_CONST = 1;
const BECH32M_CONST = 0x2bc830a3;
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

const BLECH32_CONST = 1n;
const BLECH32M_CONST = 0x455972a3350f7a1n;
const BLECH_GEN = [
  0x7d52fba40bd886n,
  0x5e8dbf1a03950cn,
  0x1c3a3c74072a18n,
  0x385d72fa0e5139n,
  0x7093e5a608865bn,
];

export type Encoding = 'bech32' | 'bech32m' | 'blech32' | 'blech32m';

export interface DecodedParts {
  hrp: string;
  /** 5-bit words, checksum included. */
  words: number[];
}

export type DecodeError = 'MIXED_CASE' | 'NO_SEPARATOR' | 'BAD_CHARSET';

/** Splits a bech32-family string into HRP and 5-bit words. */
export function splitBech32(input: string): DecodedParts | DecodeError {
  if (input !== input.toLowerCase() && input !== input.toUpperCase()) return 'MIXED_CASE';
  const s = input.toLowerCase();
  const pos = s.lastIndexOf('1');
  if (pos < 1 || pos + 7 > s.length) return 'NO_SEPARATOR';
  const hrp = s.slice(0, pos);
  const words: number[] = [];
  for (const ch of s.slice(pos + 1)) {
    const v = CHARSET.indexOf(ch);
    if (v === -1) return 'BAD_CHARSET';
    words.push(v);
  }
  for (const ch of hrp) {
    const c = ch.charCodeAt(0);
    if (c < 33 || c > 126) return 'BAD_CHARSET';
  }
  return { hrp, words };
}

function hrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (const ch of hrp) out.push(ch.charCodeAt(0) >> 5);
  out.push(0);
  for (const ch of hrp) out.push(ch.charCodeAt(0) & 31);
  return out;
}

function polymod(values: number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i] as number;
  }
  return chk >>> 0;
}

function blechPolymod(values: number[]): bigint {
  let chk = 1n;
  for (const v of values) {
    const top = chk >> 55n;
    chk = ((chk & 0x7fffffffffffffn) << 5n) ^ BigInt(v);
    for (let i = 0n; i < 5n; i++) if ((top >> i) & 1n) chk ^= BLECH_GEN[Number(i)] as bigint;
  }
  return chk;
}

/** Returns which bech32 variant the checksum matches, or null. */
export function verifyBech32(parts: DecodedParts): 'bech32' | 'bech32m' | null {
  const c = polymod([...hrpExpand(parts.hrp), ...parts.words]);
  if (c === BECH32_CONST) return 'bech32';
  if (c === BECH32M_CONST) return 'bech32m';
  return null;
}

/** Returns which blech32 variant the checksum matches, or null. */
export function verifyBlech32(parts: DecodedParts): 'blech32' | 'blech32m' | null {
  if (parts.words.length < 13) return null;
  const c = blechPolymod([...hrpExpand(parts.hrp), ...parts.words]);
  if (c === BLECH32_CONST) return 'blech32';
  if (c === BLECH32M_CONST) return 'blech32m';
  return null;
}

/** Builds a valid bech32/bech32m string (used by tests and the simulator's fake addresses). */
export function encodeBech32(hrp: string, data: number[], variant: 'bech32' | 'bech32m'): string {
  const values = [...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0];
  const mod = polymod(values) ^ (variant === 'bech32' ? BECH32_CONST : BECH32M_CONST);
  const checksum = Array.from({ length: 6 }, (_, i) => (mod >>> (5 * (5 - i))) & 31);
  return `${hrp}1${[...data, ...checksum].map((d) => CHARSET[d]).join('')}`;
}

/** Builds a valid blech32/blech32m string. */
export function encodeBlech32(
  hrp: string,
  data: number[],
  variant: 'blech32' | 'blech32m',
): string {
  const values = [...hrpExpand(hrp), ...data, ...Array<number>(12).fill(0)];
  const mod = blechPolymod(values) ^ (variant === 'blech32' ? BLECH32_CONST : BLECH32M_CONST);
  const checksum = Array.from({ length: 12 }, (_, i) =>
    Number((mod >> BigInt(5 * (11 - i))) & 31n),
  );
  return `${hrp}1${[...data, ...checksum].map((d) => CHARSET[d]).join('')}`;
}
