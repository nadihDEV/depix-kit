import { z } from 'zod';
import { cite, type SourceMeta } from '../sources.js';

/**
 * CPF/CNPJ. Always a string: sending it as a JSON number breaks integrations.
 * The docs do not say whether punctuation is accepted, so the SDK sends what
 * you pass; use {@link normalizeTaxNumber} to strip it.
 */
export const TaxNumberSchema = z
  .string()
  .min(1)
  .meta(
    cite(['WD', 'DEP'], { assumption: 'Format (digits only vs. punctuated) is not documented.' }),
  );

/** Removes dots, dashes, slashes and spaces from a CPF/CNPJ. */
export function normalizeTaxNumber(value: string): string {
  return value.replace(/[.\-/\s]/g, '');
}

/** Response envelope used by every endpoint under /api. */
export function envelope<T extends z.ZodType>(inner: T, meta?: SourceMeta) {
  const m = meta ?? (inner.meta() as SourceMeta | undefined) ?? cite(['ERR']);
  return z.looseObject({ response: inner, async: z.literal(false).optional() }).meta(m);
}
