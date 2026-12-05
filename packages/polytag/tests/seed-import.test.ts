import { describe, expect, it } from 'vitest';
import { applySeedImport, planSeedImport, readText, toCollectionSeed, type CollectionSeed } from '../src/index.js';

const seedOf = async (text: string): Promise<CollectionSeed> => {
  const r = await readText(text, { format: 'json', grammar: 'tags-array' });
  expect(r.ok).toBe(true);
  return toCollectionSeed(r);
};
const A = JSON.stringify([{ id: 'a', label: 'Alpha', tags: ['x'] }, { id: 'b', label: 'Beta', tags: [] }]);
const B = JSON.stringify([{ id: 'a', label: 'Alpha!', tags: ['x', 'y'] }, { id: 'c', label: 'Gamma', tags: ['y'] }]);

describe('importing a whole collection into one that is not empty', () => {
  it('plans per space: what is new, what is the same, what changed (a conflict until settled)', async () => {
    const plan = planSeedImport(await seedOf(A), await seedOf(B));
    expect(plan.summary.create).toBeGreaterThan(0);
    expect(plan.summary.conflict).toBe(1); // a's label differs
    expect(plan.spaces.groups!.nodes.find((n) => n.id === 'c')).toMatchObject({ action: 'create' });
    expect(plan.spaces.groups!.nodes.find((n) => n.id === 'a')).toMatchObject({ action: 'conflict', changes: ['label'] });
  });

  it('refuses while a conflict is open; resolved, it keeps what the incoming data lacks and adds what is new', async () => {
    const existing = await seedOf(A);
    const plan = planSeedImport(existing, await seedOf(B));
    const refused = applySeedImport(existing, plan);
    expect(refused.ok).toBe(false);
    const done = applySeedImport(existing, plan, { resolve: 'update' });
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    expect(done.seed.records.map((r) => r.id).sort()).toEqual(['a', 'b', 'c']);
    expect(done.seed.records.find((r) => r.id === 'a')!.label).toBe('Alpha!');
    const edges = done.seed.spaces.groups!.edges.map((e) => `${e.parent}>${e.child}`).sort();
    expect(edges).toEqual(['x>a', 'y>a', 'y>c']);
    expect(done.seed.records.find((r) => r.id === 'b')!.label).toBe('Beta'); // untouched
  });

  it('skip keeps the existing label, and importing into nothing creates everything', async () => {
    const existing = await seedOf(A);
    const done = applySeedImport(existing, planSeedImport(existing, await seedOf(B)), { resolve: 'skip' });
    expect(done.ok && done.seed.records.find((r) => r.id === 'a')!.label).toBe('Alpha');
    const empty: CollectionSeed = { records: [], spaces: {} };
    const fresh = applySeedImport(empty, planSeedImport(empty, await seedOf(A)));
    expect(fresh.ok && fresh.seed.records.map((r) => r.id)).toEqual(['a', 'b']);
  });
});
