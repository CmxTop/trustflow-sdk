import { TrustFlowError } from '../errors';

/** Typed error for a milestone index outside the escrow's milestone array. */
export class InvalidMilestoneIndexError extends TrustFlowError {
  readonly milestoneIndex: number;
  readonly milestoneCount: number;

  constructor(milestoneIndex: number, milestoneCount: number) {
    super(
      `Invalid milestone index ${milestoneIndex}: escrow has ${milestoneCount} milestone(s)`,
      'VALIDATION_ERROR',
      undefined,
      'milestoneIndex',
    );
    this.name = 'InvalidMilestoneIndexError';
    this.milestoneIndex = milestoneIndex;
    this.milestoneCount = milestoneCount;
  }
}

/** Milestone shape accepted by {@link getMilestoneStatus}. */
export interface MilestoneStatusEntry {
  status?: string;
  released?: boolean;
  [key: string]: unknown;
}

/**
 * Returns the milestone at `milestoneIndex`, validating the index against the
 * escrow's actual milestone count instead of indexing blindly.
 *
 * @throws {InvalidMilestoneIndexError} when the index is not a non-negative
 * integer or is past the end of the milestones array
 */
export function getMilestoneStatus<T extends MilestoneStatusEntry>(
  milestones: readonly T[] | null | undefined,
  milestoneIndex: number,
): T {
  const list = milestones ?? [];
  if (!Number.isInteger(milestoneIndex) || milestoneIndex < 0) {
    throw new InvalidMilestoneIndexError(milestoneIndex, list.length);
  }
  if (milestoneIndex >= list.length) {
    throw new InvalidMilestoneIndexError(milestoneIndex, list.length);
  }
  return list[milestoneIndex];
}
