import { useState, useEffect, useCallback, useRef } from 'react';
import type { TrustFlowEscrowClient } from '../escrow/client';
import type { EscrowState } from '../types/index';

export interface UseEscrowStatusOptions {
  /** How often the subscription polls for new events, in ms. Defaults to 5000. */
  pollIntervalMs?: number;
}

export interface UseEscrowStatusResult {
  escrow: EscrowState | null;
  loading: boolean;
  error: string | null;
  refetch: () => Promise<void>;
}

/**
 * React hook that subscribes to a live escrow's status, managing subscription
 * lifecycle, reconnect, and loading/error state automatically.
 *
 * The subscription is torn down on unmount (and in React StrictMode's
 * double-invoke: each effect cleanup tears down the subscription started in
 * that render cycle, so the final mount always has exactly one live
 * subscription).
 *
 * @param client   - A `TrustFlowEscrowClient` instance
 * @param escrowId - ID of the escrow to watch; changing this value re-subscribes
 * @param options  - Optional poll interval override
 *
 * @example
 * ```tsx
 * const { escrow, loading, error, refetch } = useEscrowStatus(escrowClient, escrowId);
 * if (loading) return <Spinner />;
 * if (error) return <Error message={error} />;
 * return <EscrowCard escrow={escrow} onRefresh={refetch} />;
 * ```
 */
export function useEscrowStatus(
  client: TrustFlowEscrowClient,
  escrowId: string,
  options: UseEscrowStatusOptions = {},
): UseEscrowStatusResult {
  const { pollIntervalMs = 5000 } = options;

  const [escrow, setEscrow] = useState<EscrowState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Prevent stale closures from touching state after unmount or escrowId change.
  const mountedRef = useRef(true);
  // Incremented on each effect run so stale async callbacks can self-cancel.
  const fetchGenRef = useRef(0);

  // Stable refetch: fetches the current state without triggering a re-subscription.
  const refetch = useCallback(async () => {
    const gen = ++fetchGenRef.current;
    if (!mountedRef.current) return;
    setLoading(true);
    setError(null);
    try {
      const result = await client.getEscrow(escrowId);
      if (!mountedRef.current || gen !== fetchGenRef.current) return;
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setEscrow(result.data ?? null);
    } catch (e) {
      if (!mountedRef.current || gen !== fetchGenRef.current) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mountedRef.current && gen === fetchGenRef.current) {
        setLoading(false);
      }
    }
  }, [client, escrowId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!escrowId) return;

    // Reset state whenever escrowId changes.
    setEscrow(null);
    setLoading(true);
    setError(null);

    let unsubscribe: (() => void) | undefined;

    // Initial fetch, then subscribe for live updates.
    const init = async () => {
      const gen = ++fetchGenRef.current;
      try {
        const result = await client.getEscrow(escrowId);
        if (!mountedRef.current || gen !== fetchGenRef.current) return;
        if (!result.ok) {
          setError(result.error);
          setLoading(false);
          return;
        }
        setEscrow(result.data ?? null);
        setLoading(false);
      } catch (e) {
        if (!mountedRef.current || gen !== fetchGenRef.current) return;
        setError(e instanceof Error ? e.message : String(e));
        setLoading(false);
        return;
      }

      // Subscribe for incremental event-driven updates after the initial fetch.
      if (!mountedRef.current || gen !== fetchGenRef.current) return;
      unsubscribe = client.subscribe(
        { escrowId, pollIntervalMs },
        (_event) => {
          if (!mountedRef.current) return;
          // Each event means the escrow state may have changed: re-fetch the
          // canonical state rather than attempting to patch it locally, keeping
          // the hook's view consistent with the server.
          void client.getEscrow(escrowId).then((result) => {
            if (!mountedRef.current) return;
            if (result.ok) setEscrow(result.data ?? null);
          });
        },
      );
    };

    void init();

    return () => {
      unsubscribe?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, escrowId, pollIntervalMs]);

  return { escrow, loading, error, refetch };
}
