# Spike: Encrypting Cached Session & Profile Data at Rest in Browser Storage

Tracking issue: [#791](https://github.com/trustflow-protocol/trustflow-sdk/issues/791).
Related: [#787](https://github.com/trustflow-protocol/trustflow-sdk/issues/787) (quota handling), [#788](https://github.com/trustflow-protocol/trustflow-sdk/issues/788) (IndexedDB schema versioning), [#789](https://github.com/trustflow-protocol/trustflow-sdk/issues/789) (storage availability detection), [#790](https://github.com/trustflow-protocol/trustflow-sdk/issues/790) (pluggable `StorageAdapter`).

## TL;DR / Recommendation

**Recommendation: Do NOT encrypt browser-cached session or profile data by default using a client-stored key. Instead, minimize what is persisted and keep sensitive credentials out of Web Storage.**

| Question | Finding |
|---|---|
| What is persisted in browser storage today? | Only `trustflow_token` (JWT), `trustflow_address` (public Stellar address), and `trustflow_expires_at` (`src/auth/session.ts`). `ProfileClient` (`src/profile/client.ts`) caches profiles **in memory only** (`SimpleCache`, 30s TTL). `AccountManager.exportState()` (`src/accounts/manager.ts`) serializes `apiKey` if an integrator passes one and manually persists the snapshot. |
| Does client-side encryption with a non-exportable WebCrypto `CryptoKey` in IndexedDB stop same-origin XSS? | **No.** Same-origin XSS runs in the same origin and can call `crypto.subtle.decrypt()` directly using the stored handle, intercept `fetch`/`XMLHttpRequest` to steal bearer tokens in transit, or read React state in memory. |
| What is the cost of default encryption? | Forces `SessionStorageAdapter` (`get`/`set`/`remove`) from synchronous to asynchronous (`Promise`), breaking synchronous `useWalletSession` initial state; adds IndexedDB availability/quota/key-eviction failure modes; and risks false security confidence. |
| Concrete actions | 1. Keep `ProfileClient` in-memory only and avoid persisting profile PII by default. 2. Never store `apiKey` in `localStorage` via `AccountManager.exportState()` without redaction/omission. 3. Keep `SessionStorageAdapter` pluggable (#790) so integrators with an external secret (OS keychain, user passphrase, or `HttpOnly` cookie backend) can opt in. |

---

## 1. Inventory: What the SDK Actually Caches Today

A full audit of `src/` shows three persistence/caching surfaces:

| Module | Backing Store | Data Stored | Sensitivity |
|---|---|---|---|
| `src/auth/session.ts` | `localStorage` (browser) / `InMemoryStorageAdapter` (Node/SSR) | `trustflow_token` (bearer JWT), `trustflow_address` (`G...` public key), `trustflow_expires_at` (UNIX ms) | **High** for `trustflow_token` (grants backend API access until expiry). Public key & expiry are public/low-sensitivity. |
| `src/profile/client.ts` | `SimpleCache<string, Profile>` (in-memory `Map`, 30s default TTL) | `Profile` objects | **Low / Transient** — never written to `localStorage` or IndexedDB by the SDK. |
| `src/accounts/manager.ts` | In-memory; optional JSON snapshot via `exportState()` / `importState()` | `id`, `address`, `label`, `roles`, `data`, and optional `apiKey` | **High if `apiKey` is present** and an integrator writes `exportState()` to `localStorage` (as shown in `README.md`). |
| `src/storage/indexeddb-cache.ts` | IndexedDB (when explicitly instantiated by consumer/client) | Versioned cache entries (`VersionedCacheEnvelope<T>`) | Depends on caller; meant for non-secret public contract/escrow read caches. |

---

## 2. Threat Model Evaluation

### Threat 1: Same-Origin XSS (Primary Threat Cited in #791)
Suppose an attacker achieves JavaScript execution on the same origin (`https://app.example.com`):
- **With plaintext `localStorage`**: Attacker reads `localStorage.getItem('trustflow_token')` and exfiltrates the JWT.
- **With AES-GCM + non-exportable WebCrypto `CryptoKey` stored in IndexedDB**:
  1. The `CryptoKey` cannot be exported as raw bytes (`extractable: false`), so the attacker cannot copy the raw key off the device.
  2. **However**, the attacker executes inside the exact same origin. They can read the `CryptoKey` handle from IndexedDB and call `crypto.subtle.decrypt(...)` directly in the victim's browser — turning the browser into a decryption oracle — or simply hook `fetch` / `axios` / `useWalletSession` to capture the plaintext JWT on the next API call.
  3. **Verdict**: Non-exportable WebCrypto keys protect against *offline disk theft* only if the attacker cannot execute JS in the origin; they provide **negligible protection against active same-origin XSS**.

### Threat 2: Shared Device / Local Disk Inspection / Browser Extensions
- **Browser extensions** with host permissions on the origin can read DOM, intercept `fetch`, and access IndexedDB/WebCrypto just like XSS.
- **Physical disk access** without OS login is already mitigated by OS full-disk encryption (FileVault, BitLocker, LUKS); a key stored next to the ciphertext in IndexedDB on the same unencrypted profile does not protect against a local attacker who can run a script or inspect the browser profile unless the key is derived from an **external secret** (such as a user-entered passphrase or hardware-backed OS keychain).

---

## 3. Cost vs. Benefit Tradeoffs

1. **Sync vs. Async API Breakage**:
   - `SessionStorageAdapter` (`get`, `set`, `remove`) and `loadSession()` / `saveSession()` are synchronous today (`src/hooks/useWalletSession.ts` initializes React state synchronously via `useState(() => loadSession(scope))`).
   - WebCrypto (`crypto.subtle.encrypt` / `decrypt`) and IndexedDB are strictly asynchronous. Making session storage async by default is a breaking API change and introduces loading-flash states on mount.
2. **Operational Fragility**:
   - If the user clears site data selectively, or IndexedDB is evicted under storage pressure (Safari ITP 7-day cap, private mode quotas), the `CryptoKey` is lost and all encrypted entries become unreadable.
   - A key stored alongside its ciphertext in browser storage gives integrators a **false sense of security** ("we encrypted tokens, so XSS is safe") when XSS still compromises the session immediately.

---

## 4. Comparable SDK & Wallet Patterns

- **Self-custody wallets (Freighter, MetaMask)**: Encrypt *signing private keys / seed phrases* at rest in `browser.storage.local` / `localStorage` because they derive the AES-GCM key from a **user-supplied password** that is never stored on disk. That model works for vaults, not for seamless session resumption without a password prompt.
- **Web dApp / Auth SDKs (Auth0 SPA, Wagmi, Supabase)**: Store short-lived session tokens in memory or `localStorage` (accepting that XSS is mitigated via CSP, Trusted Types, and strict dependency hygiene) or move refresh/session tokens into **`HttpOnly; Secure; SameSite=Strict` cookies** managed by the backend so JS can never read the token at all.

---

## 5. Actionable Recommendations

1. **Do not add default client-side encryption** with a browser-stored key to `LocalStorageAdapter` or `IndexedDBCacheAdapter`.
2. **Minimize persisted data**:
   - Keep `ProfileClient` cache in-memory only (`SimpleCache`), never persisted to `localStorage`/IndexedDB.
   - Keep session tokens short-lived (`expiresAt`) and ensure `clearAllSessions()` on disconnect purges all `trustflow_*` keys (#347).
   - Document clearly in `README.md` / `docs/API.md` that `AccountManager.exportState()` should not be persisted to `localStorage` when `apiKey` fields are populated.
3. **Support opt-in encrypted/secure adapters via #790**:
   - When `StorageAdapter` supports async adapters (`Promise<string | null> | string | null`), integrators in React Native (`react-native-keychain`) or Electron/Node (`keytar` / OS keychain) can plug in hardware- or OS-backed encrypted storage where a real trust boundary exists.
4. **Long-term backend hardening**:
   - For high-security web apps, pair the SDK with an `HttpOnly` cookie session endpoint on the TrustFlow backend so bearer tokens are never exposed to `document` / `localStorage`.
