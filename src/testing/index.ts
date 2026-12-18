import { xdr, nativeToScVal, scValToNative, SorobanDataBuilder } from '@stellar/stellar-sdk';

import type { Escrow, EscrowState, EscrowStatus } from '../types/index';
import type { WalletAdapter } from '../wallet/types';

/**
 * Validates whether a value is a structurally valid Stellar `ScVal` (round-trips through XDR).
 *
 * @param val - The value to test
 * @returns `true` if structurally valid ScVal, `false` otherwise
 *
 * @example
 * ```typescript
 * import { isValidScVal } from "@trustflow/sdk/testing";
 *
 * const scval = nativeToScVal(100n, { type: "i128" });
 * expect(isValidScVal(scval)).toBe(true);
 * ```
 */
export function isValidScVal(val: unknown): boolean {
  try {
    const encoded = (val as xdr.ScVal).toXDR();
    xdr.ScVal.fromXDR(encoded);
    return true;
  } catch {
    return false;
  }
}

/**
 * Custom Jest matcher result for `toBeValidScVal`.
 *
 * @param received - Value to validate against ScVal XDR structure
 * @returns CustomMatcherResult object
 */
export function toBeValidScVal(received: unknown) {
  const pass = isValidScVal(received);
  return {
    pass,
    message: () =>
      pass
        ? 'expected value not to be a structurally valid Stellar ScVal'
        : 'expected value to be a structurally valid Stellar ScVal (XDR round-trip failed)',
  };
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace jest {
    interface Matchers<R> {
      /** Asserts the value is a structurally valid Stellar ScVal. */
      toBeValidScVal(): R;
    }
  }
}

/** Configuration options for `createMockHorizonServer`. */
export interface MockHorizonServerOptions {
  balanceXLM?: string;
  sequenceNumber?: string;
  txHash?: string;
  baseFee?: number;
  error?: Error | string | null;
}

/**
 * Creates a mock Horizon server instance for offline testing.
 *
 * @param options - Custom configuration overrides for responses
 * @returns A mock `Horizon.Server` compatible instance
 *
 * @example
 * ```typescript
 * import { TrustFlowClient } from "@trustflow/sdk";
 * import { createMockHorizonServer } from "@trustflow/sdk/testing";
 *
 * const horizonServer = createMockHorizonServer({ balanceXLM: "500" });
 * const client = new TrustFlowClient({ contractId: "C...", horizonServer: horizonServer as any });
 * const balance = await client.getBalance("G...");
 * ```
 */
export function createMockHorizonServer(options: MockHorizonServerOptions = {}) {
  const balanceXLM = options.balanceXLM ?? '1000';
  const sequenceNumber = options.sequenceNumber ?? '1';
  const txHash = options.txHash ?? 'mock-horizon-tx-hash-1234567890';
  const baseFee = options.baseFee ?? 100;
  let currentError: Error | string | null = options.error ?? null;

  const checkError = () => {
    if (currentError) {
      throw typeof currentError === 'string' ? new Error(currentError) : currentError;
    }
  };

  return {
    serverURL: new URL('https://mock-horizon.stellar.org'),
    loadAccount: async (accountId: string) => {
      checkError();
      return {
        id: accountId,
        accountId: () => accountId,
        sequenceNumber: () => sequenceNumber,
        sequence: sequenceNumber,
        balances: [
          {
            asset_type: 'native',
            balance: balanceXLM,
          },
        ],
        incrementSequenceNumber: () => {},
      };
    },
    submitTransaction: async () => {
      checkError();
      return {
        hash: txHash,
        successful: true,
        ledger: 12345,
      };
    },
    fetchBaseFee: async () => {
      checkError();
      return baseFee;
    },
    setError: (error: Error | string | null) => {
      currentError = error;
    },
    clearError: () => {
      currentError = null;
    },
  };
}

/** Configuration options for `createMockSorobanServer`. */
export interface MockSorobanServerOptions {
  /** Minimum resource fee reported by simulation in stroops (default: "10000") */
  minResourceFee?: string;
  /** CPU instructions reported by simulation (default: "50000") */
  cpuInsns?: string;
  /** Memory bytes reported by simulation (default: "20000") */
  memBytes?: string;
  /** Transaction status returned by getTransaction (default: "SUCCESS") */
  txStatus?: 'SUCCESS' | 'PENDING' | 'FAILED' | 'NOT_FOUND';
  /** Return value ScVal for simulation and getTransaction */
  returnValueScVal?: xdr.ScVal;
  /** Native JS return value to be encoded to ScVal if returnValueScVal is omitted */
  returnValue?: unknown;
  /** Simulated network latency in milliseconds for all RPC requests */
  latencyMs?: number;
  /** Network or transport error to throw on RPC requests */
  error?: Error | string | null;
  /** Soroban simulation error message (triggers rpc.Api.isSimulationError) */
  simulationError?: string | null;
  /** Whether simulation requires restore preamble (triggers rpc.Api.isSimulationRestore) */
  simulationRestore?: boolean;
  /** Pre-canned escrow fixtures indexed by escrow ID or numeric ID */
  escrows?: Record<string | number, any> | Map<string | number, any>;
  /** Custom contract method handlers for mock simulation */
  methodHandlers?: Record<string, (args: any[]) => any>;
  /** Custom events list for getEvents */
  events?: any[];
  /** Latest ledger sequence number (default: 1000) */
  latestLedger?: number;
  /** Network passphrase */
  networkPassphrase?: string;
}

/** Mock Soroban RPC server instance returned by `createMockSorobanServer`. */
export interface MockSorobanServer {
  serverURL: URL;
  simulateTransaction: (tx: any) => Promise<any>;
  sendTransaction: (tx: any) => Promise<any>;
  getTransaction: (hash: string) => Promise<any>;
  getEvents: (params?: any) => Promise<any>;
  getLatestLedger: () => Promise<any>;
  getAccount: (accountId: string) => Promise<any>;
  getLedgerEntries: (...keys: any[]) => Promise<any>;
  getHealth: () => Promise<any>;
  getNetwork: () => Promise<any>;
  setLatency: (latencyMs: number) => void;
  setError: (error: Error | string | null) => void;
  clearError: () => void;
  setSimulationError: (error: string | null) => void;
  clearSimulationError: () => void;
  setReturnValue: (val: unknown) => void;
  setReturnValueScVal: (scval: xdr.ScVal) => void;
  setTxStatus: (status: 'SUCCESS' | 'PENDING' | 'FAILED' | 'NOT_FOUND') => void;
  setEscrow: (id: string | number, escrow: any) => void;
  getEscrow: (id: string | number) => any;
  deleteEscrow: (id: string | number) => void;
  registerMethod: (name: string, handler: (args: any[]) => any) => void;
  unregisterMethod: (name: string) => void;
}

function extractInvocation(tx: any): { functionName?: string; args?: any[] } | null {
  try {
    if (!tx || !Array.isArray(tx.operations) || tx.operations.length === 0) return null;
    const op = tx.operations[0];
    if (op.type === 'invokeHostFunction' && op.func) {
      const hf = op.func.invokeContract?.();
      if (hf) {
        const functionName = hf.functionName?.().toString();
        const rawArgs = hf.args?.() ?? [];
        const args = rawArgs.map((arg: any) => {
          try {
            return scValToNative(arg);
          } catch {
            return arg;
          }
        });
        return { functionName, args };
      }
    }
  } catch {
    // If not a standard Transaction or unable to parse, return null
  }
  return null;
}

function toScValHelper(val: unknown): xdr.ScVal {
  if (val instanceof xdr.ScVal) return val;
  if (val === undefined || val === null) return xdr.ScVal.scvVoid();
  if (typeof val === 'boolean') return nativeToScVal(val, { type: 'bool' });
  if (typeof val === 'string') return nativeToScVal(val, { type: 'string' });
  if (typeof val === 'number') {
    // Use i64 or i128 based on magnitude instead of always i32
    const MIN_I32 = -2147483648;
    const MAX_I32 = 2147483647;
    if (val < MIN_I32 || val > MAX_I32) {
      return nativeToScVal(val, { type: 'i128' });
    }
    return nativeToScVal(val, { type: 'i32' });
  }
  if (typeof val === 'bigint') return nativeToScVal(val, { type: 'i128' });
  if (typeof val === 'object') {
    try {
      return nativeToScVal(val);
    } catch {
      return xdr.ScVal.scvVoid();
    }
  }
  return xdr.ScVal.scvVoid();
}

/**
 * Creates a mock Soroban RPC server instance for offline simulation and invocation tests.
 *
 * Supports pre-canned escrow query responses, custom contract method handlers,
 * simulated network latency, and error injection for offline integration testing.
 *
 * @param options - Simulation, latency, and error configurations
 * @returns A mock `rpc.Server` compatible instance with inspection and mutation helpers
 *
 * @example
 * ```typescript
 * import { TrustFlowClient } from "@trustflow/sdk";
 * import { createMockSorobanServer, buildMockEscrow } from "@trustflow/sdk/testing";
 *
 * const rpcServer = createMockSorobanServer({
 *   escrows: { "1": buildMockEscrow({ id: "1", amount: 10_000_000n }) },
 *   latencyMs: 10,
 * });
 * const client = new TrustFlowClient({ contractId: "C...", rpcServer: rpcServer as any });
 * ```
 */
export function createMockSorobanServer(options: MockSorobanServerOptions = {}): MockSorobanServer {
  let currentMinResourceFee = options.minResourceFee ?? '10000';
  let currentCpuInsns = options.cpuInsns ?? '50000';
  let currentMemBytes = options.memBytes ?? '20000';
  let currentTxStatus = options.txStatus ?? 'SUCCESS';
  let currentLatencyMs = options.latencyMs ?? 0;
  let currentError: Error | string | null = options.error ?? null;
  let currentSimulationError: string | null = options.simulationError ?? null;
  let currentLatestLedger = options.latestLedger ?? 1000;
  let currentNetworkPassphrase =
    options.networkPassphrase ?? 'Test SDF Future Network ; October 2022';

  let currentReturnValueScVal: xdr.ScVal = options.returnValueScVal
    ? options.returnValueScVal
    : options.returnValue !== undefined
      ? toScValHelper(options.returnValue)
      : xdr.ScVal.scvVoid();

  const escrowsMap = new Map<string | number, any>();
  if (options.escrows) {
    if (options.escrows instanceof Map) {
      for (const [k, v] of options.escrows.entries()) {
        escrowsMap.set(k, v);
      }
    } else {
      for (const [k, v] of Object.entries(options.escrows)) {
        escrowsMap.set(k, v);
      }
    }
  }

  const methodHandlers = new Map<string, (args: any[]) => any>();
  if (options.methodHandlers) {
    for (const [k, v] of Object.entries(options.methodHandlers)) {
      methodHandlers.set(k, v);
    }
  }

  const applyLatency = async () => {
    if (currentLatencyMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, currentLatencyMs));
    }
  };

  const checkError = () => {
    if (currentError) {
      throw typeof currentError === 'string' ? new Error(currentError) : currentError;
    }
  };

  return {
    serverURL: new URL('https://mock-soroban-rpc.stellar.org'),

    simulateTransaction: async (tx: any) => {
      await applyLatency();
      checkError();

      if (currentSimulationError) {
        return {
          error: currentSimulationError,
          minResourceFee: currentMinResourceFee,
          cost: { cpuInsns: '0', memBytes: '0' },
        };
      }

      if (options.simulationRestore) {
        return {
          minResourceFee: currentMinResourceFee,
          cost: { cpuInsns: currentCpuInsns, memBytes: currentMemBytes },
          transactionData: new SorobanDataBuilder().build().toXDR('base64'),
          restorePreamble: {
            minResourceFee: '5000',
            transactionData: new SorobanDataBuilder(),
          },
        };
      }

      let retval = currentReturnValueScVal;
      const invocation = extractInvocation(tx);
      if (invocation?.functionName) {
        const handler = methodHandlers.get(invocation.functionName);
        if (handler) {
          const result = handler(invocation.args ?? []);
          retval = toScValHelper(result);
        } else if (
          escrowsMap.size > 0 &&
          (invocation.functionName.includes('escrow') || invocation.functionName.includes('get'))
        ) {
          // Only an exact id match is returned; an unknown id falls through to the
          // default return value rather than another configured escrow (Issue #609).
          const firstArg = invocation.args?.[0];
          const match = escrowsMap.get(firstArg) ?? escrowsMap.get(String(firstArg));
          if (match !== undefined) {
            retval = toScValHelper(match);
          }
        }
      }

      return {
        minResourceFee: currentMinResourceFee,
        cost: {
          cpuInsns: currentCpuInsns,
          memBytes: currentMemBytes,
        },
        result: {
          retval,
        },
        transactionData: new SorobanDataBuilder().build().toXDR('base64'),
        latestLedger: currentLatestLedger,
      };
    },

    sendTransaction: async () => {
      await applyLatency();
      checkError();
      return {
        hash: 'mock-soroban-tx-hash-1234567890',
        status: 'PENDING',
      };
    },

    getTransaction: async () => {
      await applyLatency();
      checkError();
      return {
        status: currentTxStatus,
        // The real RPC reports the included ledger only once the transaction is final.
        ...(currentTxStatus === 'SUCCESS' || currentTxStatus === 'FAILED'
          ? { ledger: currentLatestLedger }
          : {}),
        resultXdr: currentReturnValueScVal.toXDR('base64'),
        resultMetaXdr: 'AAAA',
        latestLedger: currentLatestLedger,
      };
    },

    getEvents: async () => {
      await applyLatency();
      checkError();
      return {
        events: options.events ?? [],
        latestLedger: currentLatestLedger,
      };
    },

    getLatestLedger: async () => {
      await applyLatency();
      checkError();
      return {
        sequence: currentLatestLedger,
        protocolVersion: 20,
      };
    },

    getAccount: async (accountId: string) => {
      await applyLatency();
      checkError();
      return {
        accountId: () => accountId,
        sequenceNumber: () => '1',
        incrementSequenceNumber: () => {},
      };
    },

    getLedgerEntries: async () => {
      await applyLatency();
      checkError();
      return {
        entries: [],
        latestLedger: currentLatestLedger,
      };
    },

    getHealth: async () => {
      await applyLatency();
      checkError();
      return {
        status: 'healthy',
      };
    },

    getNetwork: async () => {
      await applyLatency();
      checkError();
      return {
        passphrase: currentNetworkPassphrase,
        protocolVersion: 20,
      };
    },

    setLatency: (latencyMs: number) => {
      currentLatencyMs = latencyMs;
    },

    setError: (error: Error | string | null) => {
      currentError = error;
    },

    clearError: () => {
      currentError = null;
    },

    setSimulationError: (error: string | null) => {
      currentSimulationError = error;
    },

    clearSimulationError: () => {
      currentSimulationError = null;
    },

    setReturnValue: (val: unknown) => {
      currentReturnValueScVal = toScValHelper(val);
    },

    setReturnValueScVal: (scval: xdr.ScVal) => {
      currentReturnValueScVal = scval;
    },

    setTxStatus: (status: 'SUCCESS' | 'PENDING' | 'FAILED' | 'NOT_FOUND') => {
      currentTxStatus = status;
    },

    setEscrow: (id: string | number, escrow: any) => {
      escrowsMap.set(id, escrow);
    },

    getEscrow: (id: string | number) => {
      return escrowsMap.get(id);
    },

    deleteEscrow: (id: string | number) => {
      escrowsMap.delete(id);
    },

    registerMethod: (name: string, handler: (args: any[]) => any) => {
      methodHandlers.set(name, handler);
    },

    unregisterMethod: (name: string) => {
      methodHandlers.delete(name);
    },
  };
}

/**
 * Mock wallet adapter simulating browser wallet extensions (Freighter, Albedo).
 */
export interface MockWalletAdapterOptions {
  publicKey?: string;
  connected?: boolean;
  rejectNextError?: Error | string | null;
  shouldReject?: boolean;
}

export class MockWalletAdapter {
  publicKey: string;
  connected: boolean = true;
  private nextRejection: Error | null = null;

  constructor(
    optionsOrKey:
      | string
      | MockWalletAdapterOptions = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  ) {
    if (typeof optionsOrKey === 'string') {
      this.publicKey = optionsOrKey;
    } else {
      this.publicKey =
        optionsOrKey.publicKey ?? 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
      this.connected = optionsOrKey.connected ?? true;
      if (optionsOrKey.rejectNextError) {
        this.rejectNext(optionsOrKey.rejectNextError);
      } else if (optionsOrKey.shouldReject) {
        this.rejectNext('User rejected request');
      }
    }
  }

  /**
   * Configures the next method call to reject with an error (Issue #478).
   *
   * The rejection is one-shot and shared by every method that checks it:
   * `connect`, `getPublicKey`, `signTransaction` and `signAuthEntry`. The
   * adapter's `sign` (via `asWalletAdapter`) delegates to `signTransaction`, so
   * it consumes the rejection too. Because `getPublicKey` consumes it, a
   * `getPublicKey` call made before the signature under test will absorb the
   * rejection (#635).
   */
  rejectNext(error: Error | string = new Error('User declined transaction')): this {
    this.nextRejection = typeof error === 'string' ? new Error(error) : error;
    return this;
  }

  private checkRejection(): void {
    if (this.nextRejection) {
      const err = this.nextRejection;
      this.nextRejection = null;
      throw err;
    }
  }

  async isConnected(): Promise<boolean> {
    return this.connected;
  }

  async getPublicKey(): Promise<string> {
    this.checkRejection();
    return this.publicKey;
  }

  async connect(): Promise<string> {
    this.checkRejection();
    this.connected = true;
    return this.publicKey;
  }

  async disconnect(): Promise<void> {
    this.connected = false;
  }

  async signTransaction(xdrString: string): Promise<string> {
    this.checkRejection();
    return xdrString;
  }

  async signAuthEntry(entryXdr: string): Promise<string> {
    this.checkRejection();
    return entryXdr;
  }

  /**
   * Produces a browser-injectable window.freighter object for Playwright (page.addInitScript)
   * or Cypress (cy.window().then(...)) (Issue #478).
   */
  toFreighterGlobal() {
    return {
      isConnected: async () => this.isConnected(),
      isAllowed: async () => this.isConnected(),
      getPublicKey: async () => this.getPublicKey(),
      signTransaction: async (xdr: string) => {
        const signed = await this.signTransaction(xdr);
        return { signedXDR: signed };
      },
      getNetwork: async () => 'TESTNET',
      signMessage: async (message: string) => `mock_sig_${message}`,
    };
  }

  /**
   * Presents this mock through the SDK's {@link WalletAdapter} interface (#435), so
   * code written against the interface can run under test. Shares state with this
   * instance: connecting or disconnecting the adapter changes this mock too.
   *
   * @returns A `WalletAdapter` backed by this mock
   */
  asWalletAdapter(): WalletAdapter {
    return {
      type: 'freighter',
      isAvailable: async () => this.isConnected(),
      connect: async () => ({
        type: 'freighter',
        publicKey: await this.connect(),
        network: 'TESTNET',
      }),
      sign: async (xdrString) => this.signTransaction(xdrString),
      signMessage: async (message) => `mock_sig_${message}`,
      disconnect: () => this.disconnect(),
    };
  }
}

/**
 * Creates a browser init script string for Playwright's `page.addInitScript()` or Cypress
 * to inject a mock `window.freighter` provider before page scripts run (Issue #478).
 */
export function createPlaywrightWalletScript(options: MockWalletAdapterOptions = {}): string {
  const pubKey = options.publicKey ?? 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
  // Matches MockWalletAdapter: rejectNextError wins, otherwise shouldReject
  // rejects once. The rejection is one-shot and shared by every method that
  // checks it, exactly as in the class (#637).
  const pending = options.rejectNextError
    ? typeof options.rejectNextError === 'string'
      ? options.rejectNextError
      : options.rejectNextError.message
    : options.shouldReject
      ? 'User rejected request'
      : null;
  return `
    (() => {
      let pending = ${JSON.stringify(pending)};
      const take = () => {
        if (pending !== null) {
          const message = pending;
          pending = null;
          throw new Error(message);
        }
      };
    window.freighter = {
      isConnected: async () => true,
      isAllowed: async () => true,
      getPublicKey: async () => {
        take();
        return '${pubKey}';
      },
      signTransaction: async (xdr) => {
        take();
        return { signedXDR: xdr };
      },
      getNetwork: async () => 'TESTNET',
      signMessage: async (msg) => 'mock_sig_' + msg
    };
    })();
  `;
}

/**
 * Factory builder creating a mock `Escrow` entity with defaults.
 *
 * @param overrides - Optional property overrides
 * @returns Complete Escrow mock object
 */
export function buildMockEscrow(overrides: Partial<Escrow> = {}): Escrow {
  return {
    id: 'mock-escrow-1',
    sender: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    recipient: 'GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR',
    amount: 10_000_000n,
    status: 'ACTIVE' as EscrowStatus,
    createdAt: Date.now(),
    ...overrides,
  };
}

/**
 * Factory builder creating a mock `EscrowState` object.
 *
 * @param overrides - Optional property overrides
 * @returns Complete EscrowState mock object
 */
export function buildMockEscrowState(overrides: Partial<EscrowState> = {}): EscrowState {
  return {
    id: 'esc-mock-123',
    params: {
      depositor: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
      beneficiary: 'GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR',
      amountXLM: '1.0',
    },
    status: 'active',
    contractEscrowId: 1,
    txHash: 'mock-tx-hash-abcdef',
    createdAt: Date.now(),
    ...overrides,
  };
}

/**
 * Factory builder creating a mock contract event payload.
 *
 * @param overrides - Optional property overrides
 * @returns Complete mock event payload object
 */
export function buildMockContractEvent(overrides: Record<string, any> = {}) {
  return {
    type: 'escrow.created',
    escrowId: '1',
    payload: {
      depositor: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
      beneficiary: 'GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR',
      amount: '10000000',
    },
    blockNumber: 100,
    txHash: 'mock-event-tx-hash',
    timestamp: Date.now(),
    ...overrides,
  };
}

export {
  createMockTrustFlowClient,
  createMockEscrowClient,
  createMockJurorClient,
  type PublicInterface,
  type MockTrustFlowClient,
  type MockEscrowClient,
  type MockJurorClient,
} from './clients';
