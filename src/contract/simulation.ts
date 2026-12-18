import { rpc, Transaction, scValToNative, type xdr } from '@stellar/stellar-sdk';
import { TrustFlowError } from '../errors';
import { withTransientRetry } from '../utils/node-retry';
import { describeError, logger } from '../utils/logger';
import { markTransient } from '../utils/transient';
import type { ReadContractStateOptions } from './read';
import type { ApiRetryConfig } from '../utils/http';

/**
 * Result of simulating a transaction against Soroban RPC.
 *
 * Every simulation path in the SDK — `simulateContractCall`,
 * `invokeContract`, `readContractState`, and `TransactionPipeline` — funnels
 * through {@link simulateTransaction} so they all validate results identically
 * and surface the same typed outcome.
 */
/**
 * Extracts human-readable text from Soroban diagnostic events on a failed
 * simulation response (#920). Contract panics/assertions put the useful
 * message in `diagnosticEvents` (or `events` on older payloads); the
 * top-level `error` field only carries a generic status.
 */
function extractDiagnosticEventText(response: unknown): string {
  const record = response as Record<string, unknown> | undefined;
  if (!record) return '';
  const raw =
    (record.diagnosticEvents as unknown[] | undefined) ??
    (record.events as unknown[] | undefined) ??
    [];
  if (!Array.isArray(raw) || raw.length === 0) return '';

  const lines: string[] = [];
  for (const entry of raw) {
    const text = describeDiagnosticEvent(entry);
    if (text) lines.push(text);
  }
  return lines.join('\n');
}

/** Best-effort decode of one diagnostic event entry (XDR string or object). */
function describeDiagnosticEvent(entry: unknown): string {
  if (entry == null) return '';
  if (typeof entry === 'string') {
    return decodeDiagnosticXdrText(entry) || entry;
  }
  const record = entry as Record<string, unknown>;
  const message =
    (record.message as string | undefined) ??
    (record.messageText as string | undefined) ??
    (typeof record.data === 'string' ? record.data : undefined);
  if (message) return message;
  const event = record.event as Record<string, unknown> | undefined;
  const body = event?.body as Record<string, unknown> | undefined;
  const v0 = body?.v0 as Record<string, unknown> | undefined;
  const data = v0?.data;
  if (data && typeof data === 'object') {
    const scVal = data as Record<string, unknown>;
    const sym = (scVal.sym as string | undefined) ?? (scVal.str as string | undefined);
    if (sym) return sym;
    const vec = scVal.vec as unknown[] | undefined;
    if (Array.isArray(vec)) {
      const parts = vec
        .map((v) => {
          if (typeof v === 'string') return v;
          const r = v as Record<string, unknown>;
          return (r?.sym as string) ?? (r?.str as string) ?? '';
        })
        .filter(Boolean);
      if (parts.length > 0) return parts.join(' ');
    }
  }
  try {
    return JSON.stringify(entry);
  } catch {
    return String(entry);
  }
}

/** Pulls readable ASCII tokens out of a base64 diagnostic-event XDR blob. */
function decodeDiagnosticXdrText(base64: string): string {
  try {
    const buf = typeof Buffer !== 'undefined' ? Buffer.from(base64, 'base64') : null;
    if (!buf) return '';
    const ascii = buf.toString('latin1');
    const tokens = ascii.match(/[\x20-\x7e]{4,}/g) ?? [];
    return tokens
      .filter((t) => /[a-zA-Z]/.test(t) && !/^[A-Za-z0-9+/=]{20,}$/.test(t))
      .join(' ');
  } catch {
    return '';
  }
}
export interface SimulationOutcome {
  success: boolean;
  cost: { cpuInsns: string; memBytes: string };
  /** The return value decoded to native JS with the untyped `scValToNative`. */
  returnValue?: unknown;
  /**
   * The undecoded return value, for callers that decode it against a contract
   * spec (`SorobanContractClient`) instead of with `scValToNative` (#579).
   */
  rawReturnValue?: xdr.ScVal;
  error?: string;
  /** True when the simulation needs expired ledger entries restored before it can succeed. */
  needsRestore?: boolean;
  /** The restore preamble the RPC returned, when `needsRestore` is true. */
  restorePreamble?: {
    minResourceFee: string;
    transactionData: any;
  };
  /** The RPC-reported minimum resource fee (stroops), when available. */
  minResourceFee?: string;
  /** The raw Soroban transaction data (base64 XDR) needed for `rpc.assembleTransaction`. */
  transactionData?: any;
  /**
   * The full parsed success response. `rpc.assembleTransaction` needs it whole,
   * including the authorization entries under `result.auth`, which none of the
   * fields above carry.
   */
  response?: rpc.Api.SimulateTransactionSuccessResponse;
}

/**
 * Simulates a transaction against Soroban RPC and returns a consistent outcome.
 *
 * This is the single simulation primitive behind every contract path in the
 * SDK. It handles:
 * - **Simulation errors** (`isSimulationError`) — returned as `{ success: false, error }`.
 * - **Restore requirements** (`isSimulationRestore`) — returned as `{ success: false, needsRestore: true, restorePreamble }`.
 * - **Success** — the return value is decoded to native JS via `scValToNative`.
 *
 * Transient RPC failures (connection reset, timeout, `429`, `5xx`) are retried
 * with capped, jittered backoff. A simulation error response is the node's
 * verdict on the envelope and is never retried.
 *
 * @param server - The Soroban RPC server to simulate against
 * @param tx - The transaction to simulate
 * @param options - Per-call retry and timeout overrides
 * @param retryConfig - Client-wide retry budget
 * @returns The simulation outcome
 * @throws {TrustFlowError} `SIMULATION_ERROR` only when the RPC request itself
 *   fails after the retry budget is spent
 */
export async function simulateTransaction(
  server: rpc.Server,
  tx: Transaction,
  options: { timeoutMs?: number; retry?: ReadContractStateOptions['retry'] } = {},
  retryConfig?: ApiRetryConfig,
): Promise<SimulationOutcome> {
  try {
    const result = await withTransientRetry(
      async () => {
        const result = await server.simulateTransaction(tx);
        // Public RPC gateways sometimes return this as a simulation error
        // response instead of an HTTP 503. It is a gateway failure, not a
        // contract verdict, so let the existing bounded retry policy handle it.
        if (rpc.Api.isSimulationError(result) && /no healthy upstream/i.test(result.error)) {
          throw markTransient(new Error(result.error));
        }
        return result;
      },
      { ...options.retry, timeoutMs: options.timeoutMs },
      retryConfig,
      'rpc.simulateTransaction',
    );

    if (rpc.Api.isSimulationError(result)) {
      logger.warn('Contract simulation returned error', { error: result.error });
      const cost = (result as any).cost ?? { cpuInsns: '0', memBytes: '0' };
      return {
        success: false,
        cost: {
          cpuInsns: String(cost.cpuInsns ?? '0'),
          memBytes: String(cost.memBytes ?? '0'),
        },
        error: result.error,
      };
    }

    if (rpc.Api.isSimulationRestore(result)) {
      logger.warn('Contract simulation requires restore preamble');
      return {
        success: false,
        cost: { cpuInsns: '0', memBytes: '0' },
        error: 'Simulation requires restore preamble',
        needsRestore: true,
        restorePreamble: result.restorePreamble,
      };
    }

    const retval = result.result?.retval;
    logger.debug('Contract simulation succeeded');
    const cost = (result as any).cost ?? { cpuInsns: '0', memBytes: '0' };
    return {
      success: true,
      cost: {
        cpuInsns: String(cost.cpuInsns ?? '0'),
        memBytes: String(cost.memBytes ?? '0'),
      },
      returnValue: retval ? scValToNative(retval) : undefined,
      rawReturnValue: retval,
      minResourceFee: result.minResourceFee,
      transactionData: result.transactionData,
      response: result,
    };
  } catch (e) {
    // A `TIMEOUT` (or any typed SDK error) keeps its code rather than being
    // re-wrapped as a generic simulation failure.
    if (e instanceof TrustFlowError) throw e;
    logger.error('Contract simulation failed', { error: describeError(e) });
    throw new TrustFlowError('Simulation failed', 'SIMULATION_ERROR', e);
  }
}
