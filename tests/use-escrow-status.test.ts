/**
 * Tests for useEscrowStatus hook.
 *
 * Uses a manual mock of TrustFlowEscrowClient so the hook can be exercised
 * without a real Soroban RPC. renderHook from @testing-library/react is used
 * to run hooks in a minimal React tree.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useEscrowStatus } from '../src/hooks/useEscrowStatus';
import type { TrustFlowEscrowClient } from '../src/escrow/client';
import type { EscrowState } from '../src/types/index';

function makeEscrow(overrides: Partial<EscrowState> = {}): EscrowState {
  return {
    id: 'esc-1',
    status: 'PENDING',
    depositor: 'GDEPOSITOR',
    beneficiary: 'GBENEFICIARY',
    amountStroops: 50_000_000n,
    createdAt: Date.now(),
    ...overrides,
  } as EscrowState;
}

function makeClient(overrides: Partial<TrustFlowEscrowClient> = {}): TrustFlowEscrowClient {
  return {
    getEscrow: vi.fn().mockResolvedValue({ ok: true, data: makeEscrow() }),
    subscribe: vi.fn().mockReturnValue(() => {}),
    ...overrides,
  } as unknown as TrustFlowEscrowClient;
}

describe('useEscrowStatus', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

  it('starts with loading:true then populates escrow', async () => {
    const client = makeClient();
    const { result } = renderHook(() => useEscrowStatus(client, 'esc-1'));

    expect(result.current.loading).toBe(true);
    expect(result.current.escrow).toBeNull();

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.escrow).not.toBeNull();
    expect(result.current.error).toBeNull();
  });

  it('sets error when getEscrow returns ok:false', async () => {
    const client = makeClient({
      getEscrow: vi.fn().mockResolvedValue({ ok: false, error: 'not found' }),
    });
    const { result } = renderHook(() => useEscrowStatus(client, 'esc-1'));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe('not found');
    expect(result.current.escrow).toBeNull();
  });

  it('sets error when getEscrow throws', async () => {
    const client = makeClient({
      getEscrow: vi.fn().mockRejectedValue(new Error('network failure')),
    });
    const { result } = renderHook(() => useEscrowStatus(client, 'esc-1'));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe('network failure');
  });

  it('calls subscribe after initial fetch', async () => {
    const client = makeClient();
    renderHook(() => useEscrowStatus(client, 'esc-1'));

    await waitFor(() => expect(client.subscribe).toHaveBeenCalledOnce());
    expect(client.subscribe).toHaveBeenCalledWith(
      expect.objectContaining({ escrowId: 'esc-1' }),
      expect.any(Function),
    );
  });

  it('calls the unsubscribe function on unmount', async () => {
    const unsubscribe = vi.fn();
    const client = makeClient({ subscribe: vi.fn().mockReturnValue(unsubscribe) });
    const { unmount } = renderHook(() => useEscrowStatus(client, 'esc-1'));

    await waitFor(() => expect(client.subscribe).toHaveBeenCalled());
    unmount();
    expect(unsubscribe).toHaveBeenCalled();
  });

  it('re-subscribes when escrowId changes', async () => {
    const unsubscribe = vi.fn();
    const client = makeClient({ subscribe: vi.fn().mockReturnValue(unsubscribe) });
    const { rerender } = renderHook(
      ({ id }: { id: string }) => useEscrowStatus(client, id),
      { initialProps: { id: 'esc-1' } },
    );

    await waitFor(() => expect(client.subscribe).toHaveBeenCalledTimes(1));
    act(() => { rerender({ id: 'esc-2' }); });
    await waitFor(() => expect(client.subscribe).toHaveBeenCalledTimes(2));
    // Previous subscription must have been torn down
    expect(unsubscribe).toHaveBeenCalled();
  });

  it('refetch re-fetches the current state', async () => {
    const updated = makeEscrow({ status: 'RELEASED' });
    const getEscrow = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: makeEscrow() })
      .mockResolvedValueOnce({ ok: true, data: updated });
    const client = makeClient({ getEscrow });
    const { result } = renderHook(() => useEscrowStatus(client, 'esc-1'));

    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(() => result.current.refetch());

    expect(result.current.escrow?.status).toBe('RELEASED');
  });
});
