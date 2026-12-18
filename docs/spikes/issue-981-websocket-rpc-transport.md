# Spike #981 — WebSocket / push-based RPC transport for event and status streaming

**Question:** Should the SDK support an alternative push-based transport (e.g. WebSocket) alongside HTTP polling for event subscriptions and transaction-status monitoring? Which providers support it, what would the internal abstraction look like, and what is the realistic latency/request-volume gain?

**Short answer:** A push-based transport would be technically beneficial, but **defer for now**. No major Soroban RPC provider exposes a stable, documented WebSocket endpoint today; the Stellar Horizon event-streaming endpoint (`/events/stream` via SSE) is available but covers only ledger events, not `getTransaction` confirmations. The request-volume gain for `AccountBalanceMonitor` would be real but modest given its 30-second default poll interval. The most impactful polling surface (`tx-pipeline` confirmation loop) is tightly scoped, fires only during active submission, and is already tuned with configurable `pollIntervalMs`/`pollAttempts`. Building and maintaining a transport-abstraction layer before provider support stabilises would add complexity without a clear payoff. Revisit when Soroban RPC WebSocket support is production-ready.

---

## Provider support survey

| Provider | WebSocket / SSE endpoint | Status |
| --- | --- | --- |
| Stellar Horizon (SDF-operated) | `GET /events/stream` (SSE) | Stable — ledger/transaction/account events only; no `getTransaction`-equivalent push |
| Soroban RPC (SDF-operated, `soroban-rpc`) | None documented | Planned but not yet in stable spec; JSON-RPC only over HTTP |
| Lobstr / Quicknode hosted RPC | JSON-RPC over HTTP only | No WebSocket endpoint advertised |
| Self-hosted soroban-rpc | Same as SDF — HTTP only | Config-level WebSocket not yet supported |
| Freighter API bridge | n/a — in-page message passing | Not applicable |

**Conclusion:** There is no stable WebSocket transport for the primary Soroban RPC methods the SDK calls (`getTransaction`, `simulateTransaction`, `sendTransaction`, `getEvents`). Horizon SSE exists for a subset of event types, but bridging it into the SDK's current transport would require a parallel code path that only helps `AccountBalanceMonitor`, not the confirmation loop.

---

## Current polling surfaces and estimated gain

### 1. `tx-pipeline` confirmation loop (`src/tx-pipeline/pipeline.ts`)

- **Mechanism:** polls `getTransaction` every `pollIntervalMs` (default 1 500 ms) for up to `pollAttempts` × `pollIntervalMs` ms.
- **Typical duration:** 3–10 polls per submission (~4.5–15 s).
- **WebSocket gain:** a push notification on transaction inclusion would eliminate all intermediate polls — potentially reducing latency to ~1 ledger close (~5–6 s) and cutting requests from ~7 to 1 per submission.
- **Blocker:** `getTransaction` has no push counterpart in any supported provider today.

### 2. `AccountBalanceMonitor` (`src/stellar/monitor.ts`)

- **Mechanism:** polls `fetchAccountInfo` every `pollIntervalMs` (default 30 000 ms).
- **WebSocket gain:** Horizon SSE's `account` event type would eliminate polling entirely for balance-change detection.
- **Practical gain:** low — the 30-second poll interval means at most 2 polls/min per monitored address. SDK consumers running many simultaneous monitors would benefit more.
- **Blocker:** partial — Horizon SSE is available, but integrating it creates a dependency on a second transport and a fallback path for environments (Node < 18, some edge runtimes) that lack native `EventSource`.

### 3. `getEvents` polling (escrow/juror event subscriptions)

- **Mechanism:** periodic `getEvents` calls to surface ledger contract events.
- **WebSocket gain:** Horizon SSE's `ledger`/`transaction` stream could reduce poll frequency.
- **Blocker:** SSE events carry ledger metadata, not decoded contract events — the SDK would still need to call `getEvents` to decode XDR, so the gain is at most a trigger-on-change optimisation rather than a full replacement.

---

## Transport abstraction sketch (for future reference)

If provider support matures, a minimal abstraction that keeps existing callers unchanged would look like:

```typescript
// src/stellar/transport.ts
export interface RpcTransport {
  /** One-shot request (maps to current HTTP polling calls). */
  request<T>(method: string, params: unknown): Promise<T>;
  /**
   * Optional push subscription. Returns an AsyncIterable of notifications,
   * or undefined when the transport does not support push for this method.
   * Callers fall back to polling when undefined.
   */
  subscribe?<T>(method: string, params: unknown): AsyncIterable<T> | undefined;
}

export const httpTransport = (rpcUrl: string): RpcTransport => ({ ... });
export const sseTransport  = (horizonUrl: string): RpcTransport => ({ ... });
```

The confirmation loop and balance monitor would call `transport.subscribe(...)` and fall back to their existing poll loops if `undefined` is returned. This keeps the HTTP path unchanged and adds the push path incrementally without a hard dependency on provider support.

**Migration cost if pursued later:** medium — the transport interface would need to thread through `TrustFlowClient`, `AccountBalanceMonitor`, and the tx-pipeline. No public API surface changes; `RpcUrl` config fields remain.

---

## Recommendation

| Action | Priority |
| --- | --- |
| **Defer** WebSocket/SSE transport work until Soroban RPC WebSocket support is production-stable | Recommended |
| File a tracking issue to re-evaluate when `soroban-rpc` gains a push endpoint | Low |
| Keep `transport.ts` sketch above as a design note for whenever the work is picked up | Low |
| No code changes needed now | — |

The current polling intervals are already reasonable for the SDK's use cases. The main win (transaction confirmation latency) is blocked by provider support, not by the SDK's architecture. The abstraction sketch above documents a low-disruption path forward for when that changes.
