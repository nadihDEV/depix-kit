import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CHARSET,
  checkSplit,
  detectNetwork,
  encodeBech32,
  encodeBlech32,
  splitBech32,
  validateAddress,
  verifyBech32,
  verifyBlech32,
} from '../src/index.js';
import { ADDR, DOC_EXAMPLES } from './fixtures.js';

describe('bech32 family', () => {
  it('verifies the Liquid examples from the docs (blech32 and bech32)', () => {
    const lq = splitBech32(DOC_EXAMPLES.lq1);
    const ex = splitBech32(DOC_EXAMPLES.ex1);
    if (typeof lq === 'string' || typeof ex === 'string') throw new Error('split failed');
    expect(verifyBlech32(lq)).toBe('blech32');
    expect(verifyBech32(ex)).toBe('bech32');
  });

  it('verifies BIP-173 and BIP-350 vectors', () => {
    const v1 = splitBech32('A12UEL5L');
    const v2 = splitBech32('a1lqfn3a');
    if (typeof v1 === 'string' || typeof v2 === 'string') throw new Error('split failed');
    expect(verifyBech32(v1)).toBe('bech32');
    expect(verifyBech32(v2)).toBe('bech32m');
  });

  it('rejects mixed case, missing separator and bad characters', () => {
    expect(splitBech32('Ab1qqqqqqq')).toBe('MIXED_CASE');
    expect(splitBech32('qqqqqqqq')).toBe('NO_SEPARATOR');
    expect(splitBech32('ex1qqqqqqqb')).toBe('BAD_CHARSET');
    expect(splitBech32('e x1qqqqqqqqq'.replace(' ', '\u0001'))).toBe('BAD_CHARSET');
  });

  it('short blech32 payloads never verify', () => {
    const p = splitBech32('lq1qqqqqqq');
    if (typeof p === 'string') throw new Error('split failed');
    expect(verifyBlech32(p)).toBeNull();
  });

  it('round-trips and detects single-character typos (property)', () => {
    const word = fc.integer({ min: 0, max: 31 });
    fc.assert(
      fc.property(
        fc.array(word, { minLength: 1, maxLength: 80 }),
        fc.boolean(),
        fc.nat(),
        (data, m, pos) => {
          const enc = m
            ? encodeBech32('ex', data, 'bech32m')
            : encodeBlech32('lq', data, 'blech32m');
          const parts = splitBech32(enc);
          if (typeof parts === 'string') return false;
          const okVariant = m
            ? verifyBech32(parts) === 'bech32m'
            : verifyBlech32(parts) === 'blech32m';
          const i = 3 + (pos % (enc.length - 3));
          const ch = enc[i] as string;
          const swapped = CHARSET[(CHARSET.indexOf(ch) + 1) % 32] as string;
          const typo = splitBech32(enc.slice(0, i) + swapped + enc.slice(i + 1));
          if (typeof typo === 'string') return okVariant;
          const typoOk = m ? verifyBech32(typo) : verifyBlech32(typo);
          return okVariant && typoOk === null;
        },
      ),
    );
  });
});

describe('validateAddress', () => {
  it.each([
    ['liquid', ADDR.liquidConfidential, 'blech32'],
    ['liquid', ADDR.liquid, 'bech32'],
    ['arkade', ADDR.arkade, 'bech32m'],
    ['spark', ADDR.spark, 'bech32m'],
  ])('accepts a %s address with a checksum', (network, address, encoding) => {
    const r = validateAddress(address);
    expect(r).toMatchObject({ valid: true, network, level: 'checksum', encoding });
  });

  it('fictitious fixtures carry a visible fake marker', () => {
    for (const a of Object.values(ADDR)) expect(a).toContain('fake');
    expect(ADDR.arkade).toHaveLength(114);
  });

  it('warns that Arkade and Spark are in beta', () => {
    expect(validateAddress(ADDR.arkade).warnings.join()).toMatch(/beta/);
    expect(validateAddress(ADDR.spark).warnings.join()).toMatch(/beta/);
  });

  it.each([
    ['bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', /Bitcoin on-chain/],
    ['lnbc2500u1pvjluezsp5', /Lightning invoice/],
    [
      'tlq1qq2xvpcvfup5j8zscjq05u2wxxjcyewk7979f3mmz5l7uw5pqmx6xf5xy50hsn6vhkm5euwt72x878eq6zxx2z58hd7zrsg9qn',
      /testnet/,
    ],
    ['tark1qqqqqqqq', /Arkade testnet/],
    ['VJLCHmPzkeRvKb5yx6LMiVkxRmYQVB6AiCkdk6Lj9t4kTfpBaYHf2VLsXhPEbWcYQhvBsbRFUNfoLTdo', /legacy/],
    ['0x52908400098527886E0F7030069857D2E4169EE7', /EVM/],
    ['hello', /Unknown address format/],
  ])('refuses %s with a clear message', (address, message) => {
    const r = validateAddress(address);
    expect(r.valid).toBe(false);
    if (!r.valid) {
      expect(r.code).toBe('NETWORK_UNKNOWN');
      expect(r.message).toMatch(message);
    }
  });

  it('refuses empty input and reports trimmed whitespace', () => {
    expect(validateAddress('  ')).toMatchObject({ valid: false, code: 'EMPTY' });
    expect(validateAddress(` ${ADDR.liquid} `).warnings.join()).toMatch(/whitespace/);
  });

  it('only accepts Liquid for refunds', () => {
    expect(validateAddress(ADDR.arkade, { purpose: 'refund' })).toMatchObject({
      valid: false,
      code: 'NETWORK_NOT_ALLOWED',
    });
    expect(validateAddress(ADDR.liquid, { purpose: 'refund' }).valid).toBe(true);
  });

  it('checks Arkade length, charset and case', () => {
    expect(validateAddress(ADDR.arkade.slice(0, 100))).toMatchObject({
      valid: false,
      code: 'BAD_LENGTH',
    });
    expect(validateAddress(`ex1${'b'.repeat(40)}`)).toMatchObject({
      valid: false,
      code: 'BAD_CHARSET',
    });
    expect(validateAddress(`ex1${'Q'.repeat(10)}${'q'.repeat(30)}`)).toMatchObject({
      valid: false,
      code: 'MIXED_CASE',
    });
  });

  it('treats a bad checksum per mode', () => {
    const typo = `${ADDR.liquid.slice(0, -1)}${ADDR.liquid.endsWith('q') ? 'p' : 'q'}`;
    expect(validateAddress(typo, { checksum: 'off' })).toMatchObject({
      valid: true,
      level: 'prefix',
    });
    const warn = validateAddress(typo);
    expect(warn).toMatchObject({ valid: true, level: 'prefix' });
    expect(warn.warnings.join()).toMatch(/checksum/);
    expect(validateAddress(typo, { checksum: 'strict' })).toMatchObject({
      valid: false,
      code: 'BAD_CHECKSUM',
    });
  });

  it('detects the network from the prefix', () => {
    expect(detectNetwork('LQ1abc')).toBe('liquid');
    expect(detectNetwork('xyz')).toBeUndefined();
  });
});

describe('checkSplit', () => {
  it('requires the same network and a different address', () => {
    expect(checkSplit(ADDR.liquid, ADDR.liquid)?.code).toBe('SPLIT_ADDRESS_CONFLICT');
    expect(checkSplit(ADDR.liquid, ADDR.spark)?.code).toBe('SPLIT_ADDRESS_NETWORK_MISMATCH');
    expect(checkSplit(ADDR.liquid, ADDR.liquidConfidential)).toBeNull();
    expect(checkSplit(undefined, ADDR.spark)).toBeNull();
  });
});
