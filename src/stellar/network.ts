import { logger } from '../utils/logger';

export type StellarNetwork = 'TESTNET' | 'MAINNET' | 'FUTURENET' | 'LOCALNET';

export interface StellarNetworkConfig {
  horizonUrl: string;
  rpcUrl: string;
  passphrase: string;
}

/** Represents the health status of an RPC endpoint. */
export interface RpcEndpointHealth {
  url: string;
  healthy: boolean;
  lastCheckTime?: number;
  consecutiveFailures: number;
}

/** Options for NetworkManager health checks. */
export interface HealthCheckOptions {
  intervalMs?: number;
  timeoutMs?: number;
}

/** Manages multiple RPC endpoints with automatic failover and health checks. */
export class NetworkManager {
  private endpoints: Map<string, RpcEndpointHealth> = new Map();
  private currentIndex = 0;
  private healthCheckTimer?: ReturnType<typeof setInterval>;
  private readonly healthCheckIntervalMs: number;
  private readonly healthCheckTimeoutMs: number;

  constructor(rpcUrls: string[], options: HealthCheckOptions = {}) {
    if (!rpcUrls || rpcUrls.length === 0) {
      throw new Error('At least one RPC URL is required');
    }

    this.healthCheckIntervalMs = options.intervalMs ?? 30000;
    this.healthCheckTimeoutMs = options.timeoutMs ?? 5000;

    rpcUrls.forEach((url) => {
      this.endpoints.set(url, {
        url,
        healthy: true,
        consecutiveFailures: 0,
      });
    });
  }

  /**
   * Get the current healthy RPC endpoint URL.
   * Uses round-robin selection among healthy endpoints.
   */
  getCurrentRpcUrl(): string {
    const endpointArray = Array.from(this.endpoints.values());
    const healthyEndpoints = endpointArray.filter((ep) => ep.healthy);

    if (healthyEndpoints.length === 0) {
      logger.warn('No healthy RPC endpoints available, using first endpoint');
      return endpointArray[0].url;
    }

    const endpoint = healthyEndpoints[this.currentIndex % healthyEndpoints.length];
    this.currentIndex += 1;
    return endpoint.url;
  }

  /**
   * Report a failure on an RPC endpoint and trigger failover if needed.
   */
  reportFailure(url: string): void {
    const endpoint = this.endpoints.get(url);
    if (!endpoint) return;

    endpoint.consecutiveFailures += 1;
    const failureThreshold = 3;

    if (endpoint.consecutiveFailures >= failureThreshold) {
      endpoint.healthy = false;
      logger.warn(
        `RPC endpoint ${url} marked unhealthy after ${endpoint.consecutiveFailures} failures`,
      );
    }
  }

  /**
   * Report a success on an RPC endpoint (recovery).
   */
  reportSuccess(url: string): void {
    const endpoint = this.endpoints.get(url);
    if (!endpoint) return;

    if (endpoint.consecutiveFailures > 0) {
      logger.info(`RPC endpoint ${url} recovered after ${endpoint.consecutiveFailures} failures`);
    }
    endpoint.consecutiveFailures = 0;
    endpoint.healthy = true;
    endpoint.lastCheckTime = Date.now();
  }

  /**
   * Start periodic health checks on all RPC endpoints.
   */
  startHealthChecks(): void {
    if (this.healthCheckTimer) return;

    this.performHealthCheck();
    this.healthCheckTimer = setInterval(() => {
      this.performHealthCheck();
    }, this.healthCheckIntervalMs);
  }

  /**
   * Perform health check on all RPC endpoints.
   */
  private performHealthCheck(): void {
    const endpoints = Array.from(this.endpoints.values());

    for (const endpoint of endpoints) {
      this.checkEndpointHealth(endpoint);
    }
  }

  /**
   * Check if a single RPC endpoint is healthy by making a simple RPC call.
   */
  private async checkEndpointHealth(endpoint: RpcEndpointHealth): Promise<void> {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), this.healthCheckTimeoutMs);

      const response = await fetch(`${endpoint.url}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'getHealth',
        }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (response.ok) {
        this.reportSuccess(endpoint.url);
      } else {
        this.reportFailure(endpoint.url);
      }
    } catch (error) {
      this.reportFailure(endpoint.url);
    }
  }

  /**
   * Stop periodic health checks.
   */
  stopHealthChecks(): void {
    if (this.healthCheckTimer) {
      clearInterval(this.healthCheckTimer);
      this.healthCheckTimer = undefined;
    }
  }

  /**
   * Get health status of all endpoints.
   */
  getHealthStatus(): RpcEndpointHealth[] {
    return Array.from(this.endpoints.values());
  }

  /**
   * Destroy the network manager and clean up resources.
   */
  destroy(): void {
    this.stopHealthChecks();
    this.endpoints.clear();
  }
}

/**
 * Well-known Stellar network configurations.
 *
 * **Important — passphrase staleness:** These passphrases are build-time
 * constants. The Stellar testnet (and futurenet) can be reset by SDF, and a
 * reset _may_ change the passphrase. If you are using `TESTNET` or `FUTURENET`
 * and see `tx_bad_auth` errors after an SDK upgrade (or after a known network
 * reset), your cached/pre-signed transactions were signed with the previous
 * passphrase and must be re-signed.
 *
 * To guard against this, call {@link fetchNetworkPassphrase} to retrieve the
 * live passphrase from your configured RPC endpoint and compare it with
 * `NETWORKS[network].passphrase` before signing, or use
 * {@link validateNetworkPassphrase} as a one-step check.
 */
export const NETWORKS: Record<StellarNetwork, StellarNetworkConfig> = {
  MAINNET: {
    horizonUrl: 'https://horizon.stellar.org',
    rpcUrl: 'https://soroban.stellar.org',
    passphrase: 'Public Global Stellar Network ; September 2015',
  },
  TESTNET: {
    horizonUrl: 'https://horizon-testnet.stellar.org',
    rpcUrl: 'https://soroban-testnet.stellar.org',
    // Verify against the live RPC with fetchNetworkPassphrase() after any
    // known testnet reset, or if you observe tx_bad_auth on a fresh network.
    passphrase: 'Test SDF Network ; September 2015',
  },
  FUTURENET: {
    horizonUrl: 'https://horizon-futurenet.stellar.org',
    rpcUrl: 'https://rpc-futurenet.stellar.org',
    passphrase: 'Test SDF Future Network ; October 2022',
  },
  LOCALNET: {
    horizonUrl: 'http://localhost:8000',
    rpcUrl: 'http://localhost:8000/rpc',
    passphrase: 'Standalone Network ; February 2017',
  },
};

/** @deprecated Use {@link NETWORKS}; retained as the original canonical name. */
export const NETWORK_CONFIGS = NETWORKS;

export function getNetworkConfig(network: StellarNetwork) {
  return NETWORKS[network];
}

/**
 * Returns the well-known network whose canonical `rpcUrl` hostname matches
 * `rpcUrl`, or `undefined` when the URL is custom / unrecognised.
 *
 * Only the hostname is compared so that path variations (e.g. `/rpc` vs root)
 * and protocol differences do not cause false negatives.
 */
export function inferNetworkFromRpcUrl(rpcUrl: string): StellarNetworkConfig | undefined {
  let hostname: string;
  try {
    hostname = new URL(rpcUrl).hostname;
  } catch {
    return undefined;
  }
  return Object.values(NETWORKS).find((cfg) => {
    try {
      return new URL(cfg.rpcUrl).hostname === hostname;
    } catch {
      return false;
    }
  });
}

/**
 * Checks whether `rpcUrl` and `networkPassphrase` belong to the same
 * well-known Stellar network.  Returns `true` (no mismatch detected) when
 * either value is unrecognised — the check is advisory, not authoritative.
 */
export function rpcUrlMatchesPassphrase(rpcUrl: string, networkPassphrase: string): boolean {
  const inferredNetwork = inferNetworkFromRpcUrl(rpcUrl);
  if (!inferredNetwork) return true; // unknown / custom endpoint — can't judge
  return inferredNetwork.passphrase === networkPassphrase;
}

/**
 * Fetches the live network passphrase from a Stellar RPC endpoint via the
 * JSON-RPC `getNetwork` method.
 *
 * Use this to verify that the build-time constant in {@link NETWORKS} matches
 * the passphrase the network is currently advertising — especially on TESTNET
 * and FUTURENET after a known network reset.
 *
 * @param rpcUrl - Stellar RPC endpoint URL (e.g. `NETWORKS.TESTNET.rpcUrl`)
 * @param timeoutMs - Per-request timeout in milliseconds (default: 10 000)
 * @returns The live network passphrase string
 * @throws {Error} when the fetch fails, times out, or the RPC response is malformed
 *
 * @example
 * ```typescript
 * const live = await fetchNetworkPassphrase(NETWORKS.TESTNET.rpcUrl);
 * if (live !== NETWORKS.TESTNET.passphrase) {
 *   console.warn('Testnet passphrase has changed — re-sign any cached transactions');
 * }
 * ```
 */
export async function fetchNetworkPassphrase(
  rpcUrl: string,
  timeoutMs = 10_000,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getNetwork', params: [] }),
      signal: controller.signal,
    });
  } catch (err: unknown) {
    clearTimeout(timer);
    const isAbort =
      err instanceof Error && (err.name === 'AbortError' || err.message.includes('abort'));
    throw new Error(
      isAbort
        ? `fetchNetworkPassphrase: request to ${rpcUrl} timed out after ${timeoutMs}ms`
        : `fetchNetworkPassphrase: network request failed — ${String(err)}`,
    );
  }
  clearTimeout(timer);

  if (!response.ok) {
    throw new Error(
      `fetchNetworkPassphrase: RPC returned HTTP ${response.status} from ${rpcUrl}`,
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error(`fetchNetworkPassphrase: could not parse JSON response from ${rpcUrl}`);
  }

  const passphrase =
    body != null &&
    typeof body === 'object' &&
    'result' in body &&
    body.result != null &&
    typeof body.result === 'object' &&
    'passphrase' in body.result &&
    typeof (body.result as Record<string, unknown>).passphrase === 'string'
      ? (body.result as { passphrase: string }).passphrase
      : undefined;

  if (!passphrase) {
    throw new Error(
      `fetchNetworkPassphrase: unexpected response shape from ${rpcUrl} — missing result.passphrase`,
    );
  }

  return passphrase;
}

/**
 * Fetches the live network passphrase for `rpcUrl` and compares it against
 * `expectedPassphrase`.
 *
 * Returns `{ match: true }` when they agree, or
 * `{ match: false, livePassphrase, expectedPassphrase }` when they differ —
 * which signals that the SDK's build-time constant is stale and any
 * transactions signed with `expectedPassphrase` will fail `tx_bad_auth`.
 *
 * @param rpcUrl - Stellar RPC endpoint URL
 * @param expectedPassphrase - The passphrase you are using to sign transactions
 *   (typically `NETWORKS[network].passphrase`)
 * @param timeoutMs - Per-request timeout passed to {@link fetchNetworkPassphrase}
 *
 * @example
 * ```typescript
 * const result = await validateNetworkPassphrase(
 *   NETWORKS.TESTNET.rpcUrl,
 *   NETWORKS.TESTNET.passphrase,
 * );
 * if (!result.match) {
 *   throw new Error(
 *     `Stale passphrase detected. Expected "${result.expectedPassphrase}", ` +
 *     `live network uses "${result.livePassphrase}".`
 *   );
 * }
 * ```
 */
export async function validateNetworkPassphrase(
  rpcUrl: string,
  expectedPassphrase: string,
  timeoutMs?: number,
): Promise<
  | { match: true }
  | { match: false; livePassphrase: string; expectedPassphrase: string }
> {
  const livePassphrase = await fetchNetworkPassphrase(rpcUrl, timeoutMs);
  if (livePassphrase === expectedPassphrase) {
    return { match: true };
  }
  return { match: false, livePassphrase, expectedPassphrase };
}
