import { TrustFlowError } from '../errors';

/** One recipient in a multi-party escrow split. */
export interface SplitRecipient {
  wallet: string;
  pct: number;
}

/** Resolved per-recipient amount after integer-division rounding. */
export interface SplitRecipientAmount {
  wallet: string;
  amount: bigint;
  pct: number;
}

/**
 * Splits `totalStroops` across recipients by integer percentage.
 *
 * Each share is `floor(total * pct / 100)`. Any leftover stroops from that
 * integer division are assigned to the recipient with the largest share (ties
 * broken by earliest input order), so the remainder does not inflate whichever
 * recipient happens to be last — which can be the smallest share.
 *
 * @param totalStroops - Escrow amount in stroops
 * @param recipients - Recipients with integer percentages summing to 100
 * @throws {TrustFlowError} `VALIDATION_ERROR` for empty input, non-integer or
 * non-positive percentages, or percentages that do not sum to 100
 */
export function splitEscrowAmount(
  totalStroops: bigint | number | string,
  recipients: readonly SplitRecipient[],
): SplitRecipientAmount[] {
  if (!Array.isArray(recipients) || recipients.length === 0) {
    throw TrustFlowError.validation('recipients', 'At least one recipient is required');
  }

  let total: bigint;
  if (typeof totalStroops === 'bigint') {
    total = totalStroops;
  } else if (typeof totalStroops === 'number') {
    if (!Number.isInteger(totalStroops) || totalStroops < 0) {
      throw TrustFlowError.validation('totalStroops', 'Must be a non-negative integer');
    }
    total = BigInt(totalStroops);
  } else {
    const trimmed = String(totalStroops).trim();
    if (!/^\d+$/.test(trimmed)) {
      throw TrustFlowError.validation('totalStroops', 'Must be a non-negative integer');
    }
    total = BigInt(trimmed);
  }

  let pctSum = 0;
  for (let i = 0; i < recipients.length; i++) {
    const pct = recipients[i].pct;
    if (!Number.isInteger(pct) || pct <= 0) {
      throw TrustFlowError.validation(
        `recipients[${i}].pct`,
        'Must be a positive integer percentage',
      );
    }
    pctSum += pct;
  }
  if (pctSum !== 100) {
    throw TrustFlowError.validation(
      'recipients',
      `Percentages must sum to 100, got ${pctSum}`,
    );
  }

  // Largest share first so the remainder lands on the biggest cut, minimizing
  // relative distortion of small recipients.
  let remainderRecipient = 0;
  for (let i = 1; i < recipients.length; i++) {
    if (recipients[i].pct > recipients[remainderRecipient].pct) {
      remainderRecipient = i;
    }
  }

  const amounts: bigint[] = [];
  let allocated = 0n;
  for (const r of recipients) {
    const share = (total * BigInt(r.pct)) / 100n;
    amounts.push(share);
    allocated += share;
  }
  const remainder = total - allocated;
  if (remainder > 0n) {
    amounts[remainderRecipient] = amounts[remainderRecipient] + remainder;
  }

  return recipients.map((r, i) => ({
    wallet: r.wallet,
    amount: amounts[i],
    pct: r.pct,
  }));
}
