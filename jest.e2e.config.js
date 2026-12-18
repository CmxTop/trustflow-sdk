const base = require('./jest.config');

const DEFAULT_E2E_TEST_TIMEOUT_MS = 180_000;

function parsePositiveIntEnv(raw, fallback) {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/** End-to-end project: runs against a live Stellar network (see CONTRIBUTING.md). */
module.exports = {
  ...base,
  testEnvironment: 'node',
  testMatch: ['**/tests/e2e/**/*.e2e.test.ts'],
  passWithNoTests: true,
  testTimeout: parsePositiveIntEnv(process.env.E2E_TEST_TIMEOUT_MS, DEFAULT_E2E_TEST_TIMEOUT_MS),
};
