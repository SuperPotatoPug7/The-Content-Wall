/**
 * Key search over parsed JSON (ARCHITECTURE.md section 7.1): YouTube moves its renderers around far
 * more often than it renames them, so parsers look for a key wherever it is instead of walking a
 * fixed path.
 */

/** Marks a value on the work stack as a match to report, so order is kept without recursion. */
class Hit {
  value: unknown;
  constructor(value: unknown) {
    this.value = value;
  }
}

/**
 * Every value stored under `key`, anywhere in `root`, in document order. The value of a match is
 * not searched for further matches, so a renderer nested inside its own kind is reported once, by
 * its outermost occurrence. Iterative: a deep document cannot overflow the stack.
 */
export function findAll(root: unknown, key: string, limit = 10_000): unknown[] {
  const found: unknown[] = [];
  const stack: unknown[] = [root];
  while (stack.length > 0 && found.length < limit) {
    const current = stack.pop();
    if (current instanceof Hit) {
      found.push(current.value);
    } else if (Array.isArray(current)) {
      for (let i = current.length - 1; i >= 0; i -= 1) stack.push(current[i]);
    } else if (typeof current === 'object' && current !== null) {
      const record = current as Record<string, unknown>;
      const keys = Object.keys(record);
      for (let i = keys.length - 1; i >= 0; i -= 1) {
        const name = keys[i] as string;
        stack.push(name === key ? new Hit(record[name]) : record[name]);
      }
    }
  }
  return found;
}

/** The first value stored under `key` in document order, or undefined. */
export function findFirst(root: unknown, key: string): unknown {
  return findAll(root, key, 1)[0];
}

export interface KeyedMatch {
  readonly key: string;
  readonly value: unknown;
}

/**
 * Like `findAll`, for several keys at once: every value stored under one of `keys`, in document
 * order, each with the key it was found under. A match is not searched for further matches.
 */
export function findAllOf(root: unknown, keys: ReadonlySet<string>, limit = 10_000): KeyedMatch[] {
  const found: KeyedMatch[] = [];
  const stack: unknown[] = [root];
  while (stack.length > 0 && found.length < limit) {
    const current = stack.pop();
    if (current instanceof KeyedHit) {
      found.push({ key: current.key, value: current.value });
    } else if (Array.isArray(current)) {
      for (let i = current.length - 1; i >= 0; i -= 1) stack.push(current[i]);
    } else if (typeof current === 'object' && current !== null) {
      const record = current as Record<string, unknown>;
      const names = Object.keys(record);
      for (let i = names.length - 1; i >= 0; i -= 1) {
        const name = names[i] as string;
        stack.push(keys.has(name) ? new KeyedHit(name, record[name]) : record[name]);
      }
    }
  }
  return found;
}

class KeyedHit {
  key: string;
  value: unknown;
  constructor(key: string, value: unknown) {
    this.key = key;
    this.value = value;
  }
}
