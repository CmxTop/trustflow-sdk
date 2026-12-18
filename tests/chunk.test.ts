import { chunk } from '../src/utils/batch';
import { TrustFlowError } from '../src/errors';

describe('chunk', () => {
  it('splits an array into equal-sized chunks', () => {
    expect(chunk([1, 2, 3, 4], 2)).toEqual([[1, 2], [3, 4]]);
  });

  it('places the remaining elements in a final partial chunk', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it('returns a single chunk when size >= array length', () => {
    expect(chunk([1, 2, 3], 10)).toEqual([[1, 2, 3]]);
    expect(chunk([1, 2, 3], 3)).toEqual([[1, 2, 3]]);
  });

  it('returns an empty array for an empty input', () => {
    expect(chunk([], 5)).toEqual([]);
  });

  it('works with chunk size of 1', () => {
    expect(chunk([1, 2, 3], 1)).toEqual([[1], [2], [3]]);
  });

  it('works with generic types', () => {
    expect(chunk(['a', 'b', 'c', 'd'], 3)).toEqual([['a', 'b', 'c'], ['d']]);
  });

  it('throws VALIDATION_ERROR for a zero chunk size', () => {
    expect(() => chunk([1, 2], 0)).toThrow(TrustFlowError);
    expect(() => chunk([1, 2], 0)).toThrow(/positive integer/);
  });

  it('throws VALIDATION_ERROR for a negative chunk size', () => {
    expect(() => chunk([1, 2], -1)).toThrow(TrustFlowError);
  });

  it('throws VALIDATION_ERROR for a non-integer chunk size', () => {
    expect(() => chunk([1, 2], 1.5)).toThrow(TrustFlowError);
  });

  it('is exported from the top-level package index', async () => {
    const mod = await import('../src/index');
    expect(typeof (mod as Record<string, unknown>).chunk).toBe('function');
  });
});
