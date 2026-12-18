import type { SDKResult } from '../types/index';
import type {
  Profile,
  UpdateProfileParams,
  ProfileSearchResult,
  SearchProfilesParams,
  ReputationBreakdown,
  UploadAvatarOptions,
  UploadedAvatar,
} from '../types/profile';
import { MIN_SEARCH_QUERY_LENGTH } from '../types/profile';
import type { ContractConfig } from '../types/contract';
import { isValidStellarAddress } from '../utils/validation';
import { createApiHttpClient, toApiErrorMessage } from '../utils/http';
import type { ApiRetryConfig } from '../utils/http';
import type { HttpInterceptors } from '../utils/interceptors';
import { TrustFlowError } from '../errors';
import { isValidCid } from '../storage/cid';
import { SimpleCache } from '../utils/cache';

function isValidUrlOrIpfs(url: string): boolean {
  if (!url || typeof url !== 'string') return false;
  if (url.startsWith('ipfs://')) {
    const [cid, ...rest] = url.slice('ipfs://'.length).split(/[/?#]/);
    return isValidCid(cid) && !rest.some((part) => part === '..' || part.includes('\\'));
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Default profile cache lifetime (30 seconds). */
const DEFAULT_PROFILE_CACHE_TTL_MS = 30_000;

/** Default max avatar edge length (px) before client-side downscale. */
const DEFAULT_AVATAR_MAX_DIMENSION = 512;
/** Default encode quality used when compressing avatars. */
const DEFAULT_AVATAR_QUALITY = 0.85;
/** Hard cap on avatar upload size after compression (5 MiB). */
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

function isHttp404(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const status = (error as { response?: { status?: number } }).response?.status;
  return status === 404;
}

/**
 * Downscale + re-encode an image to at most `maxDimension` on its longest edge.
 *
 * Uses `createImageBitmap` + `OffscreenCanvas` when the runtime provides them
 * (browsers, workerd). Otherwise the original bytes are returned unchanged so
 * Node callers that pre-resize client-side still work.
 */
async function compressAvatarImage(
  input: Blob,
  maxDimension: number,
  quality: number,
): Promise<Blob> {
  const g = globalThis as {
    createImageBitmap?: (source: Blob) => Promise<{ width: number; height: number; close?: () => void }>;
    OffscreenCanvas?: new (width: number, height: number) => {
      getContext(type: '2d'): {
        drawImage(
          image: unknown,
          dx: number,
          dy: number,
          dw: number,
          dh: number,
        ): void;
      } | null;
      convertToBlob(options?: { type?: string; quality?: number }): Promise<Blob>;
    };
  };
  if (typeof g.createImageBitmap !== 'function' || typeof g.OffscreenCanvas !== 'function') {
    return input;
  }

  const bitmap = await g.createImageBitmap(input);
  try {
    const longest = Math.max(bitmap.width, bitmap.height);
    if (longest <= 0) return input;
    const scale = Math.min(1, maxDimension / longest);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new g.OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return input;
    ctx.drawImage(bitmap, 0, 0, width, height);
    return await canvas.convertToBlob({ type: 'image/jpeg', quality });
  } finally {
    bitmap.close?.();
  }
}

export interface ProfileClientOptions {
  /** Per-request timeout (ms) applied to backend profile calls. */
  timeoutMs?: number;
  /**
   * Retry budget for backend calls. Defaults to 3 retries with a 250ms base
   * delay and a 2s cap.
   *
   * Only transient failures are retried, and only for idempotent methods:
   * `getProfile` (`GET`) is retried, `updateProfile` (`PUT`, which is
   * idempotent) is retried, and neither is retried on `4xx`.
   */
  retry?: ApiRetryConfig;
  /** Request/response interceptor hooks applied to profile API calls. */
  interceptors?: HttpInterceptors;
  /**
   * TTL for the in-memory profile cache used by `getProfile` (ms).
   * Set to `0` to disable caching entirely. Defaults to 30 000 ms.
   */
  profileCacheTtlMs?: number;
}

/**
 * Type-safe Axios wrapper for the TrustFlow backend's `/profiles` endpoints.
 *
 * **Retry behaviour:** `getProfile` is a `GET` and `updateProfile` a `PUT`, both
 * idempotent, so `429`, `5xx` and transport errors are retried with capped,
 * jittered backoff (honouring `Retry-After`), while `4xx` fails immediately.
 *
 * @example
 * ```typescript
 * const profiles = new ProfileClient({ apiBaseUrl: 'https://api.trustflow.dev', apiKey: token });
 * const result = await profiles.getProfile(wallet.publicKey);
 * if (result.ok) console.log(result.data.displayName);
 * ```
 */
export class ProfileClient {
  private readonly http;
  private readonly apiUrl: string;
  private readonly token: string;
  private readonly profileCache: SimpleCache<string, Profile>;

  constructor(config: ContractConfig, options?: ProfileClientOptions);
  /** @deprecated Pass a ContractConfig object instead. */
  constructor(apiUrl: string, token: string, options?: ProfileClientOptions);
  constructor(
    configOrUrl: ContractConfig | string,
    tokenOrOptions: string | ProfileClientOptions = {},
    legacyOptions: ProfileClientOptions = {},
  ) {
    const config = typeof configOrUrl === 'string' ? undefined : configOrUrl;
    this.apiUrl = config ? (config.apiBaseUrl ?? '') : String(configOrUrl ?? '');
    this.token = config
      ? (config.apiKey ?? '')
      : typeof tokenOrOptions === 'string'
        ? tokenOrOptions
        : '';
    const options = typeof tokenOrOptions === 'string' ? legacyOptions : tokenOrOptions;

    if (!this.apiUrl || !this.apiUrl.trim()) {
      throw new TrustFlowError('apiUrl is required and cannot be empty', 'INVALID_CONFIG');
    }
    if (!this.token || !this.token.trim()) {
      throw new TrustFlowError('token is required and cannot be empty', 'INVALID_CONFIG');
    }

    this.http = createApiHttpClient({
      baseURL: this.apiUrl,
      timeoutMs: options.timeoutMs ?? (config?.timeoutMs),
      retry: options.retry,
      interceptors: options.interceptors ?? config?.interceptors,
      additionalHeaders: {
        Authorization: `Bearer ${this.token}`,
      },
    });

    const cacheTtl = options.profileCacheTtlMs ?? DEFAULT_PROFILE_CACHE_TTL_MS;
    this.profileCache = new SimpleCache<string, Profile>(cacheTtl);
  }

  /**
   * Fetches a user's profile from the backend API.
   *
   * Results are cached for `profileCacheTtlMs` (default 30 s). The cache is
   * updated synchronously by a successful `updateProfile` call, so a
   * `getProfile` immediately following `updateProfile` reflects the new data
   * without an extra network round-trip.
   *
   * Retries transient backend failures (network error, timeout, `429`, `5xx`)
   * with capped, jittered backoff before returning an error.
   */
  async getProfile(address: string): Promise<SDKResult<Profile>> {
    if (!isValidStellarAddress(address)) {
      return { ok: false, error: `Invalid Stellar address for "address": ${address}` };
    }

    const cached = this.profileCache.get(address);
    if (cached !== undefined) {
      return { ok: true, data: cached };
    }

    try {
      const response = await this.http.get<Profile>(`/profiles/${address}`);
      this.profileCache.set(address, response.data);
      return { ok: true, data: response.data };
    } catch (e) {
      return { ok: false, error: toApiErrorMessage(e) };
    }
  }

  /**
   * Searches profiles by a free-text query.
   *
   * Queries shorter than {@link MIN_SEARCH_QUERY_LENGTH} characters (after
   * trimming) are rejected client-side so every consumer shares one minimum
   * length instead of reimplementing it at each call site.
   *
   * The query string is encoded with `URLSearchParams` before being appended to
   * the request URL, so characters such as `&`, `#`, `+`, `'`, and non-ASCII
   * code points are safely transmitted without corrupting the query string.
   *
   * @example
   * ```typescript
   * // A query containing special characters works correctly.
   * const result = await profiles.searchProfiles({ q: "O'Brien & co" });
   * ```
   */
  async searchProfiles(
    params: SearchProfilesParams,
  ): Promise<SDKResult<ProfileSearchResult[]>> {
    const q = typeof params.q === 'string' ? params.q.trim() : '';
    if (q.length < MIN_SEARCH_QUERY_LENGTH) {
      return {
        ok: false,
        error: `searchProfiles: "q" must be at least ${MIN_SEARCH_QUERY_LENGTH} characters`,
      };
    }
    try {
      const qs = new URLSearchParams({ q: params.q });
      if (params.limit !== undefined) qs.set('limit', String(params.limit));
      if (params.offset !== undefined) qs.set('offset', String(params.offset));
      const response = await this.http.get<ProfileSearchResult[]>(
        `/profiles/search?${qs.toString()}`,
      );
      return { ok: true, data: response.data };
    } catch (e) {
      return { ok: false, error: toApiErrorMessage(e) };
    }
  }

  /**
   * Fetches the reputation breakdown for a profile.
   *
   * The breakdown endpoint is newer than some backend deployments. A `404`
   * from this known-versioned path is reported as a clear backend-version
   * mismatch rather than a generic network failure.
   */
  async getReputationBreakdown(address: string): Promise<SDKResult<ReputationBreakdown>> {
    if (!isValidStellarAddress(address)) {
      return { ok: false, error: `Invalid Stellar address for "address": ${address}` };
    }
    try {
      const response = await this.http.get<ReputationBreakdown>(
        `/profiles/${address}/reputation/breakdown`,
      );
      return { ok: true, data: response.data };
    } catch (e) {
      if (isHttp404(e)) {
        return {
          ok: false,
          error:
            'getReputationBreakdown requires a newer backend version: this deployment does not expose the reputation-breakdown endpoint (404 Not Found)',
        };
      }
      return { ok: false, error: toApiErrorMessage(e) };
    }
  }

  /**
   * Uploads an avatar image after client-side resize/compression.
   *
   * Images are downscaled to `maxDimension` (default 512) on their longest
   * edge and re-encoded when the runtime exposes `createImageBitmap` and
   * `OffscreenCanvas`. Runtimes without that pipeline send the original bytes
   * (still capped at 5 MiB).
   */
  async uploadAvatar(
    address: string,
    file: Blob | Uint8Array | ArrayBuffer,
    options: UploadAvatarOptions = {},
  ): Promise<SDKResult<UploadedAvatar>> {
    if (!isValidStellarAddress(address)) {
      return { ok: false, error: `Invalid Stellar address for "address": ${address}` };
    }
    if (!file) {
      return { ok: false, error: 'uploadAvatar: "file" must be a non-empty image' };
    }
    const sourceBytes =
      typeof Blob !== 'undefined' && file instanceof Blob
        ? file.size
        : file instanceof ArrayBuffer
          ? file.byteLength
          : (file as Uint8Array).byteLength;
    if (!sourceBytes) {
      return { ok: false, error: 'uploadAvatar: "file" must be a non-empty image' };
    }

    const maxDimension = options.maxDimension ?? DEFAULT_AVATAR_MAX_DIMENSION;
    const quality = options.quality ?? DEFAULT_AVATAR_QUALITY;
    const source =
      typeof Blob !== 'undefined' && file instanceof Blob
        ? file
        : new Blob([
            file instanceof ArrayBuffer ? new Uint8Array(file) : (file as Uint8Array),
          ]);

    let processed: Blob;
    try {
      processed = await compressAvatarImage(source, maxDimension, quality);
    } catch {
      // Decode/encode failure: fall back to the original bytes.
      processed = source;
    }

    if (processed.size > MAX_AVATAR_BYTES) {
      return {
        ok: false,
        error: `uploadAvatar: image exceeds the ${MAX_AVATAR_BYTES}-byte limit after compression`,
      };
    }

    try {
      const form = new FormData();
      const filename =
        options.filename ||
        (typeof File !== 'undefined' && source instanceof File ? source.name : 'avatar');
      form.append('file', processed, filename);
      const response = await this.http.post<{ avatarUrl?: string; url?: string }>(
        `/profiles/${address}/avatar`,
        form,
        { signal: options.abortSignal },
      );
      const avatarUrl = response.data?.avatarUrl ?? response.data?.url;
      if (!avatarUrl || typeof avatarUrl !== 'string') {
        return {
          ok: false,
          error: 'uploadAvatar: backend response did not include an avatar URL',
        };
      }
      return { ok: true, data: { avatarUrl } };
    } catch (e) {
      return { ok: false, error: toApiErrorMessage(e) };
    }
  }

  /**
   * Updates a user's profile via the backend API.
   *
   * Omitting a field leaves it unchanged. An empty-string `displayName` is
   * rejected: the backend would treat it as "no change" on update (a silent
   * no-op) while forbidding it on create, so it is never a valid clear.
   *
   * `PUT` is idempotent, so transient backend failures (network error, timeout,
   * `429`, `5xx`) are retried with capped, jittered backoff before returning an
   * error. `4xx` fails immediately.
   */
  async updateProfile(address: string, params: UpdateProfileParams): Promise<SDKResult<Profile>> {
    if (!isValidStellarAddress(address)) {
      return { ok: false, error: `Invalid Stellar address for "address": ${address}` };
    }
    if (params.displayName !== undefined) {
      if (typeof params.displayName !== 'string' || params.displayName.length > 100) {
        return {
          ok: false,
          error: 'displayName must be a string with a maximum of 100 characters',
        };
      }
      if (params.displayName.length === 0) {
        return {
          ok: false,
          error:
            'displayName must be a non-empty string (omit the field to leave it unchanged; the backend treats an empty string as no change)',
        };
      }
    }
    if (params.bio !== undefined) {
      if (typeof params.bio !== 'string' || params.bio.length > 500) {
        return { ok: false, error: 'bio must be a string with a maximum of 500 characters' };
      }
    }
    if (params.avatarUrl !== undefined) {
      if (typeof params.avatarUrl !== 'string' || !isValidUrlOrIpfs(params.avatarUrl)) {
        return { ok: false, error: 'avatarUrl must be a valid HTTP, HTTPS, or IPFS URL' };
      }
    }
    try {
      const response = await this.http.put<Profile>(`/profiles/${address}`, params);
      // Update the cache with the fresh profile returned by the backend so a
      // subsequent getProfile() call returns the new data without a network
      // round-trip (fixes the stale-cache window described in issue #750).
      this.profileCache.set(address, response.data);
      return { ok: true, data: response.data };
    } catch (e) {
      return { ok: false, error: toApiErrorMessage(e) };
    }
  }
}
