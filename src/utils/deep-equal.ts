/**
 * Deep equality utility with explicit `bigint` and boxed `BigInt` support (#801).
 *
 * JavaScript's `JSON.stringify` throws on `bigint`, and naive object-key
 * comparisons fail on boxed `BigInt` objects (`Object(100n)`) because they have
 * no own enumerable keys. {@link deepEqual} compares primitives (including
 * `bigint` and `NaN`), boxed `BigInt` instances, arrays, plain objects, `Date`,
 * `RegExp`, `Map`, `Set`, TypedArrays (`Uint8Array`, etc.), and circular
 * references without throwing or losing precision.
 */

function isBoxedBigInt(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.prototype.toString.call(value) === '[object BigInt]'
  );
}

function deepEqualInternal(
  a: unknown,
  b: unknown,
  seen: WeakMap<object, WeakSet<object>>,
): boolean {
  if (Object.is(a, b)) return true;

  // Explicit BigInt primitive handling: BigInt never equals Number or String.
  if (typeof a === 'bigint' || typeof b === 'bigint') {
    return typeof a === 'bigint' && typeof b === 'bigint' && a === b;
  }

  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }

  const tagA = Object.prototype.toString.call(a);
  const tagB = Object.prototype.toString.call(b);
  if (tagA !== tagB) return false;

  // Boxed BigInt objects (`Object(100n)`): compare underlying BigInt values.
  if (isBoxedBigInt(a) && isBoxedBigInt(b)) {
    return BigInt.prototype.valueOf.call(a) === BigInt.prototype.valueOf.call(b);
  }

  if (a instanceof Date && b instanceof Date) {
    return Object.is(a.getTime(), b.getTime());
  }

  if (a instanceof RegExp && b instanceof RegExp) {
    return a.source === b.source && a.flags === b.flags;
  }

  if (ArrayBuffer.isView(a) && ArrayBuffer.isView(b)) {
    if (a.byteLength !== b.byteLength) return false;
    const bytesA = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    const bytesB = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    for (let i = 0; i < bytesA.length; i++) {
      if (bytesA[i] !== bytesB[i]) return false;
    }
    return true;
  }

  // Track already-visited object pairs to break circular references safely.
  let seenForA = seen.get(a);
  if (seenForA?.has(b)) return true;
  if (!seenForA) {
    seenForA = new WeakSet();
    seen.set(a, seenForA);
  }
  seenForA.add(b);

  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqualInternal(a[i], b[i], seen)) return false;
    }
    return true;
  }

  if (a instanceof Map && b instanceof Map) {
    if (a.size !== b.size) return false;
    for (const [keyA, valA] of a.entries()) {
      if (b.has(keyA)) {
        if (!deepEqualInternal(valA, b.get(keyA), seen)) return false;
      } else {
        let matched = false;
        for (const [keyB, valB] of b.entries()) {
          if (deepEqualInternal(keyA, keyB, seen) && deepEqualInternal(valA, valB, seen)) {
            matched = true;
            break;
          }
        }
        if (!matched) return false;
      }
    }
    return true;
  }

  if (a instanceof Set && b instanceof Set) {
    if (a.size !== b.size) return false;
    const unmatched = new Set(b);
    for (const valA of a) {
      if (unmatched.has(valA)) {
        unmatched.delete(valA);
        continue;
      }
      let matched = false;
      for (const valB of unmatched) {
        if (deepEqualInternal(valA, valB, seen)) {
          unmatched.delete(valB);
          matched = true;
          break;
        }
      }
      if (!matched) return false;
    }
    return true;
  }

  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) {
    return false;
  }

  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;

  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(recB, key)) return false;
    if (!deepEqualInternal(recA[key], recB[key], seen)) return false;
  }

  return true;
}

/**
 * Performs a deep structural equality comparison between two values with full
 * support for `bigint` primitives, boxed `BigInt` objects, `NaN`, arrays, plain
 * objects, `Date`, `RegExp`, `Map`, `Set`, TypedArrays (`Uint8Array`, etc.),
 * and circular object graphs.
 *
 * Type-strict for numeric types: `100n` never equals `100` or `"100"`, and a
 * primitive `100n` does not equal a boxed `Object(100n)`, while two boxed
 * `Object(100n)` instances compare equal by their underlying BigInt value.
 *
 * @param a - First value to compare
 * @param b - Second value to compare
 * @returns `true` if `a` and `b` are deeply equal, `false` otherwise
 *
 * @example
 * ```typescript
 * import { deepEqual } from '@trustflow/sdk';
 *
 * deepEqual({ amount: 10_000_000n }, { amount: 10_000_000n }); // true
 * deepEqual(100n, 100); // false
 * ```
 */
export function deepEqual(a: unknown, b: unknown): boolean {
  return deepEqualInternal(a, b, new WeakMap());
}
