import { CHARSET, encodeBech32, encodeBlech32 } from '../src/index.js';

/** 5-bit words spelling the text (must use bech32 letters), padded to `len` words. */
function words(text: string, len: number): number[] {
  const out = [...text].map((c) => CHARSET.indexOf(c));
  if (out.some((w) => w < 0)) throw new Error(`not bech32: ${text}`);
  while (out.length < len) out.push(...out.slice(0, Math.min(out.length, len - out.length)));
  return out;
}

/** Fictitious addresses with valid checksums and a visible "fake" marker. */
export const ADDR = {
  liquidConfidential: encodeBlech32('lq', [0, ...words('fakefakefake', 79)], 'blech32'),
  liquid: encodeBech32('ex', [0, ...words('fakefake', 32)], 'bech32'),
  arkade: encodeBech32('ark', words('fakefake', 104), 'bech32m'),
  spark: encodeBech32('spark', words('fakefake', 60), 'bech32m'),
};

/** Address examples from the public docs (format examples, not live addresses). */
export const DOC_EXAMPLES = {
  lq1: 'lq1qqtkuz7nwp3cymteg0px5pcltrm26uvsak32t04fawfsacafutjg22fhvc8xhj0ue96cevuatnmt757rf4z2r5cwntsemgngcr',
  ex1: 'ex1qymkvrnte87vjavvkww4ea4l20p5639p6926dlv',
};
