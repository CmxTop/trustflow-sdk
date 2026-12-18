import { deepEqual } from '../src/utils/deep-equal';
import { replaceEqualDeep } from '../src/hooks/structuralSharing';

describe('deepEqual (#801)', () => {
  describe('BigInt primitives and boxed BigInt objects', () => {
    it('compares bare BigInt values accurately', () => {
      expect(deepEqual(0n, 0n)).toBe(true);
      expect(deepEqual(0n, -0n)).toBe(true);
      expect(deepEqual(100n, 100n)).toBe(true);
      expect(deepEqual(100n, 200n)).toBe(false);
      expect(deepEqual(-100n, 100n)).toBe(false);

      // Signed 128-bit max / min (Soroban i128 boundaries)
      const maxI128 = (1n << 127n) - 1n;
      const minI128 = -(1n << 127n);
      expect(deepEqual(maxI128, (1n << 127n) - 1n)).toBe(true);
      expect(deepEqual(maxI128, maxI128 - 1n)).toBe(false);
      expect(deepEqual(minI128, -(1n << 127n))).toBe(true);
    });

    it('compares boxed BigInt objects by value without confusing them with plain objects', () => {
      expect(deepEqual(Object(100n), Object(100n))).toBe(true);
      expect(deepEqual(Object(100n), Object(200n))).toBe(false);
      expect(deepEqual(Object(100n), {})).toBe(false);
      expect(deepEqual(Object(100n), 100n)).toBe(false);
      expect(deepEqual(100n, Object(100n))).toBe(false);
    });

    it('never coerces BigInt to Number or String', () => {
      expect(deepEqual(100n, 100)).toBe(false);
      expect(deepEqual(100, 100n)).toBe(false);
      expect(deepEqual(100n, '100')).toBe(false);
      expect(deepEqual('100', 100n)).toBe(false);
      expect(deepEqual(0n, false)).toBe(false);
      expect(deepEqual(0n, null)).toBe(false);
      expect(deepEqual(0n, undefined)).toBe(false);
    });

    it('compares nested BigInts inside objects and arrays', () => {
      const a = {
        escrowId: 'esc-1',
        amount: 50_000_000n,
        milestones: [{ index: 0, amount: 25_000_000n }, { index: 1, amount: 25_000_000n }],
        boxed: Object(999n),
      };
      const b = {
        escrowId: 'esc-1',
        amount: 50_000_000n,
        milestones: [{ index: 0, amount: 25_000_000n }, { index: 1, amount: 25_000_000n }],
        boxed: Object(999n),
      };
      const c = {
        ...b,
        milestones: [{ index: 0, amount: 25_000_000n }, { index: 1, amount: 25_000_001n }],
      };

      expect(deepEqual(a, b)).toBe(true);
      expect(deepEqual(a, c)).toBe(false);

      // Shared reference compared against two distinct copies exercises existing WeakSet path
      const shared = { amount: 42n };
      expect(
        deepEqual({ first: shared, second: shared }, { first: { amount: 42n }, second: { amount: 42n } }),
      ).toBe(true);
    });
  });

  describe('primitives and built-in types', () => {
    it('handles primitives and NaN via Object.is semantics', () => {
      expect(deepEqual(NaN, NaN)).toBe(true);
      expect(deepEqual('abc', 'abc')).toBe(true);
      expect(deepEqual('abc', 'def')).toBe(false);
      expect(deepEqual(null, null)).toBe(true);
      expect(deepEqual(null, undefined)).toBe(false);
      expect(deepEqual(null, {})).toBe(false);
      expect(deepEqual(true, true)).toBe(true);
      expect(deepEqual(true, false)).toBe(false);
    });

    it('handles Date instances including Invalid Date', () => {
      expect(deepEqual(new Date('2025-01-01T00:00:00Z'), new Date('2025-01-01T00:00:00Z'))).toBe(
        true,
      );
      expect(deepEqual(new Date('2025-01-01T00:00:00Z'), new Date('2025-01-02T00:00:00Z'))).toBe(
        false,
      );
      expect(deepEqual(new Date('invalid'), new Date('invalid'))).toBe(true);
      expect(deepEqual(new Date(0), {})).toBe(false);
    });

    it('handles RegExp instances', () => {
      expect(deepEqual(/escrow-\d+/gi, /escrow-\d+/gi)).toBe(true);
      expect(deepEqual(/escrow-\d+/g, /escrow-\d+/i)).toBe(false);
      expect(deepEqual(/a/g, /b/g)).toBe(false);
    });

    it('handles Uint8Array and other TypedArrays', () => {
      expect(deepEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(true);
      expect(deepEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4]))).toBe(false);
      expect(deepEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3]))).toBe(false);
      expect(deepEqual(new Uint8Array([1, 2]), new Int8Array([1, 2]))).toBe(false);
    });

    it('handles Map instances with primitive, BigInt, and object keys', () => {
      const m1 = new Map<unknown, unknown>([
        ['a', 10n],
        [{ id: 1n }, { total: 20n }],
      ]);
      const m2 = new Map<unknown, unknown>([
        ['a', 10n],
        [{ id: 1n }, { total: 20n }],
      ]);
      const m3 = new Map<unknown, unknown>([
        ['a', 10n],
        [{ id: 1n }, { total: 99n }],
      ]);
      const m4 = new Map<unknown, unknown>([['a', 10n]]);

      expect(deepEqual(m1, m2)).toBe(true);
      expect(deepEqual(m1, m3)).toBe(false);
      expect(deepEqual(m1, m4)).toBe(false);
      expect(
        deepEqual(
          new Map([['a', 1n]]),
          new Map([['a', 2n]]),
        ),
      ).toBe(false);
    });

    it('handles Set instances with primitive, BigInt, and object members', () => {
      const s1 = new Set<unknown>([1n, 2n, { amount: 3n }]);
      const s2 = new Set<unknown>([2n, { amount: 3n }, 1n]);
      const s3 = new Set<unknown>([1n, 2n, { amount: 4n }]);
      const s4 = new Set<unknown>([1n, 2n]);

      expect(deepEqual(s1, s2)).toBe(true);
      expect(deepEqual(s1, s3)).toBe(false);
      expect(deepEqual(s1, s4)).toBe(false);
    });

    it('handles arrays, object key mismatches, and different prototypes', () => {
      expect(deepEqual([1n, 2n], [1n])).toBe(false);
      expect(deepEqual({ a: 1n }, { a: 1n, b: 2n })).toBe(false);
      expect(deepEqual({ a: 1n }, { b: 1n })).toBe(false);

      class Foo {
        amount = 1n;
      }
      class Bar {
        amount = 1n;
      }
      expect(deepEqual(new Foo(), new Foo())).toBe(true);
      expect(deepEqual(new Foo(), new Bar())).toBe(false);
    });

    it('handles circular references safely without stack overflow', () => {
      interface Node {
        value: bigint;
        self?: Node;
      }
      const a: Node = { value: 100n };
      a.self = a;

      const b: Node = { value: 100n };
      b.self = b;

      const c: Node = { value: 200n };
      c.self = c;

      expect(deepEqual(a, b)).toBe(true);
      expect(deepEqual(a, c)).toBe(false);

      // Shared reference compared against two distinct copies exercises existing WeakSet path
      const shared = { amount: 42n };
      expect(
        deepEqual({ first: shared, second: shared }, { first: { amount: 42n }, second: { amount: 42n } }),
      ).toBe(true);
    });
  });

  describe('replaceEqualDeep structural sharing with BigInt payloads', () => {
    it('preserves object and array references when BigInt fields are unchanged', () => {
      const prev = {
        escrowId: 'esc-1',
        amount: 10_000_000n,
        boxed: Object(500n),
        milestones: [
          { id: 1, amount: 4_000_000n },
          { id: 2, amount: 6_000_000n },
        ],
      };
      const next = {
        escrowId: 'esc-1',
        amount: 10_000_000n,
        boxed: Object(500n),
        milestones: [
          { id: 1, amount: 4_000_000n },
          { id: 2, amount: 6_000_000n },
        ],
      };

      const result = replaceEqualDeep(prev, next);
      expect(result).toBe(prev);
      expect(result.milestones).toBe(prev.milestones);
      expect(result.boxed).toBe(prev.boxed);
    });

    it('returns new reference when a BigInt or boxed BigInt changes while reusing unchanged siblings', () => {
      const prev = {
        unchanged: { fee: 100n, boxed: Object(10n) },
        changed: { amount: 10_000_000n },
        boxedChanged: Object(10n),
      };
      const next = {
        unchanged: { fee: 100n, boxed: Object(10n) },
        changed: { amount: 20_000_000n },
        boxedChanged: Object(20n),
      };

      const result = replaceEqualDeep(prev, next);
      expect(result).not.toBe(prev);
      expect(result.unchanged).toBe(prev.unchanged);
      expect(result.unchanged.boxed).toBe(prev.unchanged.boxed);
      expect(result.changed.amount).toBe(20_000_000n);
      expect(BigInt.prototype.valueOf.call(result.boxedChanged)).toBe(20n);
      expect(replaceEqualDeep(10n, 20n)).toBe(20n);

      // Array growth, null-prototype objects, and non-plain objects (Date/null)
      const prevArr = [1n];
      expect(replaceEqualDeep(prevArr, [1n, 2n])).toEqual([1n, 2n]);
      const nullProtoPrev = Object.assign(Object.create(null), { a: 1n });
      const nullProtoNext = Object.assign(Object.create(null), { a: 1n });
      expect(replaceEqualDeep(nullProtoPrev, nullProtoNext)).toBe(nullProtoPrev);
      expect(replaceEqualDeep({ a: 1n } as Record<string, bigint>, { a: 1n, b: 2n })).toEqual({
        a: 1n,
        b: 2n,
      });
      const d1 = new Date(1000);
      const d2 = new Date(2000);
      expect(replaceEqualDeep(d1, d2)).toBe(d2);
      expect(replaceEqualDeep(null as unknown, { a: 1n })).toEqual({ a: 1n });
    });
  });
});
