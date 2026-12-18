export { AccountManager, ACCOUNT_SNAPSHOT_VERSION } from './manager';
export {
  createAccount,
  listTransactionHistory,
  mergeAccount,
  watchBalance,
} from './operations';
export type {
  AccountOperationOptions,
  CreateAccountOptions,
  HistoryOperation,
  ListTransactionHistoryOptions,
  MergeAccountOptions,
  TransactionHistoryEntry,
  WatchBalanceOptions,
} from './operations';
export type {
  AccountChangeEvent,
  AccountChangeListener,
  AccountContext,
  AccountManagerSnapshot,
  AccountOptions,
  AccountPatch,
  AccountRole,
  AccountSnapshot,
  AddAccountInput,
} from './types';
export { AccountAlreadyExistsError, TrustFlowError } from '../errors';
