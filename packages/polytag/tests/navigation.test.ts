/** The pure hierarchy and Miller trail of the renderers (`src/views/navigation.ts`, ADR 0006). Tag-agnostic. */
import { describe, expect, it } from 'vitest';
import { hierarchyOf, isTrail, parentLookup, trailTo } from '../src/views/navigation.js';

const lookupOf = (parents: Record<string, string[]>) => (id: string) => parents[id] ?? [];

describe('parentLookup', () => {
  it('uses the port’s parents when any group has one', () => {
    const p = parentLookup(['a', 'b', 'a/c'], [{ id: 'a' }, { id: 'b', parents: ['a'] }, { id: 'a/c', parents: [] }]);
    expect(p('b')).toEqual(['a']);
    expect(p('a/c')).toEqual([]);
  });
  it('nests by `/` when no group has a parent (none given, or all empty)', () => {
    const p = parentLookup(['food', 'food/fruit', 'food/fruit/red'], [{ id: 'food', parents: [] }, { id: 'food/fruit', parents: [] }, { id: 'food/fruit/red' }]);
    expect(p('food/fruit/red')).toEqual(['food/fruit']);
    expect(p('food')).toEqual([]);
  });
  it('ignores a parent that is not a group shown, and a group as its own parent', () => {
    const p = parentLookup(['a', 'b'], [{ id: 'a', parents: ['a'] }, { id: 'b', parents: ['zz', 'a'] }]);
    expect(p('a')).toEqual([]);
    expect(p('b')).toEqual(['a']);
  });
});

describe('hierarchyOf and trailTo', () => {
  it('the shortest path from a root, through a cycle under a root', () => {
    // r → a; a ⇄ b (b's only parent is a): b must be reached through r, a
    const h = hierarchyOf(['r', 'a', 'b'], lookupOf({ a: ['b', 'r'], b: ['a'] }));
    expect(h.roots).toEqual(['r']);
    expect(trailTo('b', [], h)).toEqual(['r', 'a', 'b']);
  });
  it('a cycle with nothing above it is a root, so every group is reachable', () => {
    const h = hierarchyOf(['p', 'q'], lookupOf({ p: ['q'], q: ['p'] }));
    expect(h.roots).toEqual(['p']);
    expect(trailTo('q', [], h)).toEqual(['p', 'q']);
  });
  it('keeps the previous trail when it still ends at the group (the parent it was reached under)', () => {
    const h = hierarchyOf(['f', 'v', 'red'], lookupOf({ red: ['f', 'v'] }));
    expect(trailTo('red', [], h)).toEqual(['f', 'red']);
    expect(trailTo('red', ['v', 'red'], h)).toEqual(['v', 'red']);
    expect(isTrail(['f', 'v'], h)).toBe(false);
    expect(trailTo(undefined, ['f'], h)).toEqual([]);
  });
  it('a very deep chain does not overflow the stack', () => {
    const n = 20000;
    const ids = Array.from({ length: n }, (_, i) => `g${i}`);
    const h = hierarchyOf(ids, (id) => (id === 'g0' ? [] : [`g${Number(id.slice(1)) - 1}`]));
    expect(h.roots).toEqual(['g0']);
    expect(trailTo(`g${n - 1}`, [], h)).toHaveLength(n);
  });
});
