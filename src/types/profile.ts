import type { StellarAddress } from './index';

/** Minimum trimmed length accepted by {@link ProfileClient.searchProfiles}. */
export const MIN_SEARCH_QUERY_LENGTH = 2;

/** A user's profile as stored on the TrustFlow backend. */
export interface Profile {
  /** Stellar address that owns this profile. */
  address: StellarAddress;
  /** Display name shown across the marketplace. */
  displayName?: string;
  /** Free-text biography. */
  bio?: string;
  /** URL of the profile's avatar image. */
  avatarUrl?: string;
  /** ISO 8601 timestamp of the last update. */
  updatedAt?: string;
}

/**
 * Fields accepted when updating a profile. All fields are optional partial
 * updates: omitting a field leaves it unchanged. An empty `displayName` is
 * rejected (the backend treats it as "no change" on update but forbids it on
 * create, so it is never a meaningful clear).
 */
export interface UpdateProfileParams {
  displayName?: string;
  bio?: string;
  avatarUrl?: string;
}

/** A single entry returned by the profile search endpoint. */
export interface ProfileSearchResult {
  address: StellarAddress;
  displayName?: string;
  avatarUrl?: string;
  /** Relevance score assigned by the backend. */
  score?: number;
}

/** Options accepted by {@link ProfileClient.searchProfiles}. */
export interface SearchProfilesParams {
  /**
   * Free-text search query. Will be URL-encoded before being sent.
   * Must be at least {@link MIN_SEARCH_QUERY_LENGTH} characters after trimming.
   */
  q: string;
  /** Maximum number of results to return (backend default applies when omitted). */
  limit?: number;
  /** Zero-based page offset (backend default applies when omitted). */
  offset?: number;
}

/** Result of {@link ProfileClient.getReputationBreakdown}. */
export interface ReputationBreakdown {
  /** Overall reputation score on the backend-defined scale. */
  overall?: number;
  /** Per-category reputation scores keyed by category name. */
  categories?: Record<string, number>;
  /** ISO 8601 timestamp the breakdown was computed at. */
  computedAt?: string;
}

/** Options accepted by {@link ProfileClient.uploadAvatar}. */
export interface UploadAvatarOptions {
  /**
   * Maximum width/height in pixels. Larger images are downscaled client-side
   * before upload. Defaults to 512.
   */
  maxDimension?: number;
  /** Encode quality (0–1) used when compressing. Defaults to 0.85. */
  quality?: number;
  /** Filename forwarded to the upload endpoint when known. */
  filename?: string;
  /** Abort signal for cancelling the upload request. */
  abortSignal?: AbortSignal;
}

/** Result of {@link ProfileClient.uploadAvatar}. */
export interface UploadedAvatar {
  /** URL of the stored avatar image. */
  avatarUrl: string;
}
