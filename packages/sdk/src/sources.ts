/**
 * Registry of the public documentation pages every behavior in this SDK is based on.
 *
 * depix-kit is an unofficial project. These links point to [removido]'s public
 * Pix2DePix documentation, which is the reference for this code. Codes match
 * the research notes in the repository (`docs/sources.md`).
 */
const BASE = 'https://docs.eulen.app';

export const SOURCES = {
  QS: `${BASE}/-quickstart-2298356m0`,
  AUTH: `${BASE}/-authentication-781855m0`,
  ST: `${BASE}/-possible-statuses-1443187m0`,
  RETRY: `${BASE}/-synchronous-requests-safe-retries-781991m0`,
  ERR: `${BASE}/%EF%B8%8F-errors-the-response-envelope-2298357m0`,
  TS: `${BASE}/-troubleshooting-2300715m0`,
  BP: `${BASE}/-best-practices-782734m0`,
  QRD: `${BASE}/%EF%B8%8F-qr-delay-2048965m0`,
  LIM: `${BASE}/-api-limits-823358m0`,
  FW: `${BASE}/-firewall-823355m0`,
  GL: `${BASE}/-glossary-2298360m0`,
  CL: `${BASE}/-changelog-2298359m0`,
  NET: `${BASE}/-networks-and-payout-addresses-2411059m0`,
  LQ: `${BASE}/-liquid-network-guide-2411355m0`,
  AR: `${BASE}/-arkade-network-guide-2403797m0`,
  SP: `${BASE}/-spark-network-guide-2411221m0`,
  PING: `${BASE}/ping-12521558e0`,
  DEP: `${BASE}/deposit-pix-depix-12532107e0`,
  DST: `${BASE}/deposit-status-12667971e0`,
  DEPS: `${BASE}/deposits-20408160e0`,
  UI: `${BASE}/user-info-21725604e0`,
  WD: `${BASE}/withdraw-25979382e0`,
  WST: `${BASE}/withdraw-status-25979384e0`,
  WH: `${BASE}/-webhooks-849106m0`,
  WHD: `${BASE}/deposit-webhook-41554698e0`,
  WHW: `${BASE}/withdraw-webhook-41554699e0`,
  WHM: `${BASE}/med-webhook-41554700e0`,
  SCH_DEPOSIT_STATUS: `${BASE}/depositstatusobj-4663203d0`,
  SCH_WITHDRAW_STATUS: `${BASE}/withdrawstatusobj-11843344d0`,
  SCH_ERROR: `${BASE}/errorobj-4527136d0`,
  SCH_REJECTION: `${BASE}/rejectionreasons-16929571d0`,
  SCH_JWT: `${BASE}/jwtclaims-4526606d0`,
} as const;

export type SourceCode = keyof typeof SOURCES;

/** Metadata attached to every exported schema and behavior table row. */
export type SourceMeta = {
  /** Documentation pages the behavior is based on. */
  sources: readonly string[];
  /** Set when the behavior is not documented and this code makes an assumption. */
  assumption?: string;
  /** Set when documentation pages contradict each other. */
  conflict?: string;
};

/** Builds a {@link SourceMeta} from source codes. */
export function cite(
  codes: readonly SourceCode[],
  extra: Omit<SourceMeta, 'sources'> = {},
): SourceMeta {
  return { sources: codes.map((c) => SOURCES[c]), ...extra };
}
