import { Keypair } from '@stellar/stellar-sdk';
import type { TrustFlowClient } from '../src/client';
import { invokeContract } from '../src/contract/invoke';
import { releaseMilestones } from '../src/escrow/release-milestones';
import { TrustFlowError } from '../src/errors';

jest.mock('../src/contract/invoke', () => ({ invokeContract: jest.fn() }));

const mockInvoke = invokeContract as jest.Mock;
const CALLER = Keypair.random().publicKey();
const client = {} as TrustFlowClient;
const TX_HASH = 'b'.repeat(64);

describe('releaseMilestones', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockInvoke.mockResolvedValue({ success: true, txHash: TX_HASH });
  });

  it('releases all eligible indices in a single invokeContract call', async () => {
    const result = await releaseMilestones(client, {
      escrowId: 'escrow-1',
      caller: CALLER,
      milestoneIndexes: [0, 1, 2],
    });

    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockInvoke).toHaveBeenCalledWith(
      client,
      'release_milestones',
      expect.any(Array),
      CALLER,
    );
    expect(result.txHash).toBe(TX_HASH);
    expect(result.releasedCount).toBe(3);
    expect(result.errors).toHaveLength(0);
  });

  it('filters duplicate indices and reports them in errors without blocking eligible ones', async () => {
    const result = await releaseMilestones(client, {
      escrowId: 'escrow-1',
      caller: CALLER,
      milestoneIndexes: [0, 1, 1, 2],
    });

    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(result.releasedCount).toBe(3);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({ milestoneIndex: 1, reason: expect.stringContaining('Duplicate') });
  });

  it('filters negative and non-integer indices and reports them without blocking eligible ones', async () => {
    const result = await releaseMilestones(client, {
      escrowId: 'escrow-1',
      caller: CALLER,
      milestoneIndexes: [-1, 1.5, 0, 2],
    });

    expect(result.releasedCount).toBe(2);
    expect(result.errors).toHaveLength(2);
    expect(result.errors[0]).toMatchObject({ milestoneIndex: -1 });
    expect(result.errors[1]).toMatchObject({ milestoneIndex: 1.5 });
  });

  it('throws VALIDATION_ERROR when all indices are invalid leaving no eligible ones', async () => {
    const promise = releaseMilestones(client, {
      escrowId: 'escrow-1',
      caller: CALLER,
      milestoneIndexes: [-1, -2],
    });

    await expect(promise).rejects.toBeInstanceOf(TrustFlowError);
    await expect(promise).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('throws VALIDATION_ERROR for a missing escrowId', async () => {
    const promise = releaseMilestones(client, {
      escrowId: '',
      caller: CALLER,
      milestoneIndexes: [0],
    });

    await expect(promise).rejects.toBeInstanceOf(TrustFlowError);
    await expect(promise).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('throws UNAUTHORIZED for a missing caller', async () => {
    const promise = releaseMilestones(client, {
      escrowId: 'escrow-1',
      caller: '',
      milestoneIndexes: [0],
    });

    await expect(promise).rejects.toBeInstanceOf(TrustFlowError);
    await expect(promise).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('throws VALIDATION_ERROR for an empty milestoneIndexes array', async () => {
    const promise = releaseMilestones(client, {
      escrowId: 'escrow-1',
      caller: CALLER,
      milestoneIndexes: [],
    });

    await expect(promise).rejects.toBeInstanceOf(TrustFlowError);
    await expect(promise).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('propagates a failed on-chain call as a rejected promise', async () => {
    mockInvoke.mockResolvedValueOnce({ success: false, error: 'simulation failed' });

    const promise = releaseMilestones(client, {
      escrowId: 'escrow-1',
      caller: CALLER,
      milestoneIndexes: [0],
    });

    await expect(promise).rejects.toBeInstanceOf(TrustFlowError);
    await expect(promise).rejects.toMatchObject({ message: expect.stringContaining('simulation failed') });
  });

  it('throws SUBMISSION_ERROR when the contract succeeds without returning a transaction hash', async () => {
    mockInvoke.mockResolvedValueOnce({ success: true });

    const promise = releaseMilestones(client, {
      escrowId: 'escrow-1',
      caller: CALLER,
      milestoneIndexes: [0],
    });

    await expect(promise).rejects.toMatchObject({ code: 'SUBMISSION_ERROR' });
  });

  it('leaves the singular releaseEscrow helper importable and unmodified', async () => {
    const { releaseEscrow } = await import('../src/escrow/release');
    expect(typeof releaseEscrow).toBe('function');
  });
});
