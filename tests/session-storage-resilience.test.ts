import {
  InMemoryStorageAdapter,
  LocalStorageAdapter,
  clearAllSessions,
  clearSession,
  configureSessionStorage,
  isQuotaExceededError,
  isStorageAvailable,
  loadSession,
  resetSessionStorage,
  saveSession,
  type StorageAdapter,
} from '../src/auth/session';
import { TrustFlowError } from '../src/errors';
import { logger } from '../src/utils/logger';
import { detectFeatures } from '../src/utils/environment';

describe('Storage availability detection and SSR safety (#789)', () => {
  const originalLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const originalSessionStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');

  afterEach(() => {
    resetSessionStorage();
    if (originalLocalStorageDesc) {
      Object.defineProperty(globalThis, 'localStorage', originalLocalStorageDesc);
    } else {
      delete (globalThis as Record<string, unknown>).localStorage;
    }
    if (originalSessionStorageDesc) {
      Object.defineProperty(globalThis, 'sessionStorage', originalSessionStorageDesc);
    } else {
      delete (globalThis as Record<string, unknown>).sessionStorage;
    }
  });

  it('reports false in SSR/Node when localStorage is absent and never throws', () => {
    delete (globalThis as Record<string, unknown>).localStorage;
    expect(isStorageAvailable()).toBe(false);
    expect(new LocalStorageAdapter().isAvailable()).toBe(false);
    expect(new InMemoryStorageAdapter().isAvailable()).toBe(true);
  });

  it('handles throwing localStorage/sessionStorage getters (Node 22+ / sandboxed iframe SecurityError)', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('localStorage is disabled', 'SecurityError');
      },
    });
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      get() {
        throw new DOMException('sessionStorage is disabled', 'SecurityError');
      },
    });

    expect(isStorageAvailable()).toBe(false);
    expect(() => saveSession('ssr-tok', 'GSSR')).not.toThrow();
    expect(loadSession()?.token).toBe('ssr-tok');
    expect(() => clearAllSessions()).not.toThrow();
    expect(loadSession()).toBeNull();

    const env = detectFeatures();
    const lsFeature = env.features.find((f) => f.name === 'localstorage');
    expect(lsFeature?.supported).toBe(false);
    expect(lsFeature?.reason).toContain('SecurityError');
  });

  it('treats broken/non-writable localStorage as unavailable and falls back to memory', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: () => null,
        setItem: () => {
          throw new DOMException('Access denied', 'SecurityError');
        },
        removeItem: () => {},
      },
    });

    expect(isStorageAvailable()).toBe(false);
    saveSession('fallback-tok', 'GFALLBACK');
    expect(loadSession()?.token).toBe('fallback-tok');
  });

  it('cleans up its availability probe key and returns true when localStorage works', () => {
    const backing: Record<string, string> = {};
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => backing[k] ?? null,
        setItem: (k: string, v: string) => {
          backing[k] = v;
        },
        removeItem: (k: string) => {
          delete backing[k];
        },
      },
    });

    expect(isStorageAvailable()).toBe(true);
    expect(Object.keys(backing)).toEqual([]);
  });

  it('checks custom StorageAdapter.isAvailable() and falls back to memory when unavailable', () => {
    const unavailableAdapter: StorageAdapter = {
      isAvailable: () => false,
      get: () => {
        throw new Error('should not be called');
      },
      set: () => {
        throw new Error('should not be called');
      },
      remove: () => {
        throw new Error('should not be called');
      },
    };
    const throwingIsAvailableAdapter: StorageAdapter = {
      isAvailable: () => {
        throw new Error('probe failed');
      },
      get: () => null,
      set: () => {},
      remove: () => {},
    };
    const implicitAdapter: StorageAdapter = {
      get: () => null,
      set: () => {},
      remove: () => {},
    };

    expect(isStorageAvailable(unavailableAdapter)).toBe(false);
    expect(isStorageAvailable(throwingIsAvailableAdapter)).toBe(false);
    expect(isStorageAvailable(implicitAdapter)).toBe(true);

    configureSessionStorage(unavailableAdapter);
    saveSession('mem-tok', 'GMEM');
    expect(loadSession()?.token).toBe('mem-tok');
    clearSession();
    expect(loadSession()).toBeNull();
  });

  it('handles LocalStorageAdapter no-op get/set/remove when localStorage is absent', () => {
    delete (globalThis as Record<string, unknown>).localStorage;
    const adapter = new LocalStorageAdapter();
    expect(adapter.get('k')).toBeNull();
    expect(() => adapter.set('k', 'v')).not.toThrow();
    expect(() => adapter.remove('k')).not.toThrow();
  });

  it('handles SecurityError during clearAllSessions enumeration', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        get length() {
          throw new DOMException('enumeration blocked', 'SecurityError');
        },
        key: () => null,
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      },
    });

    expect(() => clearAllSessions()).not.toThrow();
  });
});

describe('LocalStorageAdapter QuotaExceededError handling (#787)', () => {
  const originalLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

  afterEach(() => {
    resetSessionStorage();
    jest.restoreAllMocks();
    if (originalLocalStorageDesc) {
      Object.defineProperty(globalThis, 'localStorage', originalLocalStorageDesc);
    } else {
      delete (globalThis as Record<string, unknown>).localStorage;
    }
  });

  it('recognizes standard, numeric code, and Firefox quota error shapes', () => {
    expect(isQuotaExceededError(new DOMException('Quota exceeded', 'QuotaExceededError'))).toBe(
      true,
    );
    expect(isQuotaExceededError({ name: 'NS_ERROR_DOM_QUOTA_REACHED' })).toBe(true);
    expect(isQuotaExceededError({ code: 22 })).toBe(true);
    expect(isQuotaExceededError({ code: 1014 })).toBe(true);
    expect(isQuotaExceededError(new Error('other'))).toBe(false);
    expect(isQuotaExceededError(null)).toBe(false);
  });

  it('surfaces TrustFlowError(STORAGE_QUOTA_EXCEEDED) with original cause instead of failing silently', () => {
    const quotaErr = new DOMException('Quota exceeded', 'QuotaExceededError');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: () => null,
        setItem: () => {
          throw quotaErr;
        },
        removeItem: () => {},
      },
    });

    expect(isStorageAvailable()).toBe(true);
    let caught: unknown;
    try {
      saveSession('tok-quota', 'GQUOTA');
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(TrustFlowError);
    expect((caught as TrustFlowError).code).toBe('STORAGE_QUOTA_EXCEEDED');
    expect((caught as TrustFlowError).cause).toBe(quotaErr);
    expect(TrustFlowError.storageQuotaExceeded().code).toBe('STORAGE_QUOTA_EXCEEDED');
  });

  it('rethrows non-quota errors unchanged from LocalStorageAdapter.set', () => {
    const otherErr = new Error('unexpected disk error');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: () => null,
        setItem: () => {
          throw otherErr;
        },
        removeItem: () => {},
      },
    });

    const adapter = new LocalStorageAdapter();
    expect(() => adapter.set('trustflow_token', 'tok')).toThrow(otherErr);
  });

  it('rolls back partial writes in saveSession when a subsequent key hits quota', () => {
    const backing: Record<string, string> = {
      trustflow_token: 'old-tok',
      trustflow_address: 'GOLD',
      trustflow_expires_at: '9999999999999',
    };
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => backing[k] ?? null,
        setItem: (k: string, v: string) => {
          if (k === 'trustflow_address' && v === 'GNEW') {
            throw new DOMException('Quota exceeded', 'QuotaExceededError');
          }
          backing[k] = v;
        },
        removeItem: (k: string) => {
          delete backing[k];
        },
      },
    });

    expect(() => saveSession('new-tok', 'GNEW', 12345)).toThrow(TrustFlowError);
    expect(backing['trustflow_token']).toBe('old-tok');
    expect(backing['trustflow_address']).toBe('GOLD');
    expect(backing['trustflow_expires_at']).toBe('9999999999999');
  });

  it('cleans up newly written keys when no prior session existed and rollback hits an error', () => {
    const backing: Record<string, string> = {};
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => backing[k] ?? null,
        setItem: (k: string, v: string) => {
          if (k === 'trustflow_expires_at') {
            throw new DOMException('Quota exceeded', 'QuotaExceededError');
          }
          backing[k] = v;
        },
        removeItem: (k: string) => {
          if (k === 'trustflow_address') {
            throw new Error('remove failed');
          }
          delete backing[k];
        },
      },
    });

    expect(() => saveSession('new-tok', 'GNEW', 12345)).toThrow(TrustFlowError);
    expect(backing['trustflow_token']).toBeUndefined();
  });

  it('supports opt-in memory-fallback strategy with a structured warning', () => {
    const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const backing: Record<string, string> = {};
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => backing[k] ?? null,
        setItem: (k: string, v: string) => {
          if (k !== '__trustflow_storage_probe__') {
            throw new DOMException('Quota exceeded', 'QuotaExceededError');
          }
          backing[k] = v;
        },
        removeItem: (k: string) => {
          delete backing[k];
        },
      },
    });

    const adapter = new LocalStorageAdapter({ onQuotaExceeded: 'memory-fallback' });
    configureSessionStorage(adapter);

    saveSession('mem-fallback-tok', 'GFB', Date.now() + 60_000);
    expect(warnSpy).toHaveBeenCalled();
    expect(loadSession()?.token).toBe('mem-fallback-tok');
    expect(loadSession()?.address).toBe('GFB');

    clearSession();
    expect(loadSession()).toBeNull();
  });
});
