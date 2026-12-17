import { TrustFlowError } from '../src/errors';
import {
  E2E_TIMEOUTS,
  eventually,
  getE2ETimeouts,
  parsePositiveIntEnv,
  withE2ERetry,
} from './e2e/support/network';

describe('E2E network polling and timeout configuration (#794)', () => {
  describe('parsePositiveIntEnv', () => {
    it('parses valid positive integer strings', () => {
      expect(parsePositiveIntEnv('180000', 1000)).toBe(180_000);
      expect(parsePositiveIntEnv('  42  ', 1000)).toBe(42);
      expect(parsePositiveIntEnv('1', 1000)).toBe(1);
    });

    it('falls back on undefined, empty, non-numeric, zero, negative, or fractional values', () => {
      expect(parsePositiveIntEnv(undefined, 5000)).toBe(5000);
      expect(parsePositiveIntEnv('', 5000)).toBe(5000);
      expect(parsePositiveIntEnv('   ', 5000)).toBe(5000);
      expect(parsePositiveIntEnv('0', 5000)).toBe(5000);
      expect(parsePositiveIntEnv('-10', 5000)).toBe(5000);
      expect(parsePositiveIntEnv('12.5', 5000)).toBe(5000);
      expect(parsePositiveIntEnv('123ms', 5000)).toBe(5000);
      expect(parsePositiveIntEnv('NaN', 5000)).toBe(5000);
      expect(parsePositiveIntEnv('Infinity', 5000)).toBe(5000);
    });
  });

  describe('getE2ETimeouts', () => {
    it('returns generous defaults when no environment overrides are set', () => {
      const timeouts = getE2ETimeouts({});
      expect(timeouts).toEqual({
        readyTimeoutMs: 180_000,
        confirmPollAttempts: 60,
        confirmPollIntervalMs: 2_000,
        eventuallyTimeoutMs: 60_000,
        eventuallyIntervalMs: 1_000,
        eventuallyMaxIntervalMs: 5_000,
        testRetries: 1,
      });
      expect(E2E_TIMEOUTS.eventuallyTimeoutMs).toBeGreaterThanOrEqual(60_000);
    });

    it('applies valid environment variable overrides', () => {
      const timeouts = getE2ETimeouts({
        E2E_READY_TIMEOUT_MS: '240000',
        E2E_CONFIRM_POLL_ATTEMPTS: '90',
        E2E_CONFIRM_POLL_INTERVAL_MS: '3000',
        E2E_EVENTUALLY_TIMEOUT_MS: '120000',
        E2E_EVENTUALLY_INTERVAL_MS: '500',
        E2E_EVENTUALLY_MAX_INTERVAL_MS: '8000',
        E2E_RETRIES: '2',
      });

      expect(timeouts).toEqual({
        readyTimeoutMs: 240_000,
        confirmPollAttempts: 90,
        confirmPollIntervalMs: 3_000,
        eventuallyTimeoutMs: 120_000,
        eventuallyIntervalMs: 500,
        eventuallyMaxIntervalMs: 8_000,
        testRetries: 2,
      });
    });

    it('allows E2E_RETRIES=0 to disable retries and ignores invalid overrides', () => {
      const timeouts = getE2ETimeouts({
        E2E_READY_TIMEOUT_MS: '-1',
        E2E_CONFIRM_POLL_ATTEMPTS: '0',
        E2E_CONFIRM_POLL_INTERVAL_MS: 'abc',
        E2E_EVENTUALLY_TIMEOUT_MS: '',
        E2E_EVENTUALLY_INTERVAL_MS: '4000',
        E2E_EVENTUALLY_MAX_INTERVAL_MS: '1000',
        E2E_RETRIES: '0',
      });

      expect(timeouts.readyTimeoutMs).toBe(180_000);
      expect(timeouts.confirmPollAttempts).toBe(60);
      expect(timeouts.confirmPollIntervalMs).toBe(2_000);
      expect(timeouts.eventuallyTimeoutMs).toBe(60_000);
      expect(timeouts.eventuallyIntervalMs).toBe(4_000);
      // Max interval is clamped to at least the initial interval.
      expect(timeouts.eventuallyMaxIntervalMs).toBe(4_000);
      expect(timeouts.testRetries).toBe(0);
    });
  });

  describe('jest.e2e.config.js E2E_TEST_TIMEOUT_MS parsing', () => {
    const originalEnv = process.env.E2E_TEST_TIMEOUT_MS;

    afterEach(() => {
      jest.resetModules();
      if (originalEnv === undefined) {
        delete process.env.E2E_TEST_TIMEOUT_MS;
      } else {
        process.env.E2E_TEST_TIMEOUT_MS = originalEnv;
      }
    });

    it('defaults to 180_000ms and respects valid E2E_TEST_TIMEOUT_MS overrides', () => {
      delete process.env.E2E_TEST_TIMEOUT_MS;
      jest.resetModules();
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      expect(require('../jest.e2e.config.js').testTimeout).toBe(180_000);

      process.env.E2E_TEST_TIMEOUT_MS = '300000';
      jest.resetModules();
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      expect(require('../jest.e2e.config.js').testTimeout).toBe(300_000);

      process.env.E2E_TEST_TIMEOUT_MS = '-500';
      jest.resetModules();
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      expect(require('../jest.e2e.config.js').testTimeout).toBe(180_000);
    });
  });

  describe('eventually', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('remains backward-compatible with a numeric attempts count', async () => {
      let calls = 0;
      const promise = eventually(async () => {
        calls += 1;
        if (calls < 3) throw new Error(`not ready #${calls}`);
        return 'ok';
      }, 4);

      await jest.advanceTimersByTimeAsync(2_000);
      await expect(promise).resolves.toBe('ok');
      expect(calls).toBe(3);
    });

    it('throws the last error when numeric attempts are exhausted', async () => {
      let calls = 0;
      const promise = eventually(async () => {
        calls += 1;
        throw new Error(`attempt ${calls} failed`);
      }, 3);

      const caught = promise.catch((err) => err as Error);
      await jest.advanceTimersByTimeAsync(2_000);

      const error = await caught;
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toBe('attempt 3 failed');
      expect(calls).toBe(3);
    });

    it('uses timeout-based polling with capped exponential backoff', async () => {
      const delays: number[] = [];
      let lastCallAt: number | null = null;
      let calls = 0;

      const promise = eventually(
        async () => {
          const now = Date.now();
          if (lastCallAt !== null) {
            delays.push(now - lastCallAt);
          }
          lastCallAt = now;
          calls += 1;
          if (calls < 5) {
            throw new Error('ledger not closed yet');
          }
          return 'confirmed';
        },
        {
          timeoutMs: 30_000,
          intervalMs: 1_000,
          maxIntervalMs: 2_500,
          backoffFactor: 2,
        },
      );

      await jest.advanceTimersByTimeAsync(10_000);
      await expect(promise).resolves.toBe('confirmed');
      expect(calls).toBe(5);
      // 1000 -> 2000 -> 2500 (capped) -> 2500 (capped)
      expect(delays).toEqual([1_000, 2_000, 2_500, 2_500]);
    });

    it('stops and propagates the last error once timeoutMs is exceeded', async () => {
      let calls = 0;
      const promise = eventually(
        async () => {
          calls += 1;
          throw new Error(`still pending (${calls})`);
        },
        {
          timeoutMs: 3_500,
          intervalMs: 1_000,
          maxIntervalMs: 2_000,
          backoffFactor: 2,
        },
      );

      const caught = promise.catch((err) => err as Error);
      await jest.advanceTimersByTimeAsync(5_000);

      const error = await caught;
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toContain('still pending');
      expect(calls).toBeGreaterThanOrEqual(3);
    });

    it('honors an explicit attempts cap inside options', async () => {
      let calls = 0;
      const promise = eventually(
        async () => {
          calls += 1;
          throw new Error('bounded fail');
        },
        {
          timeoutMs: 60_000,
          intervalMs: 100,
          attempts: 2,
        },
      );

      const caught = promise.catch((err) => err as Error);
      await jest.advanceTimersByTimeAsync(1_000);

      const error = await caught;
      expect(error.message).toBe('bounded fail');
      expect(calls).toBe(2);
    });
  });

  describe('withE2ERetry', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('retries once on a transient testnet timeout error and succeeds', async () => {
      let attempts = 0;
      const promise = withE2ERetry(
        async () => {
          attempts += 1;
          if (attempts === 1) {
            throw new Error('Transaction confirmation timed out waiting for ledger');
          }
          return 'tx-confirmed';
        },
        1,
        500,
      );

      await jest.advanceTimersByTimeAsync(500);
      await expect(promise).resolves.toBe('tx-confirmed');
      expect(attempts).toBe(2);
    });

    it('propagates the error after exhausting retries', async () => {
      let attempts = 0;
      const promise = withE2ERetry(
        async () => {
          attempts += 1;
          throw new Error('Horizon 503 service unavailable');
        },
        1,
        250,
      );

      const caught = promise.catch((err) => err as Error);
      await jest.advanceTimersByTimeAsync(1_000);

      const error = await caught;
      expect(error.message).toBe('Horizon 503 service unavailable');
      expect(attempts).toBe(2);
    });

    it('does not retry deterministic SDK validation errors', async () => {
      let attempts = 0;
      const promise = withE2ERetry(
        async () => {
          attempts += 1;
          throw new TrustFlowError('Invalid Stellar address', 'VALIDATION_ERROR');
        },
        2,
        250,
      );

      await expect(promise).rejects.toThrow('Invalid Stellar address');
      expect(attempts).toBe(1);
    });

    it('does not retry when retries is 0', async () => {
      let attempts = 0;
      const promise = withE2ERetry(
        async () => {
          attempts += 1;
          throw new Error('request timed out');
        },
        0,
        0,
      );

      await expect(promise).rejects.toThrow('request timed out');
      expect(attempts).toBe(1);
    });
  });
});
