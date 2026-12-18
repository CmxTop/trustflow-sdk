import type { TrustFlowClient } from '../client';
import { TrustFlowError } from '../errors';
import { buildReleaseMilestonesArgs } from '../contract/build';
import { invokeContract } from '../contract/invoke';

/** Parameters for a batch milestone release. */
export interface ReleaseMilestonesParams {
  /** The escrow to release milestones for. */
  escrowId: string;
  /** Address authorized to release milestones on this escrow. */
  caller: string;
  /** Milestone indices to release. Duplicates and invalid entries are reported
   *  individually without blocking the eligible ones. */
  milestoneIndexes: number[];
}

/** Per-milestone error entry returned when an index is ineligible. */
export interface MilestoneReleaseError {
  milestoneIndex: number;
  reason: string;
}

/** Result of a successful {@link releaseMilestones} call. */
export interface ReleaseMilestonesResult {
  /** On-chain transaction hash for the batched release. */
  txHash: string;
  /** Number of milestones included in the released transaction. */
  releasedCount: number;
  /** Ineligible indices that were skipped, with per-entry reasons. */
  errors: MilestoneReleaseError[];
}

/**
 * Releases multiple ready milestones for an escrow in a single on-chain call.
 *
 * Invalid milestone indices (non-integers, negatives, duplicates) are
 * filtered out and reported in `result.errors` without preventing the
 * eligible ones from being released. If _no_ eligible indices remain after
 * filtering, the function throws a `VALIDATION_ERROR` rather than submitting
 * an empty transaction.
 *
 * The existing {@link releaseEscrow} helper is unaffected and remains
 * available for single-escrow releases.
 *
 * @param client - Configured {@link TrustFlowClient}
 * @param params - Batch release parameters
 * @returns Transaction hash, released count, and per-index error list
 * @throws {TrustFlowError} `VALIDATION_ERROR` if `escrowId`, `caller`, or all
 * milestone indices are invalid; `SUBMISSION_ERROR` if the contract call
 * succeeds without returning a transaction hash
 *
 * @example
 * ```typescript
 * const result = await releaseMilestones(client, {
 *   escrowId: 'escrow-42',
 *   caller: senderAddress,
 *   milestoneIndexes: [0, 1, 3],
 * });
 * console.log(`Released ${result.releasedCount} milestones:`, result.txHash);
 * if (result.errors.length > 0) {
 *   console.warn('Skipped milestones:', result.errors);
 * }
 * ```
 */
export async function releaseMilestones(
  client: TrustFlowClient,
  params: ReleaseMilestonesParams,
): Promise<ReleaseMilestonesResult> {
  if (!params.escrowId) {
    throw TrustFlowError.validation('escrowId', 'Required');
  }
  if (!params.caller) {
    throw TrustFlowError.unauthorized('releaseMilestones');
  }
  if (!Array.isArray(params.milestoneIndexes) || params.milestoneIndexes.length === 0) {
    throw TrustFlowError.validation('milestoneIndexes', 'At least one milestone index is required');
  }

  const errors: MilestoneReleaseError[] = [];
  const seen = new Set<number>();
  const eligible: number[] = [];

  for (const idx of params.milestoneIndexes) {
    if (!Number.isInteger(idx) || idx < 0) {
      errors.push({ milestoneIndex: idx, reason: 'Must be a non-negative integer' });
      continue;
    }
    if (seen.has(idx)) {
      errors.push({ milestoneIndex: idx, reason: 'Duplicate milestone index' });
      continue;
    }
    seen.add(idx);
    eligible.push(idx);
  }

  if (eligible.length === 0) {
    throw TrustFlowError.validation(
      'milestoneIndexes',
      'No eligible milestone indices after filtering invalid/duplicate entries',
    );
  }

  const args = buildReleaseMilestonesArgs(params.escrowId, params.caller, eligible);
  const result = await invokeContract(client, 'release_milestones', args, params.caller);

  if (!result.success) {
    throw TrustFlowError.wrap(
      new Error(result.error || 'Batch milestone release failed'),
      result.code,
    );
  }
  if (typeof result.txHash !== 'string' || !result.txHash) {
    throw TrustFlowError.submissionFailed(
      'Batch milestone release completed without a transaction hash',
    );
  }

  return { txHash: result.txHash, releasedCount: eligible.length, errors };
}
