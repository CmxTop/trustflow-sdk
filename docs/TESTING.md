# Testing Guide for TrustFlow SDK

The `@trustflow/sdk/testing` subpath provides consumer-facing test doubles, fakes, and fixture builders for deterministic offline testing of applications integrating with the TrustFlow Protocol.

## Installation / Import

Import test utilities directly from the dedicated `@trustflow/sdk/testing` entry point:

```typescript
import {
  createMockTrustFlowClient,
  createMockEscrowClient,
  createMockJurorClient,
  createMockHorizonServer,
  createMockSorobanServer,
  MockWalletAdapter,
  buildMockEscrow,
  buildMockEscrowState,
  buildMockContractEvent,
  isValidScVal,
  toBeValidScVal,
} from "@trustflow/sdk/testing";
```

## Type-Safe Client Mocks (Jest & Vitest)

`createMockTrustFlowClient`, `createMockEscrowClient`, and `createMockJurorClient` produce complete, framework-agnostic mocks typed against `PublicInterface<T>` of the real client classes (`TrustFlowClient`, `TrustFlowEscrowClient`, `JurorClient`). Any public method change on a real client fails `tsc` in CI so mocks never drift.

### Jest Example

```typescript
import { createMockTrustFlowClient, createMockEscrowClient } from '@trustflow/sdk/testing';

it('releases an escrow and reads balance', async () => {
  const getBalance = jest.fn().mockResolvedValue('250.0000000');
  const releaseEscrow = jest.fn().mockResolvedValue({
    ok: true as const,
    data: { txHash: 'a'.repeat(64) },
  });

  const client = createMockTrustFlowClient({ getBalance });
  const escrowClient = createMockEscrowClient({ releaseEscrow });

  expect(await client.getBalance('G...')).toBe('250.0000000');
  const res = await escrowClient.releaseEscrow('esc-1', 'G...');
  expect(res).toEqual({ ok: true, data: { txHash: 'a'.repeat(64) } });
  expect(releaseEscrow).toHaveBeenCalledWith('esc-1', 'G...');
});
```

### Vitest Example

```typescript
import { describe, expect, it, vi } from 'vitest';
import { createMockJurorClient } from '@trustflow/sdk/testing';

describe('juror flow', () => {
  it('casts a mocked juror vote', async () => {
    const vote = vi.fn().mockResolvedValue({
      ok: true as const,
      data: {
        txHash: 'b'.repeat(64),
        disputeId: 'dsp-1',
        jurorAddress: 'G...',
        encrypted: false,
      },
    });

    const jurorClient = createMockJurorClient({ vote });
    const result = await jurorClient.vote({
      disputeId: 'dsp-1',
      jurorAddress: 'G...',
      vote: { encrypted: false, choice: 'approve' },
    });

    expect(result.ok).toBe(true);
    expect(vote).toHaveBeenCalledTimes(1);
  });
});
```

## Dependency Injection Seams

`TrustFlowClient` supports dependency injection of mock servers via `ClientConfig`:

```typescript
import { TrustFlowClient } from "@trustflow/sdk";
import { createMockHorizonServer, createMockSorobanServer } from "@trustflow/sdk/testing";

const mockHorizon = createMockHorizonServer({ balanceXLM: "150.0" });
const mockSoroban = createMockSorobanServer({ minResourceFee: "10000" });

const client = new TrustFlowClient({
  contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
  horizonServer: mockHorizon as any,
  rpcServer: mockSoroban as any,
});

const balance = await client.getBalance("G...");
console.log("Mock Balance:", balance); // "150.0"
```

## Mock Wallet Adapter

Simulate user wallet connections and transaction signatures in headless unit/integration tests without browser extensions:

```typescript
import { MockWalletAdapter } from "@trustflow/sdk/testing";

const wallet = new MockWalletAdapter("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF");
const address = await wallet.connect();
const signedXdr = await wallet.signTransaction("AAAA-xdr...");
```

## Fixture Builders

Build test escrow records and contract events with safe defaults and partial overrides:

```typescript
import { buildMockEscrow, buildMockEscrowState } from "@trustflow/sdk/testing";

const escrow = buildMockEscrow({ amount: 50_000_000n });
const gigState = buildMockEscrowState({ status: "disputed" });
```

## Jest ScVal Matcher

Assert that encoded arguments conform to Stellar XDR `ScVal` structures:

```typescript
import { toBeValidScVal } from "@trustflow/sdk/testing";

expect.extend({ toBeValidScVal });

test("encodes contract args correctly", () => {
  const arg = nativeToScVal(100n, { type: "i128" });
  expect(arg).toBeValidScVal();
});
```


## Browser Automation & Wallet Rejection (Issue #478)

### Simulating User Rejection

`MockWalletAdapter` supports simulating user rejections matching Freighter's error behavior:

```ts
import { MockWalletAdapter } from '@trustflow/sdk/testing';

const wallet = new MockWalletAdapter();
wallet.rejectNext('User declined transaction');

await expect(wallet.signTransaction(xdr)).rejects.toThrow('User declined transaction');
```

### Headless Browser Injection (Playwright & Cypress)

You can inject a mock `window.freighter` provider before any page script executes in Playwright:

```ts
import { test } from '@playwright/test';
import { createPlaywrightWalletScript } from '@trustflow/sdk/testing';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(createPlaywrightWalletScript({ publicKey: 'G...' }));
});
```
