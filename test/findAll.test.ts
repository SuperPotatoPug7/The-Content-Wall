import { describe, expect, it } from 'vitest';
import { findAll, findFirst } from '../src/shared/parse/findAll.ts';

describe('findAll', () => {
  const doc = {
    a: { item: 1, list: [{ item: 2 }, { deeper: { item: 3 } }] },
    item: { item: 'nested inside a match' },
    z: [{ item: 4 }],
  };

  it('finds a key at any depth, in document order', () => {
    expect(findAll(doc, 'item')).toEqual([1, 2, 3, { item: 'nested inside a match' }, 4]);
  });

  it('does not search inside a match for the same key', () => {
    expect(findAll({ item: { item: { item: 1 } } }, 'item')).toEqual([{ item: { item: 1 } }]);
  });

  it('honours the limit, and findFirst returns the first match or undefined', () => {
    expect(findAll(doc, 'item', 2)).toEqual([1, 2]);
    expect(findFirst(doc, 'item')).toBe(1);
    expect(findFirst(doc, 'missing')).toBeUndefined();
  });

  it('copes with primitives, null and very deep documents', () => {
    expect(findAll(null, 'item')).toEqual([]);
    expect(findAll('text', 'item')).toEqual([]);
    let deep: unknown = { item: 'bottom' };
    for (let i = 0; i < 50_000; i += 1) deep = { wrap: [deep] };
    expect(findAll(deep, 'item')).toEqual(['bottom']);
  });

  it('is not confused by keys named like object built-ins', () => {
    const parsed = JSON.parse('{"__proto__": {"item": 1}, "constructor": {"item": 2}}');
    expect(findAll(parsed, 'item')).toEqual([1, 2]);
  });
});
