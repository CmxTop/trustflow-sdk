export type TrustFlowErrorCode =
  | 'CONNECTION_ERROR'
  | 'CONTRACT_ERROR'
  | 'INVALID_CONTRACT_CALL'
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'NOT_FOUND'
  | 'SIMULATION_ERROR'
  | 'SIGNING_ERROR'
  | 'INVALID_CONFIG'
  | 'NOT_CONNECTED'
  | 'BALANCE_FETCH_ERROR'
  | 'MULTISIG_ERROR'
  | 'MULTISIG_THRESHOLD_NOT_MET'
  | 'MULTISIG_ALREADY_SIGNED'
  | 'DUPLICATE_SIGNER'
  | 'MULTISIG_EXPIRED'
  | 'MULTISIG_INVALID_SIGNER'
  | 'MULTISIG_XDR_ERROR'
  | 'ASSEMBLY_ERROR'
  | 'FEE_BUMP_ERROR'
  | 'SUBMISSION_ERROR'
  | 'RETRY_EXHAUSTED'
  | 'NETWORK_ERROR'
  | 'AUTH_ERROR'
  | 'TIMEOUT'
  | 'CIRCUIT_BREAKER_OPEN'
  | 'ACCOUNT_NOT_FOUND'
  | 'UNSUPPORTED_ENVIRONMENT'
  | 'VERSION_MISMATCH'
  | 'USER_REJECTED'
  | 'STALE_CHALLENGE'
  | 'STORAGE_GATEWAY_ERROR'
  | 'INVALID_EXPIRATION'
  | 'ENCRYPTION_ERROR'
  | 'DECRYPTION_ERROR'
  | 'VOTING_WINDOW_CLOSED'
  | 'STORAGE_QUOTA_EXCEEDED';

export class TrustFlowError extends Error {
  readonly code: TrustFlowErrorCode;
  readonly cause?: unknown;
  readonly field?: string;
  readonly issues?: any[];

  constructor(
    message: string,
    code: TrustFlowErrorCode,
    cause?: unknown,
    field?: string,
    issues?: any[],
  ) {
    super(message);
    this.name = 'TrustFlowError';
    this.code = code;
    this.cause = cause;
    this.field = field;
    this.issues = issues;
    // Preserve instanceof across Promise boundaries and ES5-targeting bundlers
    Object.setPrototypeOf(this, TrustFlowError.prototype);
  }

  static wrap(error: unknown, code: TrustFlowErrorCode = 'CONTRACT_ERROR'): TrustFlowError {
    if (error instanceof TrustFlowError) {
      return error;
    }
    const message = error instanceof Error ? error.message : String(error);
    return new TrustFlowError(message, code, error);
  }

  static versionMismatch(
    clientVersion: string,
    serverVersion: string,
    details?: string,
  ): TrustFlowError {
    const reason = details ? ` (${details})` : '';
    return new TrustFlowError(
      `API version mismatch: client expected ${clientVersion}, server reported ${serverVersion}${reason}`,
      'VERSION_MISMATCH',
    );
  }

  static userRejected(detail = 'User rejected wallet connection', cause?: unknown): TrustFlowError {
    return new TrustFlowError(detail, 'USER_REJECTED', cause);
  }

  static notFound(resource: string): TrustFlowError {
    return new TrustFlowError(`${resource} not found`, 'NOT_FOUND');
  }

  static unauthorized(action: string): TrustFlowError {
    return new TrustFlowError(`Unauthorized to perform: ${action}`, 'UNAUTHORIZED');
  }

  static validation(field: string, message: string, issues?: any[]): TrustFlowError {
    return new TrustFlowError(
      `Validation failed for ${field}: ${message}`,
      'VALIDATION_ERROR',
      undefined,
      field,
      issues,
    );
  }

  static multiSigThresholdNotMet(collected: number, required: number): TrustFlowError {
    return new TrustFlowError(
      `Multi-sig threshold not met: ${collected}/${required} signatures collected`,
      'MULTISIG_THRESHOLD_NOT_MET',
    );
  }

  static multiSigExpired(operationId: string): TrustFlowError {
    return new TrustFlowError(`Multi-sig operation ${operationId} has expired`, 'MULTISIG_EXPIRED');
  }

  static multiSigAlreadySigned(address: string): TrustFlowError {
    return new TrustFlowError(
      `${address} has already signed this operation`,
      'MULTISIG_ALREADY_SIGNED',
    );
  }

  static duplicateSigner(address: string): TrustFlowError {
    return new TrustFlowError(`${address} has already signed this operation`, 'DUPLICATE_SIGNER');
  }

  static multiSigInvalidSigner(address: string): TrustFlowError {
    return new TrustFlowError(
      `${address} is not an authorised signer for this operation`,
      'MULTISIG_INVALID_SIGNER',
    );
  }

  static multiSigXdrError(detail: string): TrustFlowError {
    return new TrustFlowError(`Multi-sig XDR error: ${detail}`, 'MULTISIG_XDR_ERROR');
  }

  static assemblyFailed(detail: string, cause?: unknown): TrustFlowError {
    return new TrustFlowError(`Transaction assembly failed: ${detail}`, 'ASSEMBLY_ERROR', cause);
  }

  static simulationFailed(detail: string, cause?: unknown): TrustFlowError {
    return new TrustFlowError(`Simulation failed: ${detail}`, 'SIMULATION_ERROR', cause);
  }

  static feeBumpFailed(detail: string, cause?: unknown): TrustFlowError {
    return new TrustFlowError(`Fee-bump construction failed: ${detail}`, 'FEE_BUMP_ERROR', cause);
  }

  static submissionFailed(detail: string, cause?: unknown): TrustFlowError {
    return new TrustFlowError(
      `Transaction submission failed: ${detail}`,
      'SUBMISSION_ERROR',
      cause,
    );
  }

  static signingFailed(detail: string, cause?: unknown): TrustFlowError {
    return new TrustFlowError(`Signing failed: ${detail}`, 'SIGNING_ERROR', cause);
  }

  static queueTimeout(timeoutMs: number): TrustFlowError {
    return new TrustFlowError(
      `Timed out after ${timeoutMs}ms waiting for earlier transactions from the same source account`,
      'TIMEOUT',
    );
  }

  /**
   * A request exceeded its timeout budget — an HTTP/RPC call that never
   * answered, or a confirmation poll that never saw the transaction land.
   *
   * `context` names the operation that timed out (e.g. `'horizon.fetch'`),
   * so a log line or error message says *what* stalled, not just that
   * something did.
   */
  static timedOut(timeoutMs: number, context?: string): TrustFlowError {
    const where = context ? ` (${context})` : '';
    return new TrustFlowError(`Timed out after ${timeoutMs}ms${where}`, 'TIMEOUT');
  }

  static retryExhausted(stage: string, attempts: number, cause?: unknown): TrustFlowError {
    return new TrustFlowError(
      `Retries exhausted for ${stage} after ${attempts} attempt(s)`,
      'RETRY_EXHAUSTED',
      cause,
    );
  }

  /**
   * The requested account context is not registered, or no account is active
   * and the call needed one. Only raised when a caller explicitly names an
   * account — with no account configured, the SDK stays in its original
   * single-account mode and never throws this.
   */
  static accountNotFound(ref?: string): TrustFlowError {
    return new TrustFlowError(
      ref
        ? `No account context registered for "${ref}". Call client.accounts.add() first.`
        : 'No account context is active. Call client.useAccount(id) or pass { account } explicitly.',
      'ACCOUNT_NOT_FOUND',
    );
  }

  static storageGatewayError(detail: string, cause?: unknown): TrustFlowError {
    return new TrustFlowError(`Storage gateway error: ${detail}`, 'STORAGE_GATEWAY_ERROR', cause);
  }

  static invalidExpiration(detail: string, field?: string, cause?: unknown): TrustFlowError {
    const message = detail.startsWith('Invalid expiration')
      ? detail
      : `Invalid expiration: ${detail}`;
    return new TrustFlowError(message, 'INVALID_EXPIRATION', cause, field);
  }

  static votingWindowClosed(disputeId: string, detail?: string): TrustFlowError {
    const reason = detail ? `: ${detail}` : '';
    return new TrustFlowError(
      `Voting window for dispute ${disputeId} has closed${reason}`,
      'VOTING_WINDOW_CLOSED',
    );
  }

  static storageQuotaExceeded(key?: string, cause?: unknown): TrustFlowError {
    const target = key ? ` while writing "${key}"` : '';
    return new TrustFlowError(
      `Browser storage quota exceeded${target}. Free storage space or configure an in-memory/custom session adapter via configureSessionStorage().`,
      'STORAGE_QUOTA_EXCEEDED',
      cause,
    );
  }
}

/**
 * Thrown when the user rejects a wallet connection or signing prompt.
 * Also thrown when a wallet extension never settles after a rejection
 * (no reject event) and the SDK's timeout fallback fires (#935).
 */
export class UserRejectedError extends TrustFlowError {
  constructor(message = 'User rejected wallet request', cause?: unknown) {
    super(message, 'USER_REJECTED', cause);
    this.name = 'UserRejectedError';
  }
}

/**
 * Thrown when a juror reward (or similar one-shot claim) was already claimed.
 * Maps contract error `Error(Contract, #12)`.
 */
export class AlreadyClaimedError extends TrustFlowError {
  constructor(message = 'Reward already claimed') {
    super(message, 'CONTRACT_ERROR');
    this.name = 'AlreadyClaimedError';
  }
}

/**
 * Thrown when `createAccount` is asked to create an address that already
 * exists on-chain, so the caller can retry safely without submitting a
 * create-account operation Horizon would reject.
 */
export class AccountAlreadyExistsError extends TrustFlowError {
  readonly publicKey: string;

  constructor(publicKey: string) {
    super(
      `Account ${publicKey} already exists on-chain`,
      'VALIDATION_ERROR',
      undefined,
      'publicKey',
    );
    this.name = 'AccountAlreadyExistsError';
    this.publicKey = publicKey;
  }
}

/**
 * Map a raw contract failure to a typed SDK error (issue #931).
 * `Error(Contract, #12)` is recognised as AlreadyClaimedError.
 */
export function mapContractError(error: string | undefined, errorCode?: number): TrustFlowError {
  if (errorCode === 12 || /Error\(Contract, #12\)/.test(error ?? '')) {
    return new AlreadyClaimedError();
  }
  return TrustFlowError.wrap(error ?? 'Contract call failed', 'CONTRACT_ERROR');
}
