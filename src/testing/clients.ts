import type { Horizon, rpc, xdr } from '@stellar/stellar-sdk';
import { AccountManager } from '../accounts/manager';
import type { AccountContext, AccountOptions, AddAccountInput } from '../accounts/types';
import type { Session } from '../auth/session';
import type { TrustFlowClient, GetBalanceOptions } from '../client';
import {
  DEFAULT_API_VERSION,
  HORIZON_URLS,
  NETWORK_PASSPHRASES,
  SDK_VERSION,
  SOROBAN_RPC_URLS,
} from '../constants';
import type { SorobanContractClient } from '../contract/bindings';
import type { GetGigsOptions, TrustFlowEscrowClient } from '../escrow/client';
import { TrustFlowError } from '../errors';
import {
  createVoteCommitment as buildVoteCommitment,
  revealVote as buildRevealVote,
  type JurorClient,
} from '../juror/client';
import { NETWORK_CONFIGS } from '../stellar/network';
import type { AccountInfo, AccountSummary } from '../stellar/account';
import { IPFSStorage } from '../storage';
import type { Network } from '../types';
import type { EscrowParams, EscrowState, GetGigsParams, GigsPage, SDKResult } from '../types/index';
import type {
  CastVoteParams,
  CastVoteResult,
  RevealVoteResult,
  SubmitRevealParams,
  SubmitRevealResult,
  VoteCommitment,
} from '../types/juror';
import type { EnvironmentReport } from '../utils/environment';
import type { ApiRetryConfig } from '../utils/http';
import { SDKLogger } from '../utils/logger';
import { buildMockEscrowState, createMockHorizonServer, createMockSorobanServer } from './index';

const DEFAULT_CONTRACT_ID = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4';
const DEFAULT_PUBLIC_KEY = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const DEFAULT_TX_HASH = 'a'.repeat(64);

/**
 * Extracts the public structural surface (properties, getters, and methods) of a
 * class type `T`, omitting `private` and `protected` members so plain mock
 * objects can be type-checked directly against the real class.
 *
 * @typeParam T - Class or instance type whose public API should be mirrored
 */
export type PublicInterface<T> = { [K in keyof T]: T[K] };

/**
 * Type-safe mock shape matching every public property and method of
 * {@link TrustFlowClient}. Any signature change on `TrustFlowClient` causes a
 * compile-time error in `createMockTrustFlowClient`.
 */
export type MockTrustFlowClient = PublicInterface<TrustFlowClient>;

/**
 * Type-safe mock shape matching every public method of
 * {@link TrustFlowEscrowClient}. Any signature change on `TrustFlowEscrowClient`
 * causes a compile-time error in `createMockEscrowClient`.
 */
export type MockEscrowClient = PublicInterface<TrustFlowEscrowClient>;

/**
 * Type-safe mock shape matching every public method of {@link JurorClient}. Any
 * signature change on `JurorClient` causes a compile-time error in
 * `createMockJurorClient`.
 */
export type MockJurorClient = PublicInterface<JurorClient>;

function applyOverrides<T extends object>(base: T, overrides?: Partial<T>): T {
  if (!overrides) return base;
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) {
      Object.defineProperty(base, key, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
  }
  return base;
}

/**
 * Creates a deterministic, framework-agnostic mock of {@link TrustFlowClient}
 * backed by in-memory state and offline mock Horizon/Soroban servers.
 *
 * Works identically in Jest, Vitest, Node's built-in test runner, or any other
 * test harness — pass spies (e.g. `jest.fn()` or `vi.fn()`) via `overrides`
 * whenever you need call assertions or custom responses.
 *
 * @param overrides - Partial property or method overrides applied on top of the defaults
 * @returns A complete {@link MockTrustFlowClient} satisfying `PublicInterface<TrustFlowClient>`
 *
 * @example
 * ```typescript
 * import { createMockTrustFlowClient } from '@trustflow/sdk/testing';
 *
 * const client = createMockTrustFlowClient({
 *   getBalance: async () => '250.0000000',
 * });
 * const balance = await client.getBalance('G...');
 * ```
 */
export function createMockTrustFlowClient(
  overrides?: Partial<MockTrustFlowClient>,
): MockTrustFlowClient {
  let currentNetwork: Network = overrides?.network ?? 'TESTNET';
  let currentRpcUrl = overrides?.rpcUrl ?? SOROBAN_RPC_URLS[currentNetwork];
  let currentHorizonUrl = overrides?.horizonUrl ?? HORIZON_URLS[currentNetwork];
  let currentNetworkPassphrase =
    overrides?.networkPassphrase ?? NETWORK_PASSPHRASES[currentNetwork];
  let connected = false;

  const accounts = overrides?.accounts ?? new AccountManager();
  const storage = overrides?.storage ?? new IPFSStorage();
  const loggerInstance = new SDKLogger({ minLevel: 'silent', prefix: 'MockTrustFlowClient' });
  const mockHorizon = createMockHorizonServer();
  const mockSoroban = createMockSorobanServer();
  const sessions = new Map<string, Session>();

  const resolveAccountContext = (account?: string): AccountContext | null => {
    if (account !== undefined) {
      const ctx = accounts.get(account);
      if (!ctx) throw TrustFlowError.accountNotFound(account);
      return accounts.touch(ctx.id);
    }
    const active = accounts.active;
    return active ? accounts.touch(active.id) : null;
  };

  const base = {
    get network(): Network {
      return currentNetwork;
    },
    contractId: overrides?.contractId ?? DEFAULT_CONTRACT_ID,
    get rpcUrl(): string {
      return currentRpcUrl;
    },
    get horizonUrl(): string {
      return currentHorizonUrl;
    },
    get networkPassphrase(): string {
      return currentNetworkPassphrase;
    },
    apiBaseUrl: overrides?.apiBaseUrl as string | undefined,
    apiKey: overrides?.apiKey as string | undefined,
    version: overrides?.version ?? SDK_VERSION,
    apiVersion: overrides?.apiVersion ?? DEFAULT_API_VERSION,
    timeoutMs: overrides?.timeoutMs as number | undefined,
    storage,
    accounts,
    retryConfig: overrides?.retryConfig as ApiRetryConfig | undefined,

    get activeAccount(): AccountContext | null {
      return accounts.active;
    },

    getLogger(): SDKLogger {
      return loggerInstance;
    },

    addAccount(input: AddAccountInput): AccountContext {
      return accounts.add(input);
    },

    useAccount(ref: string): AccountContext {
      return accounts.activate(ref);
    },

    async asAccount<T>(ref: string, fn: () => Promise<T>): Promise<T> {
      const previous = accounts.activeId;
      accounts.activate(ref);
      try {
        return await fn();
      } finally {
        if (previous !== null) accounts.activate(previous);
        else accounts.deactivate();
      }
    },

    resolveAccount(account?: string): AccountContext | null {
      return resolveAccountContext(account);
    },

    onAccountChange(listener: Parameters<AccountManager['onChange']>[0]): () => void {
      return accounts.onChange(listener);
    },

    getEnvironment(): EnvironmentReport {
      return {
        runtime: 'node',
        supported: true,
        features: [],
        missing: [],
      };
    },

    assertCryptoSupport(_feature?: string): void {
      // No-op in offline mock
    },

    async connect(): Promise<void> {
      connected = true;
    },

    isConnected(): boolean {
      return connected;
    },

    switchNetwork(network: Network): void {
      const cfg = NETWORK_CONFIGS[network];
      if (!cfg) {
        throw new TrustFlowError(`Unsupported network: ${String(network)}`, 'INVALID_CONFIG');
      }
      currentNetwork = network;
      currentRpcUrl = cfg.rpcUrl;
      currentHorizonUrl = cfg.horizonUrl;
      currentNetworkPassphrase = cfg.passphrase;
      connected = false;
    },

    async verifyApiCompatibility(): Promise<{
      compatible: boolean;
      serverVersion: string;
      clientVersion: string;
    }> {
      return {
        compatible: true,
        serverVersion: base.apiBaseUrl ? base.apiVersion : 'N/A',
        clientVersion: base.apiVersion,
      };
    },

    async getBalance(_address: string, _options?: GetBalanceOptions): Promise<string> {
      return '1000.0000000';
    },

    async getAccountInfo(options: AccountOptions = {}): Promise<AccountInfo> {
      const ctx = resolveAccountContext(options.account);
      return {
        address: ctx?.address ?? DEFAULT_PUBLIC_KEY,
        balanceXLM: '1000.0000000',
        sequenceNumber: '1',
        isActive: true,
      };
    },

    async getAccountSummary(options: AccountOptions = {}): Promise<AccountSummary> {
      const ctx = resolveAccountContext(options.account);
      return {
        address: ctx?.address ?? DEFAULT_PUBLIC_KEY,
        balanceXlm: '1000.0000000',
        sequence: '1',
        subentryCount: 0,
        trustlines: [],
      };
    },

    getSession(options: AccountOptions = {}): Session | null {
      const ctx = resolveAccountContext(options.account);
      const key = ctx?.id ?? '__default__';
      return sessions.get(key) ?? null;
    },

    setSession(token: string, options: AccountOptions = {}, expiresAt?: number): Session {
      const ctx = resolveAccountContext(options.account);
      const key = ctx?.id ?? '__default__';
      const session: Session = {
        token,
        address: ctx?.address ?? DEFAULT_PUBLIC_KEY,
        expiresAt: expiresAt ?? Date.now() + 15 * 60_000,
      };
      sessions.set(key, session);
      return session;
    },

    clearSession(options: AccountOptions = {}): boolean {
      const ctx = resolveAccountContext(options.account);
      const key = ctx?.id ?? '__default__';
      return sessions.delete(key);
    },

    getServer(): Horizon.Server {
      return mockHorizon as unknown as Horizon.Server;
    },

    getSorobanServer(): rpc.Server {
      return mockSoroban as unknown as rpc.Server;
    },

    getRpcHeaders(): Record<string, string> {
      return { 'Content-Type': 'application/json' };
    },

    getNetworkPassphrase(): string {
      return currentNetworkPassphrase;
    },

    getAuthHeaders(options: AccountOptions = {}): Record<string, string> {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-SDK-Version': base.version,
        'X-API-Version': base.apiVersion,
      };
      const ctx = resolveAccountContext(options.account);
      if (ctx) {
        headers['X-TrustFlow-Account'] = ctx.id;
      }
      const key = ctx?.apiKey ?? base.apiKey;
      if (key) {
        headers['Authorization'] = `Bearer ${key}`;
      }
      return headers;
    },

    ensureConnected(): void {
      if (!connected) {
        throw new TrustFlowError('Client is not connected. Call connect() first.', 'NOT_CONNECTED');
      }
    },

    createContractBinding<T extends Record<string, any> = Record<string, any>>(
      _specEntries: (xdr.ScSpecEntry | string | Uint8Array | Buffer)[],
      _overrideContractId?: string,
    ): SorobanContractClient & T & { methods: T } {
      return { methods: {} as T } as unknown as SorobanContractClient & T & { methods: T };
    },

    getConfig(): {
      network: Network;
      contractId: string;
      rpcUrl: string;
      horizonUrl: string;
      networkPassphrase: string;
      apiConfigured: boolean;
      version: string;
      activeAccount: string | null;
      accountCount: number;
      retry: ApiRetryConfig | undefined;
    } {
      return {
        network: currentNetwork,
        contractId: base.contractId,
        rpcUrl: currentRpcUrl,
        horizonUrl: currentHorizonUrl,
        networkPassphrase: currentNetworkPassphrase,
        apiConfigured: Boolean(base.apiBaseUrl && base.apiKey),
        version: base.version,
        activeAccount: accounts.active?.address ?? null,
        accountCount: accounts.size,
        retry: base.retryConfig,
      };
    },

    async disconnect(): Promise<void> {
      connected = false;
    },
  } satisfies MockTrustFlowClient;

  return applyOverrides(base, overrides);
}

/**
 * Creates a deterministic, framework-agnostic mock of
 * {@link TrustFlowEscrowClient} returning valid `SDKResult<T>` responses for
 * every public method without touching the network.
 *
 * @param overrides - Partial method overrides (e.g. `jest.fn()` or `vi.fn()`)
 * @returns A complete {@link MockEscrowClient} satisfying `PublicInterface<TrustFlowEscrowClient>`
 *
 * @example
 * ```typescript
 * import { createMockEscrowClient } from '@trustflow/sdk/testing';
 *
 * const escrowClient = createMockEscrowClient({
 *   releaseEscrow: async () => ({ ok: true, data: { txHash: '0xabc' } }),
 * });
 * ```
 */
export function createMockEscrowClient(overrides?: Partial<MockEscrowClient>): MockEscrowClient {
  const base = {
    async createEscrow(
      _params: EscrowParams,
    ): Promise<SDKResult<{ escrowId: string; txHash: string }>> {
      return {
        ok: true,
        data: { escrowId: 'esc-mock-1', txHash: DEFAULT_TX_HASH },
      };
    },

    async claim(
      _escrowId: string,
      _claimantAddress: string,
    ): Promise<SDKResult<{ txHash: string }>> {
      return {
        ok: true,
        data: { txHash: DEFAULT_TX_HASH },
      };
    },

    async fund(
      _escrowId: string,
      _funderAddress: string,
      _amountStroops: bigint,
      _tokenAddress?: string,
    ): Promise<SDKResult<{ txHash: string }>> {
      return {
        ok: true,
        data: { txHash: DEFAULT_TX_HASH },
      };
    },

    async releaseEscrow(
      _escrowId: string,
      _releaserAddress: string,
    ): Promise<SDKResult<{ txHash: string }>> {
      return {
        ok: true,
        data: { txHash: DEFAULT_TX_HASH },
      };
    },

    async estimateReleaseFee(
      _escrowId: string,
      _releaserAddress: string,
    ): Promise<SDKResult<{ estimatedFeeStroops: number }>> {
      return {
        ok: true,
        data: { estimatedFeeStroops: 10_100 },
      };
    },

    async getEscrow(escrowId: string): Promise<SDKResult<EscrowState | null>> {
      return {
        ok: true,
        data: buildMockEscrowState({ id: escrowId }),
      };
    },

    async getGigs(
      _params: GetGigsParams = {},
      _options: GetGigsOptions = {},
    ): Promise<SDKResult<GigsPage>> {
      return {
        ok: true,
        data: {
          data: [buildMockEscrowState()],
          nextCursor: null,
          hasMore: false,
        },
      };
    },
  } satisfies MockEscrowClient;

  return applyOverrides(base, overrides);
}

/**
 * Creates a deterministic, framework-agnostic mock of {@link JurorClient}
 * supporting commit-reveal helpers, local salt storage, and offline vote/reveal
 * submission results.
 *
 * @param overrides - Partial method overrides (e.g. `jest.fn()` or `vi.fn()`)
 * @returns A complete {@link MockJurorClient} satisfying `PublicInterface<JurorClient>`
 *
 * @example
 * ```typescript
 * import { createMockJurorClient } from '@trustflow/sdk/testing';
 *
 * const jurorClient = createMockJurorClient({
 *   vote: async (params) => ({
 *     ok: true,
 *     data: {
 *       txHash: 'tx-123',
 *       disputeId: params.disputeId,
 *       jurorAddress: params.jurorAddress,
 *       encrypted: params.vote.encrypted,
 *     },
 *   }),
 * });
 * ```
 */
export function createMockJurorClient(overrides?: Partial<MockJurorClient>): MockJurorClient {
  const storedSalts = new Map<string, Uint8Array>();

  const toSaltKey = (commitment: Uint8Array | string): string =>
    typeof commitment === 'string'
      ? commitment.toLowerCase()
      : Buffer.from(commitment).toString('hex');

  const base = {
    createVoteCommitment(voteForDepositor: boolean, salt?: Uint8Array): VoteCommitment {
      const commitment = buildVoteCommitment(voteForDepositor, salt);
      storedSalts.set(commitment.commitmentHex, commitment.salt);
      return commitment;
    },

    revealVote(voteForDepositor: boolean, salt: Uint8Array): RevealVoteResult {
      return buildRevealVote(voteForDepositor, salt);
    },

    getStoredSalt(commitment: Uint8Array | string): Uint8Array | undefined {
      return storedSalts.get(toSaltKey(commitment));
    },

    removeStoredSalt(commitment: Uint8Array | string): boolean {
      return storedSalts.delete(toSaltKey(commitment));
    },

    clearStoredSalts(): void {
      storedSalts.clear();
    },

    async vote(params: CastVoteParams): Promise<SDKResult<CastVoteResult>> {
      return {
        ok: true,
        data: {
          txHash: DEFAULT_TX_HASH,
          disputeId: params.disputeId,
          jurorAddress: params.jurorAddress,
          encrypted: params.vote.encrypted,
        },
      };
    },

    async submitReveal(
      paramsOrDisputeId: SubmitRevealParams | string,
      jurorAddress?: string,
      voteForDepositor?: boolean,
      _salt?: Uint8Array | string,
    ): Promise<SDKResult<SubmitRevealResult>> {
      const resolved =
        typeof paramsOrDisputeId === 'object' && paramsOrDisputeId !== null
          ? paramsOrDisputeId
          : {
              disputeId: paramsOrDisputeId,
              jurorAddress: jurorAddress ?? DEFAULT_PUBLIC_KEY,
              voteForDepositor: voteForDepositor ?? true,
            };

      return {
        ok: true,
        data: {
          txHash: DEFAULT_TX_HASH,
          disputeId: resolved.disputeId,
          jurorAddress: resolved.jurorAddress,
          voteForDepositor: resolved.voteForDepositor,
        },
      };
    },
  } satisfies MockJurorClient;

  return applyOverrides(base, overrides);
}
