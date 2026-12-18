import { IndexedDBCacheAdapter } from '../src/storage/indexeddb-cache';
import { TrustFlowError } from '../src/errors';
import { logger } from '../src/utils/logger';

interface EscrowRecordV1 {
  id: string;
  amount: string;
}

interface EscrowRecordV2 {
  id: string;
  amount: string;
  asset: string;
}

interface EscrowRecordV3 {
  id: string;
  amount: string;
  asset: string;
  schemaTag: 'v3';
}

function isEscrowV2(val: unknown): val is EscrowRecordV2 {
  if (!val || typeof val !== 'object') return false;
  const r = val as Record<string, unknown>;
  return typeof r.id === 'string' && typeof r.amount === 'string' && typeof r.asset === 'string';
}

/**
 * Minimal deterministic in-memory IDBFactory double supporting open,
 * objectStore creation, get/put/delete/clear, and injected error modes.
 */
function createMockIndexedDB(options?: {
  failOpen?: boolean;
  failRead?: boolean;
  failWrite?: boolean;
  failDelete?: boolean;
}): {
  factory: IDBFactory;
  rawStores: Map<string, Map<string, unknown>>;
  closedCount: () => number;
} {
  const databases = new Map<string, Map<string, Map<string, unknown>>>();
  let closes = 0;

  function makeRequest<R>(executor: (req: any) => void): IDBRequest<R> {
    const req: any = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
    };
    queueMicrotask(() => executor(req));
    return req as IDBRequest<R>;
  }

  const factory = {
    open(name: string) {
      const req: any = {
        result: undefined,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        if (options?.failOpen) {
          req.error = new Error('IDB open failed');
          req.onerror?.();
          return;
        }
        let stores = databases.get(name);
        const needsUpgrade = !stores;
        if (!stores) {
          stores = new Map();
          databases.set(name, stores);
        }
        const db: any = {
          objectStoreNames: {
            contains: (storeName: string) => stores!.has(storeName),
          },
          createObjectStore: (storeName: string) => {
            if (!stores!.has(storeName)) stores!.set(storeName, new Map());
            return {};
          },
          close: () => {
            closes++;
          },
          transaction: (storeName: string) => ({
            objectStore: () => {
              const map = stores!.get(storeName)!;
              return {
                get: (key: string) =>
                  makeRequest((r) => {
                    if (options?.failRead) {
                      r.error = new Error('IDB read failed');
                      r.onerror?.();
                      return;
                    }
                    r.result = map.get(key);
                    r.onsuccess?.();
                  }),
                put: (value: { key: string }) =>
                  makeRequest((r) => {
                    if (options?.failWrite) {
                      r.error = new Error('IDB write failed');
                      r.onerror?.();
                      return;
                    }
                    map.set(value.key, value);
                    r.result = value.key;
                    r.onsuccess?.();
                  }),
                delete: (key: string) =>
                  makeRequest((r) => {
                    if (options?.failDelete) {
                      r.error = new Error('IDB delete failed');
                      r.onerror?.();
                      return;
                    }
                    map.delete(key);
                    r.result = undefined;
                    r.onsuccess?.();
                  }),
                clear: () =>
                  makeRequest((r) => {
                    map.clear();
                    r.result = undefined;
                    r.onsuccess?.();
                  }),
              };
            },
          }),
        };
        req.result = db;
        if (needsUpgrade) {
          req.onupgradeneeded?.();
        }
        req.onsuccess?.();
      });
      return req;
    },
  } as unknown as IDBFactory;

  return {
    factory,
    rawStores: {
      get: (storeName: string) => {
        for (const dbStores of databases.values()) {
          if (dbStores.has(storeName)) return dbStores.get(storeName);
        }
        return undefined;
      },
    } as unknown as Map<string, Map<string, unknown>>,
    closedCount: () => closes,
  };
}

describe('IndexedDBCacheAdapter schema versioning (#788)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('validates schemaVersion >= 1 integer in constructor', () => {
    expect(() => new IndexedDBCacheAdapter({ schemaVersion: 0 })).toThrow(TrustFlowError);
    expect(() => new IndexedDBCacheAdapter({ schemaVersion: 1.5 })).toThrow(TrustFlowError);
    expect(() => new IndexedDBCacheAdapter({ schemaVersion: -1 })).toThrow(TrustFlowError);
  });

  it('returns undefined and no-ops safely in SSR when indexedDB is absent', async () => {
    const adapter = new IndexedDBCacheAdapter<EscrowRecordV2>({ schemaVersion: 2 });
    expect(adapter.isAvailable()).toBe(false);
    await expect(adapter.set('e1', { id: 'e1', amount: '10', asset: 'XLM' })).resolves.toBeUndefined();
    await expect(adapter.get('e1')).resolves.toBeUndefined();
    await expect(adapter.delete('e1')).resolves.toBeUndefined();
    await expect(adapter.clear()).resolves.toBeUndefined();
    await expect(adapter.close()).resolves.toBeUndefined();
  });

  it('resolves globalThis.indexedDB safely when present or throwing SecurityError', async () => {
    const desc = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    try {
      Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true,
        get() {
          throw new DOMException('indexedDB disabled', 'SecurityError');
        },
      });
      const throwingAdapter = new IndexedDBCacheAdapter<EscrowRecordV2>({ schemaVersion: 2 });
      expect(throwingAdapter.isAvailable()).toBe(false);

      const mock = createMockIndexedDB();
      Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true,
        value: mock.factory,
      });
      const globalAdapter = new IndexedDBCacheAdapter<EscrowRecordV2>({ schemaVersion: 2 });
      expect(globalAdapter.isAvailable()).toBe(true);
      await globalAdapter.set('g1', { id: 'g1', amount: '1', asset: 'XLM' });
      expect(await globalAdapter.get('g1')).toEqual({ id: 'g1', amount: '1', asset: 'XLM' });
    } finally {
      if (desc) {
        Object.defineProperty(globalThis, 'indexedDB', desc);
      } else {
        delete (globalThis as Record<string, unknown>).indexedDB;
      }
    }
  });

  it('stores and reads schema-versioned entries and handles delete/clear/close', async () => {
    const mock = createMockIndexedDB();
    const adapter = new IndexedDBCacheAdapter<EscrowRecordV2>({
      schemaVersion: 2,
      indexedDB: mock.factory,
      validate: isEscrowV2,
    });

    expect(adapter.isAvailable()).toBe(true);
    expect(await adapter.get('missing')).toBeUndefined();

    await adapter.set('escrow-1', { id: 'escrow-1', amount: '500', asset: 'USDC' });
    expect(await adapter.get('escrow-1')).toEqual({ id: 'escrow-1', amount: '500', asset: 'USDC' });

    await adapter.delete('escrow-1');
    expect(await adapter.get('escrow-1')).toBeUndefined();

    await adapter.set('escrow-2', { id: 'escrow-2', amount: '100', asset: 'XLM' });
    await adapter.clear();
    expect(await adapter.get('escrow-2')).toBeUndefined();

    await adapter.close();
    expect(mock.closedCount()).toBe(1);
  });

  it('safely discards incompatible older-version entries when no migration is provided (instead of throwing)', async () => {
    const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const mock = createMockIndexedDB();

    const v1Cache = new IndexedDBCacheAdapter<EscrowRecordV1>({
      schemaVersion: 1,
      indexedDB: mock.factory,
    });
    await v1Cache.set('escrow-1', { id: 'escrow-1', amount: '100' });

    const v2Cache = new IndexedDBCacheAdapter<EscrowRecordV2>({
      schemaVersion: 2,
      indexedDB: mock.factory,
      validate: isEscrowV2,
    });

    const result = await v2Cache.get('escrow-1');
    expect(result).toBeUndefined();
    expect(warnSpy).toHaveBeenCalled();
    // Entry was evicted from the store
    expect(mock.rawStores.get('entries')?.has('escrow-1')).toBe(false);
  });

  it('runs sequential schema migrations (v1 -> v2 -> v3) and persists upgraded envelope', async () => {
    const mock = createMockIndexedDB();
    const v1Cache = new IndexedDBCacheAdapter<EscrowRecordV1>({
      schemaVersion: 1,
      indexedDB: mock.factory,
    });
    await v1Cache.set('escrow-1', { id: 'escrow-1', amount: '250' }, 60_000);

    const v3Cache = new IndexedDBCacheAdapter<EscrowRecordV3>({
      schemaVersion: 3,
      indexedDB: mock.factory,
      migrations: {
        2: (old: unknown) => ({ ...(old as EscrowRecordV1), asset: 'XLM' }),
        3: (old: unknown) => ({ ...(old as EscrowRecordV2), schemaTag: 'v3' as const }),
      },
      validate: (val): val is EscrowRecordV3 =>
        isEscrowV2(val) && (val as EscrowRecordV3).schemaTag === 'v3',
    });

    const migrated = await v3Cache.get('escrow-1');
    expect(migrated).toEqual({
      id: 'escrow-1',
      amount: '250',
      asset: 'XLM',
      schemaTag: 'v3',
    });

    // Persisted envelope is now tagged with schemaVersion 3
    const stored = mock.rawStores.get('entries')?.get('escrow-1') as { schemaVersion: number };
    expect(stored.schemaVersion).toBe(3);
  });

  it('evicts unversioned legacy records, future schema versions, throwing migrators, and invalid shapes', async () => {
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const mock = createMockIndexedDB();

    // Seed an entry first so the store is initialized
    const v2Cache = new IndexedDBCacheAdapter<EscrowRecordV2>({
      schemaVersion: 2,
      indexedDB: mock.factory,
      migrations: {
        2: (old: unknown) => {
          if ((old as { fail?: boolean })?.fail) {
            throw new Error('migration boom');
          }
          return { ...(old as Record<string, unknown>), asset: 'XLM' };
        },
      },
      validate: isEscrowV2,
    });
    await v2Cache.set('init', { id: 'init', amount: '1', asset: 'XLM' });
    const rawMap = mock.rawStores.get('entries')!;

    // 1. Legacy unversioned record
    rawMap.set('legacy', { key: 'legacy', id: 'legacy', amount: '10' });
    expect(await v2Cache.get('legacy')).toBeUndefined();
    expect(rawMap.has('legacy')).toBe(false);

    // 2. Future schema version (v99)
    rawMap.set('future', { schemaVersion: 99, key: 'future', value: { id: 'f' }, updatedAt: Date.now() });
    expect(await v2Cache.get('future')).toBeUndefined();
    expect(rawMap.has('future')).toBe(false);

    // 3. Throwing migration
    rawMap.set('bad-mig', { schemaVersion: 1, key: 'bad-mig', value: { fail: true }, updatedAt: Date.now() });
    expect(await v2Cache.get('bad-mig')).toBeUndefined();
    expect(rawMap.has('bad-mig')).toBe(false);

    // 4. Current version failing validate()
    rawMap.set('corrupt-shape', { schemaVersion: 2, key: 'corrupt-shape', value: { id: 123 }, updatedAt: Date.now() });
    expect(await v2Cache.get('corrupt-shape')).toBeUndefined();
    expect(rawMap.has('corrupt-shape')).toBe(false);
  });

  it('evicts expired entries and handles non-positive TTL on set', async () => {
    const mock = createMockIndexedDB();
    const adapter = new IndexedDBCacheAdapter<EscrowRecordV2>({
      schemaVersion: 2,
      indexedDB: mock.factory,
    });

    await adapter.set('expired', { id: 'expired', amount: '10', asset: 'XLM' }, 10);
    const rawMap = mock.rawStores.get('entries')!;
    (rawMap.get('expired') as { expiresAt: number }).expiresAt = Date.now() - 1000;

    expect(await adapter.get('expired')).toBeUndefined();
    expect(rawMap.has('expired')).toBe(false);

    await adapter.set('e-zero', { id: 'e-zero', amount: '10', asset: 'XLM' });
    await adapter.set('e-zero', { id: 'e-zero', amount: '10', asset: 'XLM' }, 0);
    expect(await adapter.get('e-zero')).toBeUndefined();
  });

  it('handles IndexedDB open/read/write/delete errors gracefully on get()', async () => {
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const failOpenMock = createMockIndexedDB({ failOpen: true });
    const openFailAdapter = new IndexedDBCacheAdapter<EscrowRecordV2>({
      schemaVersion: 2,
      indexedDB: failOpenMock.factory,
    });
    await expect(openFailAdapter.get('k')).resolves.toBeUndefined();

    const failReadMock = createMockIndexedDB({ failRead: true });
    const readFailAdapter = new IndexedDBCacheAdapter<EscrowRecordV2>({
      schemaVersion: 2,
      indexedDB: failReadMock.factory,
    });
    await expect(readFailAdapter.get('k')).resolves.toBeUndefined();
  });

  it('returns migrated value even when background write-back or eviction fails', async () => {
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    let blockWrites = false;
    const mock = createMockIndexedDB();
    const baseOpen = mock.factory.open.bind(mock.factory);
    const wrappedFactory = {
      open(name: string) {
        const req: any = baseOpen(name);
        const origOnSuccess = req.onsuccess;
        queueMicrotask(() => {
          // Hook transaction put/delete if blockWrites is true
          if (req.result) {
            const origTx = req.result.transaction.bind(req.result);
            req.result.transaction = (storeName: string) => {
              const tx = origTx(storeName);
              const origObjStore = tx.objectStore.bind(tx);
              tx.objectStore = () => {
                const store = origObjStore();
                const origPut = store.put.bind(store);
                const origDelete = store.delete.bind(store);
                store.put = (v: any) => {
                  if (blockWrites) {
                    const r: any = { error: new Error('write blocked'), onsuccess: null, onerror: null };
                    queueMicrotask(() => r.onerror?.());
                    return r;
                  }
                  return origPut(v);
                };
                store.delete = (k: string) => {
                  if (blockWrites) {
                    const r: any = { error: new Error('delete blocked'), onsuccess: null, onerror: null };
                    queueMicrotask(() => r.onerror?.());
                    return r;
                  }
                  return origDelete(k);
                };
                return store;
              };
              return tx;
            };
          }
          origOnSuccess?.();
        });
        return req;
      },
    } as unknown as IDBFactory;

    const v1 = new IndexedDBCacheAdapter<EscrowRecordV1>({
      schemaVersion: 1,
      indexedDB: wrappedFactory,
    });
    await v1.set('k1', { id: 'k1', amount: '10' });

    blockWrites = true;
    const v2 = new IndexedDBCacheAdapter<EscrowRecordV2>({
      schemaVersion: 2,
      indexedDB: wrappedFactory,
      migrations: {
        2: (old: unknown) => ({ ...(old as EscrowRecordV1), asset: 'XLM' }),
      },
    });
    await expect(v2.get('k1')).resolves.toEqual({ id: 'k1', amount: '10', asset: 'XLM' });

    // Also verify safeEvict swallows delete error on invalid entry
    const v2Strict = new IndexedDBCacheAdapter<EscrowRecordV2>({
      schemaVersion: 2,
      indexedDB: wrappedFactory,
    });
    await expect(v2Strict.get('k1')).resolves.toBeUndefined();
  });
});
