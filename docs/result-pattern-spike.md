# SPIKE: Result<T, E> Pattern Investigation

**Issue**: #810  
**Date**: December 18, 2026  
**Status**: Complete

## Executive Summary

The trustflow-sdk currently uses an inconsistent error handling approach across its public API. Some methods throw exceptions while others return result objects with `{ ok, data, error }`. This SPIKE investigates the current state, proposes a consistent pattern, and outlines a migration strategy.

## Current State Analysis

### Throw-Based Methods

The following public methods throw `TrustFlowError` on failure:

1. **Escrow Operations** (`src/escrow/create.ts`, `src/escrow/cancel.ts`, `src/escrow/dispute.ts`):
   - `createEscrow()` - throws on validation/contract errors
   - `cancelEscrow()` - throws on contract errors
   - `disputeEscrow()` - throws on contract errors
   - `releaseEscrow()` - throws on contract errors
   
2. **TrustFlowClient Core** (`src/client.ts`):
   - `connect()` - throws `CONNECTION_ERROR` or `NOT_FOUND`
   - `getBalance()` - throws on network/account errors
   - `getAccountInfo()` - throws `ACCOUNT_NOT_FOUND`
   - `switchNetwork()` - throws `INVALID_CONFIG`

3. **Authentication** (`src/auth/challenge.ts`):
   - `requestChallenge()` - throws on HTTP errors
   - `verifyAndGetToken()` - throws on verification failures
   - `authenticateWithWallet()` - throws on wallet connection errors

4. **Contract Invocation** (`src/contract/invoke.ts`, `src/contract/read.ts`):
   - `invokeContract()` - **returns** `{ success, ...result }` but throws on RPC transport errors
   - `readContractState()` - returns simulation outcome, throws on RPC transport errors
   - `simulateContractCall()` - returns simulation outcome, throws on RPC transport errors

### Result-Object Methods

The following methods return `{ ok, data?, error? }` or similar result objects:

1. **Contract Invocation** (`src/contract/invoke.ts`):
   - `invokeContract()` - returns `{ success: boolean, error?: string, ... }`
   
2. **TrustFlowEscrowClient** (`src/escrow/client.ts`):
   - `getGigs()` - returns `SDKResult<GigsPage>`
   - Comment in code states: "All methods return `SDKResult<T>` — no exceptions are thrown from public APIs"
   - **Note**: The `fund()` method mentioned in README.md does not exist in current codebase

3. **Storage/IPFS** (`src/storage/index.ts`):
   - `upload()` - returns `{ ok: boolean, data?: UploadResult, error?: string }`

4. **Multi-sig** (`src/escrow/multisig.ts`):
   - Operations return status objects with `{ ok, ... }` pattern

### Hybrid Approaches

Some methods use both patterns:
- `invokeContract()` returns a result object for contract-level errors but throws for RPC transport failures
- `createEscrow()` calls `invokeContract()`, examines its result object, then throws if `!result.success`

## Pattern Comparison

### Current Throw Pattern

**Pros**:
- Familiar to JavaScript/TypeScript developers
- Automatically propagates through call stack
- Try-catch provides clean error handling
- Clear control flow

**Cons**:
- Easy to forget error handling
- Harder to track which methods throw in types
- Can crash if unhandled
- No compile-time enforcement

### Result<T, E> Pattern

**Pros**:
- Explicit error handling in type system
- Cannot ignore errors (compile error)
- Functional programming style
- Popular in Rust, Go
- Composable with map/flatMap

**Cons**:
- Verbose (every call needs `if (result.ok)` check)
- Unfamiliar to some JavaScript developers
- Requires utility functions for ergonomics
- More boilerplate code

## Audit Statistics

### By Module

| Module | Throw Methods | Result Methods | Hybrid |
|--------|---------------|----------------|--------|
| `client.ts` | 8 | 0 | 0 |
| `escrow/*` | 10+ | 3 | 2 |
| `contract/*` | 2 | 3 | 1 |
| `auth/*` | 3 | 0 | 0 |
| `storage/*` | 0 | 1 | 0 |
| `wallet/*` | 2+ | 0 | 0 |
| **Total** | **~25** | **~7** | **~3** |

### By Error Type

| Error Pattern | Count | Percentage |
|---------------|-------|------------|
| Pure Throw | ~25 | 71% |
| Pure Result | ~7 | 20% |
| Hybrid | ~3 | 9% |

## Recommended Pattern

### Option A: Standardize on Throw (Recommended)

**Rationale**:
- 71% of methods already throw
- Matches JavaScript/TypeScript ecosystem conventions
- Lower migration cost
- Familiar to most developers
- Cleaner code without boilerplate

**Migration**:
1. Convert result-returning methods to throw on error
2. Update `invokeContract()` to throw instead of returning result object
3. Update `createEscrow()` to let errors propagate
4. Update documentation with clear `@throws` JSDoc tags

**Breaking Changes**: Yes, for the 20% of methods that return results

**Timeline**: 1-2 weeks for implementation, 1 month deprecation window

### Option B: Standardize on Result<T, E>

**Rationale**:
- Type-safe error handling
- Cannot accidentally ignore errors
- Functional programming style gaining popularity
- Better for server-side applications that need explicit error handling

**Migration**:
1. Create `Result<T, E>` type with helpers (`ok()`, `err()`, `map()`, `unwrap()`)
2. Wrap all throwing methods to return `Result`
3. Update 71% of codebase
4. Add comprehensive utilities for result composition

**Breaking Changes**: Yes, for 71% of the API

**Timeline**: 3-4 weeks for implementation, 2 month deprecation window

### Option C: Keep Hybrid with Clear Guidelines

**Rationale**:
- Minimal breaking changes
- Use throws for transport/infrastructure errors
- Use results for business logic errors

**Guidelines**:
- **Throw** for: network errors, configuration errors, auth failures, RPC failures
- **Return Result** for: contract-level errors, validation errors that might be expected

**Migration**:
1. Document the pattern clearly
2. Fix inconsistencies in existing hybrid methods
3. Add clear JSDoc guidelines

**Breaking Changes**: Minimal

**Timeline**: 1 week for documentation and fixes

## Recommendation

**Choose Option A (Standardize on Throw)** for the following reasons:

1. **Least Breaking Change**: Only 20% of methods need changes
2. **Ecosystem Fit**: JavaScript/TypeScript conventions favor exceptions
3. **Developer Experience**: Most familiar pattern for integrators
4. **Lower Maintenance**: No need for Result type utilities
5. **Clear Error Reporting**: Stack traces work better with throws

## Migration Plan (Option A)

### Phase 1: Deprecation (v0.3.0 → v0.4.0)

1. Add deprecation warnings to result-returning methods
2. Add new throw-based alternatives with `OrThrow` suffix
3. Update documentation to recommend new methods
4. **Duration**: 1 month

### Phase 2: Implementation (v0.4.0)

1. Update `invokeContract()` to throw on failure
2. Remove result-object handling from `createEscrow()` etc
3. Update `TrustFlowEscrowClient` to throw instead of returning `SDKResult`
4. Add comprehensive `@throws` JSDoc to all methods
5. Update all examples and README
6. **Duration**: 2 weeks

### Phase 3: Removal (v0.5.0)

1. Remove deprecated result-returning methods
2. Remove `SDKResult` type (or mark internal-only)
3. Final documentation update
4. **Duration**: 1 week

## Breaking Changes Summary

### v0.4.0 Breaking Changes

Methods that will change from returning results to throwing:

1. `TrustFlowEscrowClient.getGigs()` - will throw instead of returning `SDKResult`
2. `IPFSStorage.upload()` - will throw instead of returning `{ ok, data?, error? }`
3. `invokeContract()` - will throw on failure instead of returning `{ success: false }`

### Migration Examples

**Before (v0.3.x)**:
```typescript
const result = await escrowClient.getGigs({ status: 'active' });
if (!result.ok) {
  console.error(result.error);
  return;
}
console.log(result.data.gigs);
```

**After (v0.4.0+)**:
```typescript
try {
  const gigs = await escrowClient.getGigs({ status: 'active' });
  console.log(gigs.gigs);
} catch (error) {
  if (error instanceof TrustFlowError) {
    console.error(error.code, error.message);
  }
  throw;
}
```

## Alternatives Considered

### Never Type for Error Channel

```typescript
type Result<T> = Promise<T>; // throws on error, never returns Never
```
- Rejected: Doesn't add value over plain throws

### Discriminated Union

```typescript
type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };
```
- Rejected: Same verbosity as current SDKResult, no clear advantage

## Related Issues

- #805 - `connect()` doesn't validate contract (now throws NOT_FOUND)
- #806 - Error instanceof preservation (fixed with Object.setPrototypeOf)
- #809 - Add healthCheck() method (returns health object, doesn't throw)

## Conclusion

The current inconsistency stems from organic growth. The recommendation is to standardize on **throw-based error handling** (Option A) as it aligns with JavaScript/TypeScript conventions, requires the least migration effort, and provides the most familiar developer experience.

The migration can be done incrementally over 2 releases (v0.4.0 and v0.5.0) with clear deprecation warnings and migration guides.

---

**Next Steps**:
1. Get maintainer approval on Option A
2. Create migration tracking issue
3. Implement Phase 1 (deprecation) in next release
4. Update CONTRIBUTING.md with error handling guidelines
