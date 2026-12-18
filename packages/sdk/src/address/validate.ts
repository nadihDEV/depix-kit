import { type Encoding, splitBech32, verifyBech32, verifyBlech32 } from './bech32.js';

/** Networks the Pix2DePix API pays DePix to. The address alone selects the network. */
export type DepixNetwork = 'liquid' | 'arkade' | 'spark';

/** What the address is for. Refund addresses (withdrawals) must be Liquid. */
export type AddressPurpose = 'deposit' | 'split' | 'refund';

/**
 * - `off`: prefix and charset only (what the docs specify).
 * - `warn` (default): also check the checksum, report a warning on failure.
 * - `strict`: a bad checksum makes the address invalid.
 */
export type ChecksumMode = 'off' | 'warn' | 'strict';

export type AddressErrorCode =
  | 'EMPTY'
  | 'NETWORK_UNKNOWN'
  | 'NETWORK_NOT_ALLOWED'
  | 'MIXED_CASE'
  | 'BAD_CHARSET'
  | 'BAD_LENGTH'
  | 'BAD_CHECKSUM';

export type AddressValidation =
  | {
      valid: true;
      network: DepixNetwork;
      /** `checksum` when the checksum was verified, `prefix` otherwise. */
      level: 'prefix' | 'checksum';
      encoding?: Encoding;
      warnings: string[];
    }
  | {
      valid: false;
      network?: DepixNetwork;
      code: AddressErrorCode;
      message: string;
      warnings: string[];
    };

interface NetworkRule {
  network: DepixNetwork;
  prefixes: readonly string[];
  label: string;
  beta: boolean;
  /** Exact documented length, if any. */
  length?: number;
  /** Checksum family per prefix, from the network's spec (assumption). */
  checksum: (prefix: string) => 'bech32' | 'blech32';
}

/**
 * Documented prefixes. Source: "Networks and payout addresses"
 * (https://docs.eulen.app/-networks-and-payout-addresses-2411059m0).
 * Arkade addresses are 114 characters long (same page).
 */
export const NETWORK_RULES: readonly NetworkRule[] = [
  {
    network: 'liquid',
    prefixes: ['lq1', 'ex1'],
    label: 'Liquid',
    beta: false,
    checksum: (p) => (p === 'lq1' ? 'blech32' : 'bech32'),
  },
  {
    network: 'arkade',
    prefixes: ['ark1'],
    label: 'Arkade',
    beta: true,
    length: 114,
    checksum: () => 'bech32',
  },
  { network: 'spark', prefixes: ['spark1'], label: 'Spark', beta: true, checksum: () => 'bech32' },
];

/** Well-known prefixes of addresses the API refuses, with a helpful hint. */
const FOREIGN_HINTS: readonly [RegExp, string][] = [
  [
    /^(bc1|tb1|bcrt1|[13])/i,
    'This looks like a Bitcoin on-chain address. DePix is paid only on Liquid (lq1/ex1), Arkade (ark1) or Spark (spark1).',
  ],
  [
    /^ln(bc|tb|bcrt)/i,
    'This looks like a Lightning invoice. The API accepts only Liquid (lq1/ex1), Arkade (ark1) or Spark (spark1) addresses.',
  ],
  [
    /^(tlq1|tex1|el1|ert1)/i,
    'This looks like a Liquid testnet/regtest address. The API has no test environment and documents only mainnet prefixes lq1/ex1.',
  ],
  [/^tark1/i, 'This looks like an Arkade testnet address. Only ark1 is documented.'],
  [
    /^(VJ|VT|G|H|Q)[1-9A-HJ-NP-Za-km-z]{30,}$/,
    'This looks like a legacy (base58) Liquid address. Only lq1 (confidential) and ex1 (unconfidential) are documented.',
  ],
  [
    /^0x[0-9a-f]{40}$/i,
    'This looks like an EVM address. DePix is paid only on Liquid, Arkade or Spark.',
  ],
];

function ruleFor(address: string): { rule: NetworkRule; prefix: string } | undefined {
  const lower = address.toLowerCase();
  for (const rule of NETWORK_RULES) {
    for (const prefix of rule.prefixes) if (lower.startsWith(prefix)) return { rule, prefix };
  }
  return undefined;
}

/** Detects the network from the prefix only. */
export function detectNetwork(address: string): DepixNetwork | undefined {
  return ruleFor(address.trim())?.rule.network;
}

/**
 * Validates an address before it is sent to `POST /deposit` (`depixAddress`,
 * `depixSplitAddress`) or `POST /withdraw` (`refundAddress`).
 *
 * The prefix rules are documented. The checksum check follows each network's
 * own spec (bech32/bech32m, blech32 for Liquid `lq1`) and is an assumption the
 * docs do not state, so by default a bad checksum is only a warning. The API
 * remains the final judge (`INVALID_DEPOSIT_ADDRESS`).
 */
export function validateAddress(
  address: string,
  options: { purpose?: AddressPurpose; checksum?: ChecksumMode } = {},
): AddressValidation {
  const purpose = options.purpose ?? 'deposit';
  const mode = options.checksum ?? 'warn';
  const warnings: string[] = [];
  const addr = address.trim();

  if (addr === '')
    return { valid: false, code: 'EMPTY', message: 'The address is empty.', warnings };
  if (addr !== address)
    warnings.push('Leading or trailing whitespace was ignored; remove it before sending.');

  const match = ruleFor(addr);
  if (!match) {
    const hint = FOREIGN_HINTS.find(([re]) => re.test(addr))?.[1];
    return {
      valid: false,
      code: 'NETWORK_UNKNOWN',
      message:
        hint ??
        'Unknown address format. The API accepts Liquid (lq1… or ex1…), Arkade (ark1…) or Spark (spark1…) addresses and refuses anything else with DEPOSIT_ADDRESS_NETWORK_UNKNOWN.',
      warnings,
    };
  }
  const { rule, prefix } = match;

  if (purpose === 'refund' && rule.network !== 'liquid') {
    return {
      valid: false,
      network: rule.network,
      code: 'NETWORK_NOT_ALLOWED',
      message: `Withdrawals and their refunds run on Liquid only. Use an lq1… or ex1… address, not ${rule.label}.`,
      warnings,
    };
  }

  const parts = splitBech32(addr);
  if (parts === 'MIXED_CASE') {
    return {
      valid: false,
      network: rule.network,
      code: 'MIXED_CASE',
      message: 'The address mixes upper and lower case.',
      warnings,
    };
  }
  if (typeof parts === 'string') {
    return {
      valid: false,
      network: rule.network,
      code: 'BAD_CHARSET',
      message: `The address has characters outside the bech32 alphabet (no "1", "b", "i" or "o" after the prefix).`,
      warnings,
    };
  }
  if (rule.length !== undefined && addr.length !== rule.length) {
    return {
      valid: false,
      network: rule.network,
      code: 'BAD_LENGTH',
      message: `${rule.label} addresses are ${rule.length} characters long; this one has ${addr.length}. Copy the whole address.`,
      warnings,
    };
  }
  if (rule.beta) {
    warnings.push(
      `${rule.label} is in beta at the API: do not use it in production or with substantial amounts yet.`,
    );
  }
  if (mode === 'off') return { valid: true, network: rule.network, level: 'prefix', warnings };

  const encoding = rule.checksum(prefix) === 'blech32' ? verifyBlech32(parts) : verifyBech32(parts);
  if (encoding)
    return { valid: true, network: rule.network, level: 'checksum', encoding, warnings };

  const message = `The ${rule.label} address checksum does not match (likely a typo).`;
  if (mode === 'strict') {
    return { valid: false, network: rule.network, code: 'BAD_CHECKSUM', message, warnings };
  }
  warnings.push(`${message} The API may still refuse it with INVALID_DEPOSIT_ADDRESS.`);
  return { valid: true, network: rule.network, level: 'prefix', warnings };
}

export type SplitIssue = 'SPLIT_ADDRESS_NETWORK_MISMATCH' | 'SPLIT_ADDRESS_CONFLICT';

/**
 * Checks the split rules of `POST /deposit`: the split address must be on the
 * same network as the payout address and different from it. Returns null when
 * fine. When `depixAddress` is omitted the account default is used, which the
 * SDK cannot see, so nothing is checked.
 */
export function checkSplit(
  depixAddress: string | undefined,
  splitAddress: string,
): { code: SplitIssue; message: string } | null {
  if (depixAddress === undefined) return null;
  if (depixAddress.trim() === splitAddress.trim()) {
    return {
      code: 'SPLIT_ADDRESS_CONFLICT',
      message: 'depixSplitAddress must be different from depixAddress.',
    };
  }
  const a = detectNetwork(depixAddress);
  const b = detectNetwork(splitAddress);
  if (a && b && a !== b) {
    return {
      code: 'SPLIT_ADDRESS_NETWORK_MISMATCH',
      message: `The split address is on ${b} but the payout address is on ${a}; both must be on the same network.`,
    };
  }
  return null;
}
