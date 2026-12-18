import { Asset, Config, Keypair, rpc } from '@stellar/stellar-sdk';
import { TrustFlowClient } from '../../../src/client';
import { HORIZON_URLS, NETWORK_PASSPHRASES, SOROBAN_RPC_URLS } from '../../../src/constants';
import { NETWORK_CONFIGS } from '../../../src/stellar/network';
import { isTransientError } from '../../../src/utils/transient';

/**
 * Network under test. Defaults match `stellar/quickstart --local`; override the
 * environment variables to point the suite at testnet instead.
 */
export const E2E = {
  horizonUrl: process.env.E2E_HORIZON_URL ?? 'http://localhost:8000',
  rpcUrl: process.env.E2E_RPC_URL ?? 'http://localhost:8000/rpc',
  friendbotUrl: process.env.E2E_FRIENDBOT_URL ?? 'http://localhost:8000/friendbot',
  passphrase: process.env.E2E_NETWORK_PASSPHRASE ?? 'Standalone Network ; February 2017',
};

/** Configurable timeouts and retry counts for E2E network operations. */
export interface E2ETimeouts {
  /** Maximum time to wait for Horizon, RPC, and friendbot readiness (ms). */
  readyTimeoutMs: number;
  /** Maximum confirmation polling attempts for submitted transactions. */
  confirmPollAttempts: number;
  /** Delay between transaction confirmation polls (ms). */
  confirmPollIntervalMs: number;
  /** Default total time budget for {@link eventually} polling (ms). */
  eventuallyTimeoutMs: number;
  /** Initial delay between {@link eventually} attempts (ms). */
  eventuallyIntervalMs: number;
  /** Maximum capped backoff delay for {@link eventually} (ms). */
  eventuallyMaxIntervalMs: number;
  /** Number of retries for transient testnet/timeout failures. */
  testRetries: number;
}

/** Options for {@link eventually} polling with capped exponential backoff. */
export interface EventuallyOptions {
  /** Total time budget before failing with the last error (ms). */
  timeoutMs?: number;
  /** Initial polling interval between attempts (ms). */
  intervalMs?: number;
  /** Upper bound for backoff interval between attempts (ms). */
  maxIntervalMs?: number;
  /** Multiplier applied to the polling interval after each failure (default `1.5`). */
  backoffFactor?: number;
  /** Optional cap on the number of attempts in addition to `timeoutMs`. */
  attempts?: number;
}

/**
 * Parses a positive integer environment variable, falling back to `fallback`
 * when the value is unset, non-numeric, fractional, zero, or negative.
 *
 * @param raw - Raw environment variable string
 * @param fallback - Positive integer default to use when `raw` is invalid
 * @returns Parsed positive integer or `fallback`
 */
export function parsePositiveIntEnv(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function parseNonNegativeIntEnv(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

/**
 * Resolves E2E timeout and polling settings from environment variables with
 * generous defaults that tolerate Stellar testnet ledger-close jitter.
 *
 * @param env - Environment dictionary to read overrides from (defaults to `process.env`)
 * @returns Resolved {@link E2ETimeouts} configuration
 */
export function getE2ETimeouts(env: NodeJS.ProcessEnv = process.env): E2ETimeouts {
  const eventuallyIntervalMs = parsePositiveIntEnv(env.E2E_EVENTUALLY_INTERVAL_MS, 1_000);
  const eventuallyMaxIntervalMs = Math.max(
    eventuallyIntervalMs,
    parsePositiveIntEnv(env.E2E_EVENTUALLY_MAX_INTERVAL_MS, 5_000),
  );

  return {
    readyTimeoutMs: parsePositiveIntEnv(env.E2E_READY_TIMEOUT_MS, 180_000),
    confirmPollAttempts: parsePositiveIntEnv(env.E2E_CONFIRM_POLL_ATTEMPTS, 60),
    confirmPollIntervalMs: parsePositiveIntEnv(env.E2E_CONFIRM_POLL_INTERVAL_MS, 2_000),
    eventuallyTimeoutMs: parsePositiveIntEnv(env.E2E_EVENTUALLY_TIMEOUT_MS, 60_000),
    eventuallyIntervalMs,
    eventuallyMaxIntervalMs,
    testRetries: parseNonNegativeIntEnv(env.E2E_RETRIES, 1),
  };
}

/** Resolved E2E timeouts for the current process environment. */
export const E2E_TIMEOUTS: E2ETimeouts = getE2ETimeouts();

const POLL_INTERVAL_MS = 2_000;
const TRANSIENT_E2E_MESSAGE_PATTERN =
  /timed?\s*out|timeout|not\s+confirm|ledger|not\s+ready|pending|try_again_later|rate\s*limit|too\s+many\s+requests|503|504|429/i;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientE2EError(error: unknown): boolean {
  const message =
    error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (message && TRANSIENT_E2E_MESSAGE_PATTERN.test(message)) {
    return true;
  }
  return isTransientError(error);
}

/**
 * Points the SDK's `TESTNET` network entry at the network under test. The
 * client and the `stellar/` helpers resolve URLs and the passphrase from these
 * records, so this is the only switch needed to run against another network.
 */
export function useE2ENetwork(): void {
  Config.setAllowHttp(true);
  NETWORK_CONFIGS.TESTNET = {
    horizonUrl: E2E.horizonUrl,
    rpcUrl: E2E.rpcUrl,
    passphrase: E2E.passphrase,
  };
  HORIZON_URLS.TESTNET = E2E.horizonUrl;
  SOROBAN_RPC_URLS.TESTNET = E2E.rpcUrl;
  NETWORK_PASSPHRASES.TESTNET = E2E.passphrase;
}

/** Contract id of the native asset's built-in Stellar Asset Contract. */
export function nativeContractId(): string {
  return Asset.native().contractId(E2E.passphrase);
}

/** Client wired to the network under test and the native Stellar Asset Contract. */
export function createE2EClient(): TrustFlowClient {
  return new TrustFlowClient({
    contractId: nativeContractId(),
    network: 'TESTNET',
    rpcUrl: E2E.rpcUrl,
  });
}

async function poll(name: string, check: () => Promise<boolean>): Promise<void> {
  const readyTimeoutMs = E2E_TIMEOUTS.readyTimeoutMs;
  const deadline = Date.now() + readyTimeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      if (await check()) return;
    } catch (e) {
      lastError = e;
    }
    await sleep(POLL_INTERVAL_MS);
  }
  throw new Error(`${name} was not ready within ${readyTimeoutMs}ms: ${String(lastError)}`);
}

/** Waits until Horizon, Soroban RPC (`getHealth`) and friendbot all respond. */
export async function waitForNetwork(): Promise<void> {
  await poll('Horizon', async () => (await fetch(E2E.horizonUrl)).ok);
  await poll('Soroban RPC', async () => {
    const health = await new rpc.Server(E2E.rpcUrl, { allowHttp: true }).getHealth();
    return health.status === 'healthy';
  });
  // Any HTTP response (even a 400 for the missing `addr`) means friendbot is up.
  await poll('friendbot', async () => (await fetch(E2E.friendbotUrl)).status < 500);
}

/** Creates a random keypair and funds it through friendbot. */
export async function createFundedAccount(): Promise<Keypair> {
  const keypair = Keypair.random();
  await poll(`friendbot funding for ${keypair.publicKey()}`, async () => {
    const res = await fetch(`${E2E.friendbotUrl}?addr=${keypair.publicKey()}`);
    return res.ok;
  });
  return keypair;
}

/**
 * Retries an assertion until it passes; Horizon ingests ledgers slightly after RPC.
 *
 * Accepts either a legacy numeric attempt count or an {@link EventuallyOptions}
 * object supporting a total `timeoutMs` budget (default `60_000ms`) with capped
 * exponential backoff so testnet ledger-close jitter does not cause flaky failures.
 *
 * @param fn - Asynchronous assertion or query to retry
 * @param optionsOrAttempts - Maximum attempts (legacy) or {@link EventuallyOptions}
 * @returns The first resolved value from `fn`
 */
export async function eventually<T>(
  fn: () => Promise<T>,
  optionsOrAttempts?: number | EventuallyOptions,
): Promise<T> {
  if (typeof optionsOrAttempts === 'number') {
    const attempts = Math.max(1, Math.floor(optionsOrAttempts));
    const intervalMs = E2E_TIMEOUTS.eventuallyIntervalMs;
    let lastError: unknown;
    for (let i = 0; i < attempts; i++) {
      try {
        return await fn();
      } catch (e) {
        lastError = e;
        if (i + 1 < attempts) {
          await sleep(intervalMs);
        }
      }
    }
    throw lastError;
  }

  const options = optionsOrAttempts ?? {};
  const timeoutMs = options.timeoutMs ?? E2E_TIMEOUTS.eventuallyTimeoutMs;
  const intervalMs = Math.max(1, options.intervalMs ?? E2E_TIMEOUTS.eventuallyIntervalMs);
  const maxIntervalMs = Math.max(
    intervalMs,
    options.maxIntervalMs ?? E2E_TIMEOUTS.eventuallyMaxIntervalMs,
  );
  const backoffFactor = Math.max(1, options.backoffFactor ?? 1.5);
  const maxAttempts =
    options.attempts !== undefined ? Math.max(1, Math.floor(options.attempts)) : undefined;

  const deadline = Date.now() + timeoutMs;
  let attempt = 0;
  let currentDelay = intervalMs;
  let lastError: unknown;

  while (true) {
    attempt += 1;
    try {
      return await fn();
    } catch (e) {
      lastError = e;
    }

    if (maxAttempts !== undefined && attempt >= maxAttempts) {
      break;
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      break;
    }

    await sleep(Math.min(currentDelay, remaining));
    currentDelay = Math.min(Math.round(currentDelay * backoffFactor), maxIntervalMs);
  }

  throw lastError;
}

/**
 * Executes an E2E operation and retries on transient testnet or timeout errors
 * before failing. Deterministic validation/configuration errors fail immediately.
 *
 * @param fn - Operation to run
 * @param retries - Maximum number of retries after the initial attempt (defaults to `E2E_TIMEOUTS.testRetries`)
 * @param delayMs - Delay between retries in milliseconds (default `1_000`)
 * @returns The resolved value of `fn`
 */
export async function withE2ERetry<T>(
  fn: () => Promise<T>,
  retries = E2E_TIMEOUTS.testRetries,
  delayMs = 1_000,
): Promise<T> {
  const maxRetries = Math.max(0, Math.floor(retries));
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt >= maxRetries || !isTransientE2EError(error)) {
        throw error;
      }
      if (delayMs > 0) {
        await sleep(delayMs);
      }
    }
  }

  throw lastError;
}
