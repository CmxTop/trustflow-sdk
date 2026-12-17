import type { StellarAddress, EscrowId, TxHash, SDKResult } from './index';

/** A juror's decision on a dispute. */
export type VoteChoice = 'approve' | 'reject' | 'abstain';

/** A dispute a juror has been assigned to. */
export interface JurorAssignment {
  /** ID of the assigned dispute. */
  disputeId: EscrowId;
  /** Stellar address of the assigned juror. */
  jurorAddress: StellarAddress;
  /** Whether the juror has already cast a vote on this dispute. */
  voted?: boolean;
  /** UNIX ms timestamp when the dispute's voting window closes, if known. */
  votingEndsAt?: number | string;
  /** Dispute status as reported by the backend. */
  status?: string;
}

/** Parameters for {@link JurorClient.getJurorAssignments}. */
export interface GetJurorAssignmentsParams {
  /** Stellar wallet address of the juror. */
  wallet: StellarAddress;
  /**
   * When true (default), exclude disputes the juror has already voted on so
   * the result is only genuinely pending work.
   */
  excludeVoted?: boolean;
}

/** A vote cast in the open, readable directly from the ledger. */
export interface PlaintextVote {
  encrypted: false;
  choice: VoteChoice;
}

/**
 * A vote cast as ciphertext (e.g. a commit-reveal scheme), so the choice
 * stays hidden until the dispute's reveal phase. The SDK does not perform
 * encryption itself — `ciphertext` must already be base64-encoded by the
 * caller's chosen scheme before it reaches `JurorClient.vote`.
 */
export interface EncryptedVote {
  encrypted: true;
  /** Base64-encoded ciphertext of the juror's choice. */
  ciphertext: string;
}

export type VotePayload = PlaintextVote | EncryptedVote;

export interface CastVoteParams {
  /** ID of the dispute being voted on. */
  disputeId: EscrowId;
  /** Stellar address of the voting juror. */
  jurorAddress: StellarAddress;
  /** The vote itself, either plaintext or encrypted. */
  vote: VotePayload;
  /**
   * Optional pre-fetched voting-window end (UNIX ms). When omitted the SDK
   * fetches the dispute before submitting so it can reject a closed window
   * client-side.
   */
  votingEndsAt?: number | string;
}

export type GetJurorAssignmentsSDKResult = SDKResult<JurorAssignment[]>;

export interface CastVoteResult {
  txHash: TxHash;
  disputeId: EscrowId;
  jurorAddress: StellarAddress;
  encrypted: boolean;
}

export type CastVoteSDKResult = SDKResult<CastVoteResult>;

/**
 * Result of creating a vote commitment.
 *
 * Note: Commit-reveal voting only supports binary decisions (true for depositor,
 * false for beneficiary) matching the contract `hash_vote` specification.
 * It cannot represent 'abstain'. Callers needing an 'abstain' vote must cast
 * a plaintext vote instead.
 */
export interface VoteCommitment {
  /** 32-byte SHA-256 commitment hash matching contract sha256(vote_byte ++ 32_byte_salt) */
  commitment: Uint8Array;
  /** 32-byte cryptographically secure secret salt */
  salt: Uint8Array;
  /** Hex-encoded string of the 32-byte commitment hash */
  commitmentHex: string;
  /** Hex-encoded string of the 32-byte salt */
  saltHex: string;
  /** Base64-encoded commitment string, suitable for EncryptedVote.ciphertext */
  ciphertext: string;
  /** The vote choice: true if voting for depositor, false if voting for beneficiary. Note: cannot be 'abstain'. */
  voteForDepositor: boolean;
}

/**
 * Result of constructing or verifying a reveal vote payload.
 *
 * Note: Commit-reveal voting only supports binary decisions (true for depositor,
 * false for beneficiary) matching the contract `hash_vote` specification.
 * It cannot represent 'abstain'. Callers needing an 'abstain' vote must cast
 * a plaintext vote instead.
 */
export interface RevealVoteResult {
  /** The vote choice: true if voting for depositor, false if voting for beneficiary. Note: cannot be 'abstain'. */
  voteForDepositor: boolean;
  /** Numerical vote byte: 1 for depositor, 0 for beneficiary */
  voteByte: number;
  /** The 32-byte secret salt */
  salt: Uint8Array;
  /** Hex-encoded string of the 32-byte salt */
  saltHex: string;
  /** The reconstructed 32-byte commitment hash */
  commitment: Uint8Array;
  /** Hex-encoded string of the reconstructed commitment hash */
  commitmentHex: string;
}

/**
 * Parameters for revealing a previously committed vote on-chain.
 */
export interface SubmitRevealParams {
  /** ID of the dispute being revealed. */
  disputeId: EscrowId;
  /** Stellar address of the revealing juror. */
  jurorAddress: StellarAddress;
  /** The original vote choice: true for depositor, false for beneficiary. Cannot be 'abstain'. */
  voteForDepositor: boolean;
  /** The 32-byte secret salt used during commitment creation (Uint8Array or 64-char hex string). */
  salt: Uint8Array | string;
  /**
   * Original commitment hash. When set, the SDK verifies the reveal hashes
   * back to it before submission and fails with a clear error on mismatch.
   */
  commitment?: Uint8Array | string;
}

/**
 * Result of submitting a vote reveal on-chain.
 */
export interface SubmitRevealResult {
  txHash: TxHash;
  disputeId: EscrowId;
  jurorAddress: StellarAddress;
  voteForDepositor: boolean;
}

export type SubmitRevealSDKResult = SDKResult<SubmitRevealResult>;

/**
 * Configuration options for JurorClient in-memory salt caching.
 */
export interface JurorClientOptions {
  /**
   * Maximum number of salts retained before evicting the oldest entry.
   * `0` retains no salts. Must be a non-negative integer (or `Infinity` for no limit);
   * other values make the constructor throw a `VALIDATION_ERROR` TrustFlowError.
   */
  maxStoredSalts?: number;
  /** Lifetime of each stored salt in milliseconds; expired entries are evicted. */
  saltTtlMs?: number;
}
