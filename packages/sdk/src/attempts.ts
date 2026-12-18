/** Operations that move money. They have no idempotency key. */
export type WriteOperation = 'deposit' | 'withdraw';

/**
 * Write-ahead record of one `POST /deposit` or `POST /withdraw`.
 * Persist it (via the `onAttempt` hook) before trusting the outcome: if the
 * process dies or the response is lost, it is the only trace of the call.
 */
export interface OperationAttempt {
  /** Local id of this attempt (not an API id). */
  attemptId: string;
  op: WriteOperation;
  startedAt: number;
  finishedAt?: number;
  /** Request body with personal data redacted. */
  request: Record<string, unknown>;
  /** Raw (unredacted) values the recovery heuristics need. Never logged. */
  match: { amountInCents?: number; timeoutSeconds?: number };
  outcome: 'pending' | 'created' | 'failed' | 'not_created' | 'indeterminate';
  /** API id once known (`id` of the deposit, `withdrawalId` of the withdrawal). */
  remoteId?: string;
  requestId?: string;
  error?: { kind: string; message: string; httpStatus?: number };
}

export type AttemptHook = (attempt: Readonly<OperationAttempt>) => void | Promise<void>;
