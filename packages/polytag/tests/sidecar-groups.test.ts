/** `sidecars` with one file per group (`members`): the second half of the layout of i2mint/polytag#7. */
import { describe, expect, it } from 'vitest';
import { type SpaceSnapshot, createGrammarRegistry, readText, roundTrip, writeText } from '../src/index.js';

const sidecars = createGrammarRegistry().get('sidecars')!;
const params = { path: 'docs/{id}/meta.json', members: { path: 'groups/{id}.json', key: 'docs', space: 'collections' } };
const FILES = {
  'docs/d1/meta.json': { tags: ['review'] },
  'docs/d2/meta.json': { tags: [] },
  'groups/morning.json': { label: 'Morning', created: '2026', docs: ['d2', 'd1'] },
  'groups/later.json': { docs: [] },
};
const read = () => readText(JSON.stringify(FILES), { format: 'json', grammar: 'sidecars', params });
const edge = (parent: string, child: string, order?: string) => ({ id: `${parent}>${child}`, parent, child, kind: 'contains', ...(order ? { order } : {}) });

describe('sidecars: group files', () => {
  it('reads each group file as a group with ordered members and its own fields', async () => {
    const r = await read();
    expect(r.ok).toBe(true);
    expect(r.diagnostics).toEqual([]);
    expect(r.records).toEqual(['d1', 'd2']);
    const space = r.spaces!.collections!;
    expect(space.edges.filter((e) => e.parent === 'morning').map((e) => e.child)).toEqual(['d2', 'd1']);
    expect(space.nodes.find((n) => n.id === 'morning')).toMatchObject({ label: 'Morning', payload: { created: '2026' } });
    expect(space.nodes.map((n) => n.id)).toContain('later');
  });

  it('writes the same files back, and round-trips', async () => {
    const r = await read();
    const written = await writeText(r.space, { format: 'json', grammar: 'sidecars', params, spaces: r.spaces });
    expect(JSON.parse(written.text)).toEqual(FILES);
    expect(written.loss.lossless).toBe(true);
    expect((await roundTrip(r.space, { format: 'json', grammar: 'sidecars', params, spaces: r.spaces })).ok).toBe(true);
  });

  it('writes the members in their rank, and makes no group file of an item left in no group', async () => {
    const items = { nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], edges: [] };
    const collections: SpaceSnapshot = { nodes: [{ id: 'g' }, { id: 'a' }, { id: 'b' }, { id: 'c' }], edges: [edge('g', 'a', 'b'), edge('g', 'b', 'a')] };
    const written = await writeText(items, { format: 'json', grammar: 'sidecars', params, spaces: { collections } });
    expect(Object.keys(JSON.parse(written.text))).toEqual(['docs/a/meta.json', 'docs/b/meta.json', 'docs/c/meta.json', 'groups/g.json']);
    expect(JSON.parse(written.text)['groups/g.json']).toEqual({ docs: ['b', 'a'] });
  });

  it('does not write a group that would leave its folder, and says so', () => {
    const collections: SpaceSnapshot = { nodes: [{ id: '../x' }, { id: 'a' }], edges: [edge('../x', 'a')] };
    const out = sidecars.serialise({ nodes: [{ id: 'a' }], edges: [] }, params, { spaces: { collections } });
    expect(Object.keys(out.output as object)).toEqual(['docs/a/meta.json']);
    expect(out.loss.losses.find((l) => l.kind === 'identity-collision')).toMatchObject({ space: 'collections' });
  });

  it('keeps an item from being written where the group files are', () => {
    const p = { path: '{id}.json', members: { path: 'groups/{id}.json' } };
    const out = sidecars.serialise({ nodes: [{ id: 'groups/x' }, { id: 'a' }], edges: [] }, p);
    expect(Object.keys(out.output as object)).toEqual(['a.json']);
  });

  it('warns about what is not a group file', async () => {
    const files = { 'groups/bad.json': { docs: 'd1' }, 'groups/twice.json': { docs: ['a', 'a'] } };
    const r = await readText(JSON.stringify(files), { format: 'json', grammar: 'sidecars', params });
    expect(r.diagnostics.filter((d) => d.severity === 'warning')).toHaveLength(2);
  });

  it('refuses a clash of names', () => {
    expect(() => sidecars.resolveParams({ spaces: { groups: 'g' }, members: { path: 'groups/{id}.json' } })).toThrow(/already one of spaces/);
    expect(() => sidecars.resolveParams({ members: { path: 'groups/{id}.json', key: 'label' } })).toThrow(/field of the group/);
  });

  it.each([
    ['an id field', { id: 'g', docs: ['d1'] }],
    ['a field named payload', { docs: ['d1'], x: 1, payload: { y: 2 } }],
    ['a field named family', { docs: ['d1'], family: 'x' }],
    ['a null label', { docs: ['d1'], label: null }],
    ['an empty group with fields', { label: 'Evening', note: 'keep', docs: [] }],
    ['an empty group with none', { docs: [] }],
  ])('keeps %s, nested or not', async (_name, file) => {
    for (const files of [{ 'docs/d1/meta.json': { tags: [] }, 'groups/g.json': file }, { 'docs/d1/meta.json': { tags: [] }, 'groups/a.json': { docs: ['g'] }, 'groups/g.json': file }]) {
      const r = await readText(JSON.stringify(files), { format: 'json', grammar: 'sidecars', params });
      const written = await writeText(r.space, { format: 'json', grammar: 'sidecars', params, spaces: r.spaces });
      expect(written.loss.lossless).toBe(true);
      expect(JSON.parse(written.text)).toEqual(files);
      expect((await roundTrip(r.space, { format: 'json', grammar: 'sidecars', params, spaces: r.spaces })).ok).toBe(true);
    }
  });

  it.each([
    ['a group with the id of an item', { 'docs/d2/meta.json': { tags: [] }, 'groups/d2.json': { x: 1, docs: [] } }, params, /both 'd2'/],
    ['a path under both templates', { 'groups/meta.json': { docs: [] } }, { path: '{id}/meta.json', members: { path: 'groups/{id}.json' } }, /matches both/],
    ['a further file that nothing reads', { 'groups/g.json': { docs: [] }, 'a.json': {} }, { also: ['groups/{id}.json'] }, /no param reads/],
  ])('warns about %s', async (_name, files, p, message) => {
    const r = await readText(JSON.stringify(files), { format: 'json', grammar: 'sidecars', params: p });
    expect(r.diagnostics.filter((d) => d.severity === 'warning').map((d) => d.message).join()).toMatch(message);
  });

  it('does not take another list for the tags when every tag list is empty', async () => {
    const r = await readText(JSON.stringify({ 'a.json': { tags: [], authors: ['x'] } }), { format: 'json', grammar: 'sidecars' });
    expect(r.params).toMatchObject({ tagsKey: 'tags' });
    expect(r.space.edges).toEqual([]);
  });
});
