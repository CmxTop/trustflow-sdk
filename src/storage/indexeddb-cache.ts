import { TrustFlowError } from '../errors';
import { logger } from '../utils/logger';

/** Envelope persisted for every entry in {@link IndexedDBCacheAdapter}. */
export interface VersionedCacheEnvelope<T> {
  /** Schema version under which `value` was written. */
  schemaVersion: number;
  /** Cache key. */
  key: string;
  /** Cached payload. */
  value: T;
  /** UNIX ms timestamp when the entry was written or migrated. */
  updatedAt: number;
  /** Optional UNIX ms expiration timestamp. */
  expiresAt?: number;
}

/** Migrates a cached payload from `targetVersion - 1` to `targetVersion`. */
export type CacheSchemaMigrator = (previousValue: unknown) => unknown;

/** Runtime type guard validating that a deserialized payload matches `T`. */
export type CacheValueValidator<T> = (value: unknown) => value is T;

/** Configuration options for {@link IndexedDBCacheAdapter}. */
export interface IndexedDBCacheAdapterOptions<T> {
  /** Current schema version for cached payloads (positive integer). */
  schemaVersion: number;
  /** IndexedDB database name (default: `'trustflow_cache'`). */
  dbName?: string;
  /** IndexedDB object store name (default: `'entries'`). */
  storeName?: string;
  /** IndexedDB structural database version (default: `1`). */
  dbVersion?: number;
  /** Optional default TTL in milliseconds. */
  defaultTtlMs?: number;
  /**
   * Optional per-version migrators keyed by **target** schema version.
   * For example, `{ 2: (v1) => ({ ...v1, role: 'member' }) }` upgrades v1 entries to v2.
   */
  migrations?: Record<number, CacheSchemaMigrator>;
  /**
   * Optional runtime shape guard applied on read (and after migration).
   * Entries failing validation are safely evicted and `undefined` is returned.
   */
  validate?: CacheValueValidator<T>;
  /** Optional `IDBFactory` override for testing or custom runtimes. */
  indexedDB?: IDBFactory;
}

const DEFAULT_DB_NAME = 'trustflow_cache';
const DEFAULT_STORE_NAME = 'entries';
const DEFAULT_DB_VERSION = 1;

function resolveIndexedDB(explicit?: IDBFactory): IDBFactory | undefined {
  if (explicit) return explicit;
  try {
    const idb = (globalThis as unknown as { indexedDB?: unknown }).indexedDB;
    if (idb && typeof (idb as IDBFactory).open === 'function') {
      return idb as IDBFactory;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function isEnvelope(raw: unknown): raw is VersionedCacheEnvelope<unknown> {
  if (!raw || typeof raw !== 'object') return false;
  const candidate = raw as Record<string, unknown>;
  return (
    typeof candidate.schemaVersion === 'number' &&
    Number.isInteger(candidate.schemaVersion) &&
    candidate.schemaVersion >= 1 &&
    'value' in candidate
  );
}

/**
 * Schema-versioned IndexedDB cache adapter (#788).
 *
 * Tags every cached entry with `schemaVersion` so SDK upgrades that change
 * stored record shapes can migrate compatible entries sequentially or safely
 * evict incompatible/legacy entries without throwing on read.
 */
export class IndexedDBCacheAdapter<T> {
  private readonly schemaVersion: number;
  private readonly dbName: string;
  private readonly storeName: string;
  private readonly dbVersion: number;
  private readonly defaultTtlMs?: number;
  private readonly migrations: Record<number, CacheSchemaMigrator>;
  private readonly validate?: CacheValueValidator<T>;
  private readonly explicitIdb?: IDBFactory;
  private dbPromise: Promise<IDBDatabase> | undefined;

  constructor(options: IndexedDBCacheAdapterOptions<T>) {
    if (
      typeof options.schemaVersion !== 'number' ||
      !Number.isInteger(options.schemaVersion) ||
      options.schemaVersion < 1
    ) {
      throw TrustFlowError.validation('schemaVersion', 'must be a positive integer (>= 1)');
    }
    this.schemaVersion = options.schemaVersion;
    this.dbName = options.dbName ?? DEFAULT_DB_NAME;
    this.storeName = options.storeName ?? DEFAULT_STORE_NAME;
    this.dbVersion = options.dbVersion ?? DEFAULT_DB_VERSION;
    this.defaultTtlMs = options.defaultTtlMs;
    this.migrations = options.migrations ?? {};
    this.validate = options.validate;
    this.explicitIdb = options.indexedDB;
  }

  /** Returns `true` when `indexedDB` is accessible in the current runtime. */
  isAvailable(): boolean {
    return resolveIndexedDB(this.explicitIdb) !== undefined;
  }

  private openDatabase(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;

    const idb = resolveIndexedDB(this.explicitIdb);
    if (!idb) {
      return Promise.reject(
        new TrustFlowError(
          'IndexedDB is not available in this environment',
          'UNSUPPORTED_ENVIRONMENT',
        ),
      );
    }

    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = idb.open(this.dbName, this.dbVersion);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(this.storeName)) {
          db.createObjectStore(this.storeName, { keyPath: 'key' });
        }
      };
      request.onsuccess = () => {
        resolve(request.result);
      };
      request.onerror = () => {
        this.dbPromise = undefined;
        reject(request.error ?? new Error('Failed to open IndexedDB cache'));
      };
    });

    return this.dbPromise;
  }

  private async runStoreRequest<R>(
    mode: IDBTransactionMode,
    op: (store: IDBObjectStore) => IDBRequest<R>,
  ): Promise<R> {
    const db = await this.openDatabase();
    return new Promise<R>((resolve, reject) => {
      const tx = db.transaction(this.storeName, mode);
      const store = tx.objectStore(this.storeName);
      const request = op(store);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
    });
  }

  /**
   * Reads a cached entry, migrating older schema versions when sequential
   * migrators are configured, or safely evicting incompatible/corrupted/expired
   * entries and returning `undefined`.
   */
  async get(key: string): Promise<T | undefined> {
    if (!this.isAvailable()) return undefined;

    let raw: unknown;
    try {
      raw = await this.runStoreRequest('readonly', (store) => store.get(key));
    } catch (error) {
      logger.warn('IndexedDB cache read failed; treating as cache miss', {
        key,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }

    if (raw === undefined || raw === null) {
      return undefined;
    }

    if (!isEnvelope(raw)) {
      logger.warn('Evicting unversioned or malformed IndexedDB cache entry', { key });
      await this.safeEvict(key);
      return undefined;
    }

    if (typeof raw.expiresAt === 'number' && raw.expiresAt <= Date.now()) {
      await this.safeEvict(key);
      return undefined;
    }

    if (raw.schemaVersion > this.schemaVersion) {
      logger.warn('Evicting IndexedDB cache entry from newer schema version', {
        key,
        entryVersion: raw.schemaVersion,
        expectedVersion: this.schemaVersion,
      });
      await this.safeEvict(key);
      return undefined;
    }

    let value: unknown = raw.value;
    if (raw.schemaVersion < this.schemaVersion) {
      for (let nextVer = raw.schemaVersion + 1; nextVer <= this.schemaVersion; nextVer++) {
        const migrator = this.migrations[nextVer];
        if (typeof migrator !== 'function') {
          logger.warn('Evicting stale IndexedDB cache entry with no migration path', {
            key,
            entryVersion: raw.schemaVersion,
            expectedVersion: this.schemaVersion,
          });
          await this.safeEvict(key);
          return undefined;
        }
        try {
          value = migrator(value);
        } catch (error) {
          logger.warn('Evicting IndexedDB cache entry after migration failure', {
            key,
            fromVersion: raw.schemaVersion,
            toVersion: nextVer,
            error: error instanceof Error ? error.message : String(error),
          });
          await this.safeEvict(key);
          return undefined;
        }
      }
    }

    if (this.validate && !this.validate(value)) {
      logger.warn('Evicting IndexedDB cache entry failing shape validation', {
        key,
        schemaVersion: this.schemaVersion,
      });
      await this.safeEvict(key);
      return undefined;
    }

    if (raw.schemaVersion < this.schemaVersion) {
      const remainingTtlMs =
        typeof raw.expiresAt === 'number' ? Math.max(1, raw.expiresAt - Date.now()) : undefined;
      try {
        await this.writeEnvelope(key, value as T, remainingTtlMs);
      } catch {
        // Return migrated value even if background write-back fails.
      }
    }

    return value as T;
  }

  private async writeEnvelope(key: string, value: T, ttlMs?: number): Promise<void> {
    const effectiveTtl = ttlMs ?? this.defaultTtlMs;
    if (effectiveTtl !== undefined && effectiveTtl <= 0) {
      await this.delete(key);
      return;
    }
    const now = Date.now();
    const envelope: VersionedCacheEnvelope<T> = {
      schemaVersion: this.schemaVersion,
      key,
      value,
      updatedAt: now,
      ...(effectiveTtl !== undefined ? { expiresAt: now + effectiveTtl } : {}),
    };
    await this.runStoreRequest('readwrite', (store) => store.put(envelope));
  }

  /** Stores `value` tagged with the current `schemaVersion`. */
  async set(key: string, value: T, ttlMs?: number): Promise<void> {
    if (!this.isAvailable()) return;
    await this.writeEnvelope(key, value, ttlMs);
  }

  /** Removes a single entry from the cache store. */
  async delete(key: string): Promise<void> {
    if (!this.isAvailable()) return;
    await this.runStoreRequest('readwrite', (store) => store.delete(key));
  }

  /** Clears all entries from the cache store. */
  async clear(): Promise<void> {
    if (!this.isAvailable()) return;
    await this.runStoreRequest('readwrite', (store) => store.clear());
  }

  /** Closes the underlying IndexedDB database connection, if open. */
  async close(): Promise<void> {
    if (!this.dbPromise) return;
    try {
      const db = await this.dbPromise;
      db.close();
    } finally {
      this.dbPromise = undefined;
    }
  }

  private async safeEvict(key: string): Promise<void> {
    try {
      await this.delete(key);
    } catch {
      // Ignore eviction errors so corrupted reads never throw.
    }
  }
}
