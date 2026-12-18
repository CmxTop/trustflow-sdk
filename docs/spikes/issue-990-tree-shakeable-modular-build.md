# Spike #990 — Tree-shakeable, fully modular SDK build

**Question:** Would restructuring the SDK into a more granular, tree-shakeable module layout (or separate sub-packages) meaningfully reduce bundle size for consumers who only need a small subset of functionality? Is there real demand for this, and what would it cost to implement?

**Short answer:** The SDK already ships `sideEffects: false` and eight named sub-path exports (`./escrow`, `./wallet`, `./contract`, `./react`, `./utils`, `./node`, `./testing`, `./react`). For the largest bundle-size-sensitive use case — a lightweight wallet-connect widget — the sub-path approach already works. The root barrel (`src/index.ts`) intentionally re-exports everything for apps that need it; that's not a defect to fix. The main remaining wins are (a) one or two new fine-grained sub-paths for consumers who currently import from root just to get `retry` or `format` helpers, and (b) ensuring every new module added to `src/index.ts` has a matching sub-path before the next minor release. A full separate-package restructure is **not recommended** at this time: the migration cost is high, there is no validated consumer demand for it, and the bundle-size wins are largely already available through sub-paths.

---

## How the current build is structured

| Property | Current state |
| --- | --- |
| `sideEffects` | `false` — bundlers can tree-shake any named import |
| Sub-path exports | `.`, `./react`, `./escrow`, `./wallet`, `./utils`, `./node`, `./testing`, `./contract` |
| Format | Dual CJS (`dist/index.js`) + ESM (`dist/index.mjs`) per entry |
| Root barrel | `src/index.ts` re-exports ~50 symbols across all modules |

Because `sideEffects: false` is already set, any bundler that supports it (Webpack 4+, Rollup, esbuild, Vite) can eliminate unused exports from the root entry automatically, as long as the consuming app does not import from `'@trustflow/sdk'` with a wildcard (`import * as SDK from ...`) and does not use the CommonJS build.

---

## Bundle-size breakdown (root entry, SDK-own code only, `@stellar/stellar-sdk` / `axios` / `zod` external)

These figures were estimated by tracing `src/index.ts` import edges and cross-referencing the per-module measurements from spike #736 (which used esbuild metafiles). They are approximations; a full `npm run size:report` run would refine them.

| Module group | Approx. min size | % of root bundle (~62 KB) | Already sub-path? |
| --- | --- | --- | --- |
| `escrow/*` + `juror/*` + `profile/*` | ~18 KB | 29% | ✅ `./escrow` |
| `contract/*` (spec parser + bindings) | ~19 KB | 31% | ✅ `./contract` |
| `wallet/*` | ~4 KB | 6% | ✅ `./wallet` |
| `auth/*` + `stellar/*` | ~7 KB | 11% | ❌ no sub-path yet |
| `utils/*` (all helpers) | ~6 KB | 10% | ✅ `./utils` (partial) |
| `tx-pipeline/*` | ~3 KB | 5% | ❌ no sub-path yet |
| `types`, `constants`, `errors`, `schemas` | ~5 KB | 8% | ❌ (types are zero-cost; schemas add ~1 KB runtime) |

**Key finding:** a wallet-connect widget that imports only from `@trustflow/sdk/wallet` already pays ~4 KB (SDK own code). The 62 KB root bundle is only relevant to apps that import from the root entry without a bundler that tree-shakes, or in SSR/Node contexts where the CJS build is used.

---

## Demand assessment

| Consumer profile | Does a large root bundle hurt them? | Current mitigation |
| --- | --- | --- |
| Full-featured dApp (escrow + wallet + profile) | No — they need most of the bundle | Root entry is correct |
| Wallet-connect widget only | Yes if they use the root entry | Sub-path `./wallet` already works |
| Server-side Node script | Moderate — CJS doesn't tree-shake | `./node` sub-path; switch to ESM |
| Testing harness | No | `./testing` sub-path |

No confirmed reports from current consumers asking for smaller bundles beyond what the existing sub-paths already provide. Issue #990 describes the concern as "speculative" and explicitly asks for validation before proceeding — there is no validated demand.

---

## What a "fully modular" restructure would require

### Option A — Add missing fine-grained sub-paths (low cost, non-breaking)

Add `./auth`, `./stellar`, and `./tx-pipeline` as named sub-path exports in `package.json` and the tsup config. No consumer-facing breaking changes; existing imports keep working.

**Cost:** ~1 day. Recommended.

### Option B — Replace the root barrel with selective re-exports (medium cost, non-breaking)

Audit `src/index.ts` and remove any re-export that is fully covered by a sub-path. Apps that relied on the root barrel for those symbols would need to update imports only if they did not have a bundler with `sideEffects: false` support — which is rare in 2024+.

**Cost:** ~2 days + communication of import path changes. Deferred — low payoff given existing tree-shaking support.

### Option C — Separate npm sub-packages (high cost, breaking)

Split into `@trustflow/sdk-core`, `@trustflow/sdk-escrow`, `@trustflow/sdk-wallet`, etc. This is a semver-breaking change, requires publishing multiple packages, and complicates version alignment. The bundle-size win over Option A is marginal because the packages would still depend on the same `@stellar/stellar-sdk` peer (~280 KB brotli), which dominates the shipped bundle for any consumer.

**Cost:** 1–2 sprints + major-version release + consumer migration guide. **Not recommended.**

---

## Recommendation

| Action | Priority | Effort |
| --- | --- | --- |
| Add `./auth`, `./stellar`, `./tx-pipeline` sub-paths | Medium | ~1 day |
| Document sub-path usage in QUICKSTART.md | Low | ~2 hours |
| Audit new modules for sub-path coverage before each minor release | Low | Ongoing (~30 min/release) |
| Full separate-package restructure | Defer indefinitely | High |

The SDK is already in good shape for tree-shaking. The practical next step is filling the sub-path gaps (Option A), not a structural overhaul.
