import { TrustFlowError } from '../errors';
import { logger } from '../utils/logger';

const TOKEN_KEY = 'trustflow_token';
const ADDRESS_KEY = 'trustflow_address';
const EXPIRES_AT_KEY = 'trustflow_expires_at';

/** Default client-side token lifetime, used only when the backend doesn't supply one. */
const DEFAULT_SESSION_TTL_MS = 15 * 60_000;

/**
 * Narrows a stored key to one account, so two signed-in accounts in the same
 * browser never overwrite each other's token. Returns the legacy unscoped key
 * when `scope` is omitted, which is what keeps single-account sessions written
 * by earlier SDK versions readable.
 */
function scopedKey(key: string, scope?: string): string {
  return scope ? `${key}:${scope}` : key;
}

export interface SessionStorageAdapter {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
  /**
   * Optional capability check so adapters can report whether their backing store
   * is usable in the current runtime (e.g. SSR, restricted iframes, private mode).
   */
  isAvailable?(): boolean;
}

/** Public alias for {@link SessionStorageAdapter}. */
export type StorageAdapter = SessionStorageAdapter;

const STORAGE_PROBE_KEY = '__trustflow_storage_probe__';

/**
 * Lazily resolves a Web Storage global inside a try/catch so importing or
 * calling into session helpers never throws in SSR, Node 22+ (where the
 * `localStorage` getter throws without `--localstorage-file`), or sandboxed
 * iframes that deny storage access with `SecurityError`.
 */
function resolveBrowserStorage(kind: 'localStorage' | 'sessionStorage'): Storage | undefined {
  try {
    const store = (globalThis as unknown as Record<string, unknown>)[kind];
    if (
      store &&
      typeof (store as Storage).getItem === 'function' &&
      typeof (store as Storage).setItem === 'function' &&
      typeof (store as Storage).removeItem === 'function'
    ) {
      return store as Storage;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Strategy for handling browser `QuotaExceededError` in {@link LocalStorageAdapter}.
 * - `'throw'` (default): throws {@link TrustFlowError} (`STORAGE_QUOTA_EXCEEDED`) with the original error as `cause`.
 * - `'memory-fallback'`: logs a warning via `logger.warn` and stores values in a process-lifetime in-memory map.
 */
export type QuotaExceededStrategy = 'throw' | 'memory-fallback';

/** Configuration options for {@link LocalStorageAdapter}. */
export interface LocalStorageAdapterOptions {
  /** How `set()` handles `QuotaExceededError` (default: `'throw'`). */
  onQuotaExceeded?: QuotaExceededStrategy;
}

/**
 * Returns `true` when `error` represents a browser Web Storage quota exhaustion
 * (`QuotaExceededError` / `code === 22`, or Firefox `NS_ERROR_DOM_QUOTA_REACHED` / `code === 1014`).
 */
export function isQuotaExceededError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { name?: unknown; code?: unknown };
  return (
    candidate.name === 'QuotaExceededError' ||
    candidate.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    candidate.code === 22 ||
    candidate.code === 1014
  );
}

/** Browser `localStorage` adapter with lazy global lookup, availability probing, and quota handling. */
export class LocalStorageAdapter implements SessionStorageAdapter {
  private readonly onQuotaExceeded: QuotaExceededStrategy;
  private memoryFallback: InMemoryStorageAdapter | undefined;

  constructor(options: LocalStorageAdapterOptions = {}) {
    this.onQuotaExceeded = options.onQuotaExceeded ?? 'throw';
  }

  isAvailable(): boolean {
    const store = resolveBrowserStorage('localStorage');
    if (!store) return false;
    try {
      store.setItem(STORAGE_PROBE_KEY, '1');
      const ok = store.getItem(STORAGE_PROBE_KEY) === '1';
      store.removeItem(STORAGE_PROBE_KEY);
      return ok;
    } catch (error) {
      // Storage exists but is full: report available so writes surface
      // STORAGE_QUOTA_EXCEEDED (or trigger memory-fallback) instead of silently
      // bypassing LocalStorageAdapter.
      return isQuotaExceededError(error);
    }
  }

  get(key: string): string | null {
    const fallbackValue = this.memoryFallback?.get(key);
    if (fallbackValue !== undefined && fallbackValue !== null) {
      return fallbackValue;
    }
    const store = resolveBrowserStorage('localStorage');
    return store ? store.getItem(key) : null;
  }

  set(key: string, value: string): void {
    const store = resolveBrowserStorage('localStorage');
    if (!store) return;
    try {
      store.setItem(key, value);
      this.memoryFallback?.remove(key);
    } catch (error) {
      if (isQuotaExceededError(error)) {
        if (this.onQuotaExceeded === 'memory-fallback') {
          logger.warn('localStorage quota exceeded; falling back to in-memory session storage', {
            key,
          });
          (this.memoryFallback ??= new InMemoryStorageAdapter()).set(key, value);
          return;
        }
        throw TrustFlowError.storageQuotaExceeded(key, error);
      }
      throw error;
    }
  }

  remove(key: string): void {
    this.memoryFallback?.remove(key);
    const store = resolveBrowserStorage('localStorage');
    if (!store) return;
    store.removeItem(key);
  }
}

/**
 * Process-lifetime fallback for Node/CLI/backend/SSR usage.
 *
 * This does NOT survive process restarts. Integrators that need durability
 * (long-running servers, CLIs invoked repeatedly) should call
 * `configureSessionStorage()` with their own adapter (file-backed, Redis,
 * keytar, etc.) — that dependency choice belongs to the integrator, not the SDK.
 */
export class InMemoryStorageAdapter implements SessionStorageAdapter {
  private readonly store = new Map<string, string>();
  isAvailable(): boolean {
    return true;
  }
  get(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  set(key: string, value: string): void {
    this.store.set(key, value);
  }
  remove(key: string): void {
    this.store.delete(key);
  }
}

/**
 * Checks whether `adapter` (or the default browser `LocalStorageAdapter` when
 * omitted) is usable in the current runtime without throwing.
 */
export function isStorageAvailable(adapter?: SessionStorageAdapter): boolean {
  if (adapter) {
    if (typeof adapter.isAvailable === 'function') {
      try {
        return Boolean(adapter.isAvailable());
      } catch {
        return false;
      }
    }
    return true;
  }
  return new LocalStorageAdapter().isAvailable();
}

// Falls back to the in-memory adapter for the lifetime of the process the first
// time it's needed; resolved lazily (not at module load) so environment detection
// reflects the actual environment at call time, not at import time.
let inMemoryFallback: SessionStorageAdapter | undefined;
let override: SessionStorageAdapter | undefined;
let defaultBrowserAdapter: LocalStorageAdapter | undefined;

function getStorage(): SessionStorageAdapter {
  if (override) {
    if (typeof override.isAvailable !== 'function' || isStorageAvailable(override)) {
      return override;
    }
    return (inMemoryFallback ??= new InMemoryStorageAdapter());
  }
  const browser = (defaultBrowserAdapter ??= new LocalStorageAdapter());
  if (browser.isAvailable()) {
    return browser;
  }
  return (inMemoryFallback ??= new InMemoryStorageAdapter());
}

/**
 * Overrides the storage backend used for session persistence.
 * Intended for Node/CLI/backend integrators who need durability across
 * process restarts, and for tests.
 */
export function configureSessionStorage(adapter: SessionStorageAdapter): void {
  override = adapter;
}

/** Resets the storage backend to the environment default (browser localStorage or in-memory). */
export function resetSessionStorage(): void {
  override = undefined;
  inMemoryFallback = undefined;
  defaultBrowserAdapter = undefined;
}

export interface Session {
  token: string;
  address: string;
  /**
   * UNIX ms timestamp after which the token should be treated as stale.
   *
   * Best-effort only: the backend's `/auth/verify` response does not
   * currently return a token TTL, so unless a caller passes `expiresAt`
   * explicitly to `saveSession`, this is a conservative client-side guess
   * (`DEFAULT_SESSION_TTL_MS`), not a guarantee of the token's real
   * server-side lifetime. Do not rely on it for security-sensitive
   * decisions — always be prepared to handle a `401` from the backend even
   * when `isSessionExpired()` reports `false`. Tracked in
   * https://github.com/trustflow-protocol/trustflow-sdk/issues/82.
   */
  expiresAt: number;
}

/**
 * Persists a session token.
 *
 * Pass `scope` (an account id, in practice `client.accounts.active.id`) to keep
 * concurrent sign-ins isolated: a scoped token lives under
 * `trustflow_token:<scope>` and never collides with another account's, nor with
 * the unscoped key a single-account app writes.
 *
 * @param expiresAt - UNIX ms timestamp when the token expires. Defaults to
 *   `DEFAULT_SESSION_TTL_MS` from now when omitted, since the backend does
 *   not currently return a token TTL — see the `expiresAt` caveat on
 *   {@link Session} and docs/spikes/issue-79-retry-session-multisig.md.
 * @param scope - Optional account scope; omit for the legacy single-session key.
 */
export function saveSession(
  token: string,
  address: string,
  expiresAt?: number,
  scope?: string,
): void {
  const storage = getStorage();
  const tokenKey = scopedKey(TOKEN_KEY, scope);
  const addressKey = scopedKey(ADDRESS_KEY, scope);
  const expiresAtKey = scopedKey(EXPIRES_AT_KEY, scope);

  const prevToken = storage.get(tokenKey);
  const prevAddress = storage.get(addressKey);
  const prevExpiresAt = storage.get(expiresAtKey);

  try {
    storage.set(tokenKey, token);
    storage.set(addressKey, address);
    storage.set(expiresAtKey, String(expiresAt ?? Date.now() + DEFAULT_SESSION_TTL_MS));
  } catch (error) {
    // Best-effort rollback so a partial write (e.g. quota exceeded on the 2nd
    // or 3rd key) never leaves a torn session behind.
    const rollback: Array<[string, string | null]> = [
      [tokenKey, prevToken],
      [addressKey, prevAddress],
      [expiresAtKey, prevExpiresAt],
    ];
    for (const [key, prev] of rollback) {
      try {
        if (prev === null) {
          storage.remove(key);
        } else {
          storage.set(key, prev);
        }
      } catch {
        // Ignore rollback failure so the original error surfaces.
      }
    }
    throw error;
  }
}

/** Reads the session for `scope`, or the unscoped single-account session. */
export function loadSession(scope?: string): Session | null {
  const storage = getStorage();
  const token = storage.get(scopedKey(TOKEN_KEY, scope));
  const address = storage.get(scopedKey(ADDRESS_KEY, scope));
  if (!token || !address) {
    return null;
  }
  const expiresAtRaw = storage.get(scopedKey(EXPIRES_AT_KEY, scope));
  // Backward compatibility: a session written before expiry tracking existed
  // (or by an older version of this SDK) has no `EXPIRES_AT_KEY` entry at
  // all — `storage.get` returns `null`, not a malformed string. Treat that
  // as unknown-but-fine and default to a fresh TTL from now, so upgrading
  // doesn't retroactively expire sessions that predate this field.
  // A *malformed* value (non-null, but not parseable — corrupted storage,
  // hand-edited), by contrast, is treated as already expired rather than
  // silently valid forever (see isSessionExpired()).
  const expiresAt =
    expiresAtRaw === null ? Date.now() + DEFAULT_SESSION_TTL_MS : Number(expiresAtRaw);
  return { token, address, expiresAt: Number.isFinite(expiresAt) ? expiresAt : 0 };
}

/** Clears the session for `scope`, or the unscoped single-account session. */
export function clearSession(scope?: string): void {
  const storage = getStorage();
  storage.remove(scopedKey(TOKEN_KEY, scope));
  storage.remove(scopedKey(ADDRESS_KEY, scope));
  storage.remove(scopedKey(EXPIRES_AT_KEY, scope));
}

/**
 * Purges every session artifact the SDK may have persisted.
 *
 * Clears the unscoped token/address/expiry trio through the active storage
 * adapter, then sweeps **every** `trustflow_`-prefixed key out of
 * `localStorage` and `sessionStorage`. The sweep covers account-scoped
 * sessions (`trustflow_token:<scope>` and friends) plus any legacy keys an
 * earlier SDK version wrote (refresh tokens, challenge nonces), so no cached
 * JWT, refresh token, or nonce can outlive the connection it belonged to.
 *
 * This is what `useWallet().disconnect()` calls (#347): after disconnect,
 * reconnecting requires a fresh signing challenge instead of silently
 * reusing a stored token.
 *
 * Note on custom backends: a storage adapter installed through
 * {@link configureSessionStorage} is always cleared of the three base keys,
 * but adapters that expose no key enumeration cannot be swept for
 * scope-suffixed entries — clear those explicitly in your adapter's own
 * teardown if you use scoped sessions with one.
 */
export function clearAllSessions(): void {
  const storage = getStorage();
  storage.remove(TOKEN_KEY);
  storage.remove(ADDRESS_KEY);
  storage.remove(EXPIRES_AT_KEY);

  const browserStores: Array<Storage | undefined> = [
    resolveBrowserStorage('localStorage'),
    resolveBrowserStorage('sessionStorage'),
  ];
  for (const store of browserStores) {
    if (store === undefined) continue;
    try {
      const staleKeys: string[] = [];
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (key !== null && key.startsWith('trustflow_')) {
          staleKeys.push(key);
        }
      }
      for (const key of staleKeys) {
        store.removeItem(key);
      }
    } catch {
      // Restricted browser contexts can deny storage enumeration.
    }
  }
}

/** True when the stored session is missing or past its `expiresAt`. */
export function isSessionExpired(session: Session | null = loadSession()): boolean {
  if (!session) {
    return true;
  }
  return Date.now() >= session.expiresAt;
}
