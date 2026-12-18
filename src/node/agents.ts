/**
 * Node-only HTTP connection-pool factories.
 *
 * This is the SDK's `@trustflow/sdk/node` entry. It is the *only* place in the
 * package that references Node's `http` / `https` built-ins, which is what lets
 * the root, `/escrow`, `/wallet`, `/react` and `/utils` entries bundle in a
 * browser (Webpack 5, Rollup, Vite, esbuild) with no `resolve.fallback` and no
 * `node:` polyfills.
 *
 * Importing this entry in a browser bundle is a mistake: bundlers resolve
 * `http`/`https` to shims or fail, and the agents have no meaning there
 * anyway. Browser code has no equivalent concept — the browser manages its own
 * per-origin connection pool.
 *
 * The environment-agnostic half of the API (`PoolConfig`, `PoolStats`,
 * `getHttpAgentStats`, `monitorPoolHealth`, `destroyPoolAgent`) lives in the
 * root entry and is safe everywhere.
 *
 * @example
 * ```typescript
 * // server.ts / cli.ts only
 * import { createApiHttpClient } from '@trustflow/sdk/utils';
 * import { configureAxiosConnectionPool } from '@trustflow/sdk/node';
 *
 * const http = createApiHttpClient({ baseURL: 'https://api.trustflow.xyz' });
 * configureAxiosConnectionPool(http, { maxSockets: 100 });
 * ```
 */

import { Agent as HttpAgent } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import type { AxiosInstance } from 'axios';
import {
  DEFAULT_POOL_CONFIG,
  registerPoolAgent,
  destroyPoolAgent,
  type PoolConfig,
} from '../utils/connection-pool';

export type {
  PoolConfig,
  PoolStats,
  PooledAgent,
  PoolMonitorConfig,
} from '../utils/connection-pool';
export {
  DEFAULT_POOL_CONFIG,
  getHttpAgentStats,
  monitorPoolHealth,
  destroyPoolAgent,
} from '../utils/connection-pool';

/**
 * Creates a keep-alive HTTP agent with connection pooling.
 *
 * Note on `keepAliveTimeoutMs`: it is a **server**-side knob in Node
 * (`http.Server`'s `keepAliveTimeout`, the idle time before the server closes a
 * connection). A client `Agent` has no equivalent constructor option — its idle
 * sockets live until the peer closes them — so the field is accepted (callers
 * pass one config object to both agents and servers) but does not affect the
 * agent. Socket lifetime here is governed by `socketTimeoutMs` and
 * `keepAliveInitialDelayMs`.
 *
 * @param config - Overrides for {@link DEFAULT_POOL_CONFIG}
 * @returns A Node `http.Agent`
 */
export function createHttpAgent(config?: PoolConfig): HttpAgent {
  const finalConfig = { ...DEFAULT_POOL_CONFIG, ...config };

  const agent = new HttpAgent({
    keepAlive: true,
    maxSockets: finalConfig.maxSockets,
    maxFreeSockets: finalConfig.maxFreeSockets,
    timeout: finalConfig.socketTimeoutMs,
    keepAliveMsecs: finalConfig.keepAliveInitialDelayMs,
  });
  registerPoolAgent(agent);
  return agent;
}

/**
 * Creates a keep-alive HTTPS agent with connection pooling.
 *
 * See {@link createHttpAgent} for how `keepAliveTimeoutMs` is treated.
 *
 * @param config - Overrides for {@link DEFAULT_POOL_CONFIG}
 * @returns A Node `https.Agent`
 */
export function createHttpsAgent(config?: PoolConfig): HttpsAgent {
  const finalConfig = { ...DEFAULT_POOL_CONFIG, ...config };

  const agent = new HttpsAgent({
    keepAlive: true,
    maxSockets: finalConfig.maxSockets,
    maxFreeSockets: finalConfig.maxFreeSockets,
    timeout: finalConfig.socketTimeoutMs,
    keepAliveMsecs: finalConfig.keepAliveInitialDelayMs,
  });
  registerPoolAgent(agent);
  return agent;
}

// Tracks the pair installed by this helper without retaining axios instances.
const configuredAgents = new WeakMap<
  AxiosInstance,
  { httpAgent: HttpAgent; httpsAgent: HttpsAgent }
>();

/**
 * Applies keep-alive connection-pooling to an axios instance, for a
 * long-running Node process that would otherwise exhaust sockets.
 *
 * @param instance - The axios instance to configure
 * @param config - Overrides for {@link DEFAULT_POOL_CONFIG}
 */

export function configureAxiosConnectionPool(instance: AxiosInstance, config?: PoolConfig): void {
  const previous = configuredAgents.get(instance);
  if (previous) {
    // Reconfiguration must not leave the old pair registered indefinitely.
    destroyPoolAgent(previous.httpAgent);
    destroyPoolAgent(previous.httpsAgent);
  }

  const httpAgent = createHttpAgent(config);
  const httpsAgent = createHttpsAgent(config);
  instance.defaults.httpAgent = httpAgent;
  instance.defaults.httpsAgent = httpsAgent;
  configuredAgents.set(instance, { httpAgent, httpsAgent });
}

/**
 * Process-wide shared keep-alive agent pair.
 *
 * All `TrustFlowClient` instances created in the same Node process share these
 * agents by default (via {@link applySharedAgents}), so TCP connections are
 * reused across clients rather than each client opening its own pool.  The
 * agents are created lazily on first access and are never destroyed
 * automatically — call {@link destroySharedAgents} at process exit or in tests
 * that need a clean slate.
 */
let _sharedHttp: HttpAgent | undefined;
let _sharedHttps: HttpsAgent | undefined;

function getSharedHttpAgent(): HttpAgent {
  if (!_sharedHttp) {
    _sharedHttp = createHttpAgent();
  }
  return _sharedHttp;
}

function getSharedHttpsAgent(): HttpsAgent {
  if (!_sharedHttps) {
    _sharedHttps = createHttpsAgent();
  }
  return _sharedHttps;
}

/**
 * Applies the process-wide shared keep-alive agents to an axios instance.
 *
 * Call this once per `TrustFlowClient` (or any axios instance) created in a
 * Node process to prevent each instance from opening its own TCP connection
 * pool.  Existing per-instance agents installed by
 * {@link configureAxiosConnectionPool} are **not** destroyed — this helper is
 * intended for instances that have no agent configured yet.
 *
 * @param instance - The axios instance to configure
 *
 * @example
 * ```typescript
 * import { createApiHttpClient } from '@trustflow/sdk/utils';
 * import { applySharedAgents } from '@trustflow/sdk/node';
 *
 * const http = createApiHttpClient({ baseURL: 'https://api.trustflow.xyz' });
 * applySharedAgents(http);
 * ```
 */
export function applySharedAgents(instance: AxiosInstance): void {
  instance.defaults.httpAgent = getSharedHttpAgent();
  instance.defaults.httpsAgent = getSharedHttpsAgent();
}

/**
 * Destroys the process-wide shared agents and removes them from the pool
 * registry.  Subsequent calls to {@link applySharedAgents} will create a new
 * pair.  Useful in tests or at process exit to release sockets cleanly.
 */
export function destroySharedAgents(): void {
  if (_sharedHttp) {
    destroyPoolAgent(_sharedHttp);
    _sharedHttp = undefined;
  }
  if (_sharedHttps) {
    destroyPoolAgent(_sharedHttps);
    _sharedHttps = undefined;
  }
}
