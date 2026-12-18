import { z } from 'zod';
import type { SourceMeta } from '../sources.js';

/**
 * A string enum that accepts unknown values.
 *
 * The docs ask integrators to route unrecognized statuses and codes to manual
 * review instead of failing, because the lists grow over time
 * (see https://docs.eulen.app/-possible-statuses-1443187m0 and
 * https://docs.eulen.app/%EF%B8%8F-errors-the-response-envelope-2298357m0).
 * The TypeScript type keeps autocomplete for known values.
 */
export type OpenEnum<T extends string> = T | (string & {});

export function openEnum<const T extends readonly [string, ...string[]]>(
  known: T,
  meta: SourceMeta,
): z.ZodType<OpenEnum<T[number]>> {
  return z.string().meta({ ...meta, knownValues: known }) as unknown as z.ZodType<
    OpenEnum<T[number]>
  >;
}

/** Result of classifying a value of an open enum. */
export type Classified<T extends string> =
  { known: true; value: T } | { known: false; raw: string };

export function classify<T extends string>(known: readonly T[], value: string): Classified<T> {
  return (known as readonly string[]).includes(value)
    ? { known: true, value: value as T }
    : { known: false, raw: value };
}
