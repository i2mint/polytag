/**
 * `rename-group` and `merge-groups` (the tag operations of i2mint/polytag#7), over the seed port.
 */
import { describe, expect, it } from 'vitest';
import { type CollectionSeed, collectionPortOf, polytag } from '../src/index.js';
import { tagged, taggedPort } from '../src/tagged.js';
import { DEFAULT_VIEWS, createViewModel } from '../src/views/index.js';

const LIST = DEFAULT_VIEWS[0]!.config({ roles: {}, families: [], maxGroupsPerItem: null });
const edge = (parent: string, child: string) => ({ id: `${parent}>${child}`, parent, child, kind: 'contains' });
const SEED: CollectionSeed = {
  records: [{ id: 'a' }, { id: 'b' }],
  spaces: { groups: { nodes: [{ id: 'todo' }, { id: 'later' }, { id: 'a' }, { id: 'b' }], edges: [edge('todo', 'a'), edge('todo', 'b'), edge('later', 'b')] } },
};
const make = (seed = SEED) => {
  const port = collectionPortOf(seed);
  const model = createViewModel(port, LIST);
  const members = (g: string) => port.toSeed().spaces.groups!.edges.filter((e) => e.parent === g).map((e) => e.child).sort();
  return { port, model, members };
};

describe('rename-group', () => {
  it('renames the tag everywhere, keeps the view in it, and undoes', () => {
    const { port, model, members } = make();
    model.dispatch('set-scope', { group: 'todo' });
    expect(model.dispatch('rename-group', { group: 'todo', name: 'To Do' }).ok).toBe(true);
    expect(members('to-do')).toEqual(['a', 'b']);
    expect(model.state().scope).toEqual({ kind: 'group', group: 'to-do' });
    model.dispatch('revert');
    expect(members('todo')).toEqual(['a', 'b']);
    expect(port.groups().map((g) => g.id).sort()).toEqual(['later', 'todo']);
  });

  it('moves the view back on undo, and keeps edge ids apart', () => {
    const twice = { ...SEED, spaces: { groups: { nodes: SEED.spaces.groups!.nodes, edges: [edge('todo', 'a'), { ...edge('todo', 'a'), id: 'mine' }] } } };
    const { port, model } = make(twice);
    model.dispatch('set-scope', { group: 'todo' });
    model.dispatch('rename-group', { group: 'todo', name: 'next' });
    const ids = port.toSeed().spaces.groups!.edges.map((e) => e.id);
    expect(new Set(ids).size).toBe(2);
    expect(ids).toContain('mine');
    model.dispatch('revert');
    expect(model.state().scope).toEqual({ kind: 'group', group: 'todo' });
  });

  it('changes only the label when asked', () => {
    const { port, model, members } = make();
    model.dispatch('rename-group', { group: 'todo', name: 'Soon', by: 'label' });
    expect(members('todo')).toEqual(['a', 'b']);
    expect(port.groups().find((g) => g.id === 'todo')!.label).toBe('Soon');
  });

  it('does not take the name of another tag or of an item', () => {
    const { model } = make();
    expect(model.dispatch('rename-group', { group: 'todo', name: 'later' }).messages[0]!.text).toMatch(/merge into it/);
    expect(model.dispatch('rename-group', { group: 'todo', name: 'a' }).ok).toBe(false);
  });
});

describe('merge-groups', () => {
  it('moves the members once each, removes the tag, and undoes', () => {
    const { port, model, members } = make();
    expect(model.dispatch('merge-groups', { from: 'todo', into: 'later' }).ok).toBe(true);
    expect(members('later')).toEqual(['a', 'b']);
    expect(port.groups().map((g) => g.id)).toEqual(['later']);
    model.dispatch('revert');
    expect(members('todo')).toEqual(['a', 'b']);
    expect(members('later')).toEqual(['b']);
  });

  it('refuses nested tags and a family limit, changing nothing', () => {
    const nested = make({ records: [], spaces: { groups: { nodes: [{ id: 'p' }, { id: 'c' }], edges: [edge('p', 'c')] } } });
    expect(nested.model.dispatch('merge-groups', { from: 'p', into: 'c' }).ok).toBe(false);
    const family = make({
      records: [{ id: 'a' }],
      spaces: { groups: { nodes: [{ id: 'status', family: { maxPerItem: 1 } }, { id: 'open' }, { id: 'done' }, { id: 'x' }, { id: 'a' }], edges: [edge('status', 'open'), edge('status', 'done'), edge('open', 'a'), edge('x', 'a')] } },
    });
    const before = family.port.toSeed();
    expect(family.model.dispatch('merge-groups', { from: 'x', into: 'done' }).messages[0]!.text).toMatch(/more than 1/);
    expect(family.port.toSeed()).toEqual(before);
  });
});

describe('over a tagged collection (zodal-groups does the work)', () => {
  it('renames and merges, and undoes', async () => {
    const app = await polytag({ data: { seed: SEED } });
    const port = await taggedPort(await tagged(app), { space: 'groups' });
    const model = createViewModel(port, LIST);
    const ids = () => port.groups().map((g) => g.id).sort();
    expect((await model.dispatch('rename-group', { group: 'todo', name: 'soon' })).ok).toBe(true);
    expect(ids()).toEqual(['later', 'soon']);
    expect((await model.dispatch('merge-groups', { from: 'soon', into: 'later' })).ok).toBe(true);
    expect(ids()).toEqual(['later']);
    expect((await model.dispatch('revert')).ok).toBe(true);
    expect(ids()).toEqual(['later', 'soon']);
  });
});
