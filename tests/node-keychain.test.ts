import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  NodeKeychainCredentialProvider,
  KeytarBackend,
  type KeychainBackend,
} from '../src/node/keychain';

// In-memory backend for testing — no real OS keychain involved.
class MemoryBackend implements KeychainBackend {
  private store = new Map<string, string>();
  private key(service: string, account: string) { return `${service}::${account}`; }

  async get(service: string, account: string) { return this.store.get(this.key(service, account)) ?? null; }
  async set(service: string, account: string, secret: string) { this.store.set(this.key(service, account), secret); }
  async delete(service: string, account: string) { this.store.delete(this.key(service, account)); }
}

describe('NodeKeychainCredentialProvider', () => {
  let backend: MemoryBackend;
  let provider: NodeKeychainCredentialProvider;

  beforeEach(() => {
    backend = new MemoryBackend();
    provider = new NodeKeychainCredentialProvider(backend);
  });

  it('stores and loads a credential', async () => {
    await provider.store('svc', 'key', 'SXXXSECRET');
    const result = await provider.load('svc', 'key');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.secret).toBe('SXXXSECRET');
  });

  it('returns ok:false when no entry exists', async () => {
    const result = await provider.load('svc', 'missing');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('No credential found');
  });

  it('removes a credential', async () => {
    await provider.store('svc', 'key', 'SXXXSECRET');
    const removed = await provider.remove('svc', 'key');
    expect(removed.ok).toBe(true);
    const loaded = await provider.load('svc', 'key');
    expect(loaded.ok).toBe(false);
  });

  it('never includes the secret in an error message', async () => {
    const failBackend: KeychainBackend = {
      get: async () => { throw new Error('disk error'); },
      set: async () => { throw new Error('disk error'); },
      delete: async () => { throw new Error('disk error'); },
    };
    const p = new NodeKeychainCredentialProvider(failBackend);
    const loadResult = await p.load('svc', 'key');
    const storeResult = await p.store('svc', 'key', 'TOP_SECRET_VALUE');
    const removeResult = await p.remove('svc', 'key');

    expect(loadResult.ok).toBe(false);
    expect(storeResult.ok).toBe(false);
    expect(removeResult.ok).toBe(false);

    // Secret must never appear in any error string
    if (!loadResult.ok) expect(loadResult.error).not.toContain('TOP_SECRET_VALUE');
    if (!storeResult.ok) expect(storeResult.error).not.toContain('TOP_SECRET_VALUE');
    if (!removeResult.ok) expect(removeResult.error).not.toContain('TOP_SECRET_VALUE');
  });

  it('returns ok:false (not throw) when backend throws on load', async () => {
    const badBackend: KeychainBackend = {
      get: async () => { throw new Error('keychain locked'); },
      set: async () => {},
      delete: async () => {},
    };
    const p = new NodeKeychainCredentialProvider(badBackend);
    const result = await p.load('svc', 'key');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('Keychain read failed');
  });

  it('overwrites an existing credential on store', async () => {
    await provider.store('svc', 'key', 'OLD_VALUE');
    await provider.store('svc', 'key', 'NEW_VALUE');
    const result = await provider.load('svc', 'key');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.secret).toBe('NEW_VALUE');
  });
});

describe('KeytarBackend', () => {
  it('throws a helpful error when keytar is not installed', async () => {
    const backend = new KeytarBackend();
    // Monkey-patch require to simulate keytar missing
    const original = (backend as any).getKeytar.bind(backend);
    (backend as any).getKeytar = async () => {
      throw new Error('Cannot find module \'keytar\'');
    };
    await expect(backend.get('svc', 'key')).rejects.toThrow(/keytar is not installed/);
  });
});
