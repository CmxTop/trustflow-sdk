import {
  Account,
  BASE_FEE,
  Keypair,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { AccountAlreadyExistsError, TrustFlowError } from '../errors';
import { fetchAccountInfo } from '../stellar/account';
import { getNetworkConfig, type StellarNetwork } from '../stellar/network';
import { submitTransaction, type SubmittedTx } from '../stellar/transaction';
import { fetchWithTimeout } from '../utils/timeout';
import { assertStellarAddress } from '../utils/validation';

/** One Horizon operation row, reduced to the fields history consumers need. */
export interface HistoryOperation {
  id: string;
  type: string;
  createdAt: string;
  transactionHash: string;
  pagingToken: string;
  sourceAccount?: string;
  [key: string]: unknown;
}

/**
 * A single logical transaction in account history. Multi-operation
 * transactions appear once, with every operation nested under `operations`.
 */
export interface TransactionHistoryEntry {
  transactionHash: string;
  createdAt: string;
  pagingToken: string;
  operations: HistoryOperation[];
}

/** Options shared by the Horizon-backed account helpers. */
export interface AccountOperationOptions {
  /** Network to query. Defaults to `'TESTNET'`. */
  network?: StellarNetwork;
  /** Optional Horizon base URL override. */
  horizonUrl?: string;
  /** Optional request timeout in milliseconds. */
  timeoutMs?: number;
}

/** Options for {@link listTransactionHistory}. */
export interface ListTransactionHistoryOptions extends AccountOperationOptions {
  /** Maximum operations to fetch from Horizon before grouping. Defaults to 200. */
  limit?: number;
}

interface HorizonOperationRecord {
  id?: string;
  type?: string;
  created_at?: string;
  transaction_hash?: string;
  paging_token?: string;
  source_account?: string;
  [key: string]: unknown;
}

/**
 * Lists an account's transaction history as one entry per transaction.
 *
 * Horizon's operations endpoint returns one row per operation, so a single
 * bundled transaction (payment + trustline change, say) would otherwise
 * appear as disconnected history rows. This helper groups those rows back up
 * by `transaction_hash`, nesting each operation under its parent transaction.
 *
 * @param publicKey - Stellar `G...` public key
 * @param options - Network, Horizon URL, limit and timeout
 * @returns One entry per transaction, each with its operations nested
 */
export async function listTransactionHistory(
  publicKey: string,
  options: ListTransactionHistoryOptions = {},
): Promise<TransactionHistoryEntry[]> {
  assertStellarAddress(publicKey, 'publicKey');
  const network = options.network ?? 'TESTNET';
  const horizonUrl = (options.horizonUrl ?? getNetworkConfig(network).horizonUrl).replace(/\/+$/, '');
  const limit = options.limit ?? 200;
  const url = `${horizonUrl}/accounts/${encodeURIComponent(publicKey)}/operations?limit=${limit}&order=desc`;

  let response: Response;
  try {
    response = await fetchWithTimeout(url, undefined, options.timeoutMs, 'accounts.listTransactionHistory');
  } catch (e) {
    throw TrustFlowError.wrap(e, 'CONNECTION_ERROR');
  }
  if (!response.ok) {
    throw new TrustFlowError(
      `Horizon rejected the history lookup for ${publicKey} (HTTP ${response.status})`,
      response.status === 404 ? 'ACCOUNT_NOT_FOUND' : 'NOT_FOUND',
      { status: response.status },
    );
  }

  const body = (await response.json()) as { _embedded?: { records?: HorizonOperationRecord[] } };
  const records = body._embedded?.records ?? [];

  const byHash = new Map<string, TransactionHistoryEntry>();
  for (const record of records) {
    const hash = record.transaction_hash ?? '';
    const operation: HistoryOperation = {
      id: String(record.id ?? ''),
      type: String(record.type ?? ''),
      createdAt: String(record.created_at ?? ''),
      transactionHash: hash,
      pagingToken: String(record.paging_token ?? ''),
      sourceAccount: record.source_account,
      ...record,
    };

    const existing = byHash.get(hash);
    if (existing) {
      existing.operations.push(operation);
      continue;
    }
    byHash.set(hash, {
      transactionHash: hash,
      createdAt: operation.createdAt,
      pagingToken: operation.pagingToken,
      operations: [operation],
    });
  }

  return [...byHash.values()];
}

/** Options for {@link watchBalance}. */
export interface WatchBalanceOptions extends AccountOperationOptions {
  /** Polling interval in milliseconds. Defaults to 10_000. */
  pollIntervalMs?: number;
  /** Optional custom account fetch, for tests or alternate endpoints. */
  fetchFn?: (address: string, network: StellarNetwork) => Promise<{ balanceXLM: string }>;
  /** Called when a poll fails; polling continues. */
  onError?: (error: unknown) => void;
}

/**
 * Polls an account's native balance and invokes `onBalance` on each update.
 *
 * Returns an unsubscribe function. Unsubscribing — even synchronously, before
 * the first poll has fired — reliably stops all further polling. The active
 * flag is held on a mutable state object the loop reads by reference, so a
 * same-tick unsubscribe cannot race against the loop's first iteration.
 *
 * @param publicKey - Stellar `G...` public key
 * @param onBalance - Called with the balance in XLM on every successful poll
 * @param options - Network, interval, fetch override and error handler
 * @returns Unsubscribe function
 */
export function watchBalance(
  publicKey: string,
  onBalance: (balanceXLM: string) => void,
  options: WatchBalanceOptions = {},
): () => void {
  assertStellarAddress(publicKey, 'publicKey');
  const network = options.network ?? 'TESTNET';
  const pollIntervalMs = options.pollIntervalMs ?? 10_000;
  const fetchFn =
    options.fetchFn ??
    ((address: string, net: StellarNetwork) => fetchAccountInfo(address, net));

  // Mutable state object: the loop and unsubscribe share this reference, so
  // a same-tick `unsubscribe()` is visible to the first iteration immediately.
  const state = { active: true };
  let timer: ReturnType<typeof setTimeout> | undefined;

  const stop = (): void => {
    state.active = false;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const tick = async (): Promise<void> => {
    if (!state.active) return;
    try {
      const info = await fetchFn(publicKey, network);
      if (!state.active) return;
      onBalance(info.balanceXLM);
    } catch (error) {
      if (!state.active) return;
      options.onError?.(error);
    }
    if (!state.active) return;
    timer = setTimeout(() => void tick(), pollIntervalMs);
  };

  void tick();
  return stop;
}

/** Options for {@link createAccount}. */
export interface CreateAccountOptions extends AccountOperationOptions {
  /** Keypair that funds the new account and signs the create-account operation. */
  keypair?: Keypair;
  /** Optional request timeout for the submission. */
  submitTimeoutMs?: number;
}

/**
 * Creates a Stellar account at `publicKey` with `startingBalance`.
 *
 * Checks Horizon first: when the address is already funded the helper throws
 * {@link AccountAlreadyExistsError} instead of submitting a create-account
 * operation that Horizon would reject with a less specific `op_already_exists`.
 *
 * @param params - New account public key, starting balance, and optional funding keypair
 * @returns The submitted transaction
 * @throws {AccountAlreadyExistsError} when the address already exists on-chain
 */
export async function createAccount(
  params: {
    publicKey: string;
    startingBalance: string;
  } & CreateAccountOptions,
): Promise<SubmittedTx> {
  assertStellarAddress(params.publicKey, 'publicKey');
  const network = params.network ?? 'TESTNET';
  const horizonUrl = (params.horizonUrl ?? getNetworkConfig(network).horizonUrl).replace(/\/+$/, '');
  const keypair = params.keypair;
  if (!keypair) {
    throw TrustFlowError.validation('keypair', 'Required to fund the new account');
  }

  const existing = await fetchAccountInfo(params.publicKey, network, undefined, params.horizonUrl, params.timeoutMs);
  if (existing.isActive) {
    throw new AccountAlreadyExistsError(params.publicKey);
  }

  const sourcePublicKey = keypair.publicKey();
  const sourceInfo = await fetchAccountInfo(sourcePublicKey, network, undefined, params.horizonUrl, params.timeoutMs);
  if (!sourceInfo.isActive) {
    throw TrustFlowError.accountNotFound(sourcePublicKey);
  }

  const networkConfig = getNetworkConfig(network);
  const account = new Account(sourcePublicKey, sourceInfo.sequenceNumber);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: networkConfig.passphrase,
  })
    .addOperation(
      Operation.createAccount({
        destination: params.publicKey,
        startingBalance: params.startingBalance,
      }),
    )
    .setTimeout(60)
    .build();
  tx.sign(keypair);

  return submitTransaction(tx.toXDR(), horizonUrl, undefined, params.submitTimeoutMs ?? params.timeoutMs);
}

/** Options for {@link mergeAccount}. */
export interface MergeAccountOptions extends AccountOperationOptions {
  /** Keypair for the source account (the one being merged away). */
  keypair?: Keypair;
  /** Set to false to suppress the off-chain data warning. */
  warnOnOffChainDataLoss?: boolean;
  /** Optional request timeout for the submission. */
  submitTimeoutMs?: number;
}

/**
 * Merges `sourcePublicKey` into `destinationPublicKey` on-chain.
 *
 * **Warning:** merging is one-way and also orphans any off-chain profile or
 * reputation data tied to `sourcePublicKey`. The helper emits a console
 * warning before submitting so callers cannot miss that consequence.
 *
 * @param params - Source and destination public keys, plus optional signing keypair
 * @returns The submitted transaction
 */
export async function mergeAccount(
  params: {
    sourcePublicKey: string;
    destinationPublicKey: string;
  } & MergeAccountOptions,
): Promise<SubmittedTx> {
  assertStellarAddress(params.sourcePublicKey, 'sourcePublicKey');
  assertStellarAddress(params.destinationPublicKey, 'destinationPublicKey');
  if (params.sourcePublicKey === params.destinationPublicKey) {
    throw TrustFlowError.validation('destinationPublicKey', 'must differ from sourcePublicKey');
  }

  const network = params.network ?? 'TESTNET';
  const horizonUrl = (params.horizonUrl ?? getNetworkConfig(network).horizonUrl).replace(/\/+$/, '');
  const keypair = params.keypair;
  if (!keypair) {
    throw TrustFlowError.validation('keypair', 'Required to sign the merge operation');
  }

  if (params.warnOnOffChainDataLoss !== false) {
    console.warn(
      `mergeAccount: merging ${params.sourcePublicKey} into ${params.destinationPublicKey} is one-way ` +
        `and forfeits the source account's off-chain profile/reputation data. That history cannot be recovered.`,
    );
  }

  const sourceInfo = await fetchAccountInfo(
    params.sourcePublicKey,
    network,
    undefined,
    params.horizonUrl,
    params.timeoutMs,
  );
  if (!sourceInfo.isActive) {
    throw TrustFlowError.accountNotFound(params.sourcePublicKey);
  }

  const networkConfig = getNetworkConfig(network);
  const account = new Account(params.sourcePublicKey, sourceInfo.sequenceNumber);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: networkConfig.passphrase,
  })
    .addOperation(
      Operation.accountMerge({
        destination: params.destinationPublicKey,
      }),
    )
    .setTimeout(60)
    .build();
  tx.sign(keypair);

  return submitTransaction(tx.toXDR(), horizonUrl, undefined, params.submitTimeoutMs ?? params.timeoutMs);
}
