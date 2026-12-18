import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { canonicalJson, payloadHash } from '../src/hash.js';

describe('hash', () => {
  it('ignores key order and undefined values', () => {
    expect(canonicalJson({ b: 1, a: [1, { d: undefined, c: 'x' }] })).toBe(
      '{"a":[1,{"c":"x"}],"b":1}',
    );
    expect(payloadHash({ a: 1, b: 2 })).toBe(payloadHash({ b: 2, a: 1, c: undefined }));
    expect(canonicalJson(undefined)).toBe('null');
    expect(canonicalJson(null)).toBe('null');
  });

  it('is a stable 16-char hex digest', () => {
    expect(payloadHash({})).toMatch(/^[0-9a-f]{16}$/);
    // FNV-1a 64 of the two bytes `""`, checked by hand.
    expect(payloadHash('')).toBe('07cc7607b4949e25');
    fc.assert(
      fc.property(fc.jsonValue(), fc.jsonValue(), (a, b) => {
        if (canonicalJson(a) !== canonicalJson(b)) expect(payloadHash(a)).not.toBe(payloadHash(b));
      }),
      { numRuns: 200 },
    );
  });
});
