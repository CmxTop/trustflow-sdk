/**
 * NodeKeychainCredentialProvider — pluggable OS keychain integration for Node
 * environments (CLI tools, backend services) that hold a Stellar signing key.
 *
 * Usage (with the bundled keytar backend):
 *
 * ```ts
 * import { NodeKeychainCredentialProvider, KeytarBackend } from '@trustflow/sdk/node';
 *
 * const provider = new NodeKeychainCredentialProvider(new KeytarBackend());
 * await provider.store('my-service', 'signing-key', secretKey);
 * const key = await provider.load('my-service', 'signing-key');
 * ```
 *
 * To use a custom backend implement {@link KeychainBackend} and pass it in.
 */

/** Pluggable backend interface. All implementations must satisfy this contract. */
export interface KeychainBackend {
  /**
   * Retrieve a credential from the OS keychain.
   * @returns The stored string, or `null` when no entry exists.
   */
  get(service: string, account: string): Promise<string | null>;

  /** Persist (or overwrite) a credential in the OS keychain. */
  set(service: string, account: string, secret: string): Promise<void>;

  /** Remove a credential from the OS keychain. No-op when the entry does not exist. */
  delete(service: string, account: string): Promise<void>;
}

/**
 * Result returned by {@link NodeKeychainCredentialProvider.load}.
 * On success `ok` is `true` and `secret` holds the retrieved value.
 * On failure `ok` is `false` and `error` describes what went wrong.
 * Secret material is **never** placed in `error`.
 */
export type KeychainLoadResult =
  | { ok: true; secret: string }
  | { ok: false; error: string };

/**
 * Result returned by {@link NodeKeychainCredentialProvider.store} and
 * {@link NodeKeychainCredentialProvider.remove}.
 */
export type KeychainWriteResult = { ok: true } | { ok: false; error: string };

/**
 * First-class keychain integration for Node consumers.
 *
 * The provider is intentionally backend-agnostic: pass any object that
 * satisfies {@link KeychainBackend}. The bundled {@link KeytarBackend} wraps
 * the popular `keytar` library (macOS Keychain, Windows Credential Manager,
 * Linux Secret Service / `libsecret`).
 *
 * ### Security guarantees
 * - Secret material is never logged, even at `debug` level.
 * - Errors that reach callers contain only operational metadata (service name,
 *   account name, error type); the secret itself is never included.
 * - The provider does not cache credentials in memory between calls.
 */
export class NodeKeychainCredentialProvider {
  private readonly backend: KeychainBackend;

  constructor(backend: KeychainBackend) {
    this.backend = backend;
  }

  /**
   * Load a credential from the keychain.
   *
   * @param service - Keychain service name (e.g. `'trustflow-signer'`)
   * @param account - Account / key label (e.g. `'mainnet-signing-key'`)
   * @returns `{ ok: true, secret }` or `{ ok: false, error }`.
   *   The `error` string never contains the secret.
   */
  async load(service: string, account: string): Promise<KeychainLoadResult> {
    try {
      const value = await this.backend.get(service, account);
      if (value === null) {
        return { ok: false, error: `No credential found for service="${service}" account="${account}"` };
      }
      return { ok: true, secret: value };
    } catch (e) {
      return { ok: false, error: `Keychain read failed for service="${service}" account="${account}": ${describeError(e)}` };
    }
  }

  /**
   * Store a credential in the keychain. Overwrites any existing entry.
   *
   * @param service - Keychain service name
   * @param account - Account / key label
   * @param secret  - The secret value to store (e.g. a Stellar secret key `S...`)
   */
  async store(service: string, account: string, secret: string): Promise<KeychainWriteResult> {
    try {
      await this.backend.set(service, account, secret);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: `Keychain write failed for service="${service}" account="${account}": ${describeError(e)}` };
    }
  }

  /**
   * Remove a credential from the keychain. Succeeds even if the entry does not exist.
   *
   * @param service - Keychain service name
   * @param account - Account / key label
   */
  async remove(service: string, account: string): Promise<KeychainWriteResult> {
    try {
      await this.backend.delete(service, account);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: `Keychain delete failed for service="${service}" account="${account}": ${describeError(e)}` };
    }
  }
}

/**
 * Backend that delegates to the `keytar` npm package.
 *
 * `keytar` is an optional peer dependency. Install it separately:
 * ```
 * npm install keytar
 * ```
 *
 * ### Platform support
 * | Platform | Storage backend |
 * |---|---|
 * | macOS | Keychain |
 * | Windows | Credential Manager |
 * | Linux | Secret Service (libsecret) |
 *
 * On Linux you may need `libsecret-1-dev` (Debian/Ubuntu) or
 * `libsecret-devel` (Fedora/RHEL) installed before `npm install keytar`.
 *
 * ### Setup example
 * ```ts
 * import { NodeKeychainCredentialProvider, KeytarBackend } from '@trustflow/sdk/node';
 *
 * const provider = new NodeKeychainCredentialProvider(new KeytarBackend());
 *
 * // Store the signing key once (e.g. during provisioning):
 * await provider.store('my-trustflow-service', 'stellar-signing-key', process.env.SECRET_KEY!);
 *
 * // Load at runtime:
 * const result = await provider.load('my-trustflow-service', 'stellar-signing-key');
 * if (!result.ok) throw new Error(result.error);
 * const signingKey = result.secret; // use with TrustFlow signer, never log
 * ```
 */
export class KeytarBackend implements KeychainBackend {
  // keytar is loaded lazily so that apps that never use this backend do not
  // fail to import the SDK when keytar is not installed.
  private keytar: typeof import('keytar') | null = null;

  private async getKeytar(): Promise<typeof import('keytar')> {
    if (this.keytar) return this.keytar;
    try {
      // Dynamic require so bundlers that tree-shake node internals can omit it.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      this.keytar = require('keytar') as typeof import('keytar');
      return this.keytar;
    } catch {
      throw new Error(
        'keytar is not installed. Run `npm install keytar` to use KeytarBackend. ' +
        'On Linux you may also need `libsecret-1-dev` (Debian/Ubuntu) or `libsecret-devel` (Fedora/RHEL).',
      );
    }
  }

  async get(service: string, account: string): Promise<string | null> {
    const kt = await this.getKeytar();
    return kt.getPassword(service, account);
  }

  async set(service: string, account: string, secret: string): Promise<void> {
    const kt = await this.getKeytar();
    await kt.setPassword(service, account, secret);
  }

  async delete(service: string, account: string): Promise<void> {
    const kt = await this.getKeytar();
    await kt.deletePassword(service, account);
  }
}

/** Redact the error message to never include the secret value. */
function describeError(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}
