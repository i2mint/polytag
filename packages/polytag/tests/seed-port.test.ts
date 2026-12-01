// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { collectionPortOf, polytag, toCollectionSeed, readText, type CollectionSeed } from '../src/index.js';
import { createViewModel } from '../src/views/index.js';

const CSV = 'id;categories\nnotes;\ncarbonara;italian|quick\nmargherita;italian|vegetarian\n';
const edge = (i: number, parent: string, child: string) => ({ id: `e${i}`, parent, child, kind: 'contains' });
const STATUS: CollectionSeed = {
  records: [{ id: 'a', label: 'Apple' }, { id: 'b', label: 'Banana' }, { id: 'c', label: 'Carrot' }],
  spaces: {
    groups: {
      nodes: [{ id: 'status', family: { maxPerItem: 1 } }, { id: 'todo', label: 'To do' }, { id: 'done', label: 'Done' }, { id: 'x', label: 'Fruit' }, { id: 'a' }, { id: 'b' }, { id: 'c' }],
      edges: [edge(0, 'status', 'todo'), edge(1, 'status', 'done'), edge(2, 'todo', 'a'), edge(3, 'x', 'a'), edge(4, 'x', 'b')],
    },
  },
};
const make = (seed: CollectionSeed = structuredClone(STATUS), profile?: string) => collectionPortOf(seed, { profile: profile as never });
const ids = (p: ReturnType<typeof make>) => p.list().map((r) => p.idOf(r));
const chips = (p: ReturnType<typeof make>, id: string) => p.memberships(id).map((c) => c.group).sort();

describe('collectionPortOf: a collection seed as a port, in memory', () => {
  it('lists the records, their memberships as chips, and the groups (with the family of a tag)', () => {
    const p = make();
    expect(ids(p)).toEqual(['a', 'b', 'c']);
    expect(p.labelOf!(p.list()[0]!)).toBe('Apple');
    expect(chips(p, 'a')).toEqual(['todo', 'x']);
    expect(p.groups().map((g) => [g.id, g.family ?? null])).toEqual([['status', null], ['todo', 'status'], ['done', 'status'], ['x', null]]);
  });

  it('tags and untags; a family allows its limit; the refusal says what to do', () => {
    const p = make();
    expect(p.tag(['b'], 'todo').ok).toBe(true);
    expect(chips(p, 'b')).toEqual(['todo', 'x']);
    const r = p.tag(['a'], 'done');
    expect(r.ok).toBe(false);
    expect(r.failed[0]).toMatchObject({ code: 'violation' });
    expect(r.failed[0]!.message).toMatch(/only 1 status/);
    expect(r.failed[0]!.fix).toMatch(/remove To do first/);
    expect(chips(p, 'a')).toEqual(['todo', 'x']);
    expect(p.untag(['a'], 'todo').ok).toBe(true);
    expect(p.tag(['a'], 'done').ok).toBe(true);
  });

  it('a profile limit is enforced too (a filesystem: one parent per item)', () => {
    const p = make(structuredClone(STATUS), 'filesystem');
    expect(p.tag(['c'], 'x').ok).toBe(true);
    const r = p.tag(['c'], 'done');
    expect(r.ok).toBe(false);
    expect(r.failed[0]!.message).toMatch(/at most 1/);
  });

  it('creates groups (reusing the same name) and items in groups; deletes items and their memberships', () => {
    const p = make();
    const g = p.createGroup('Weeknight');
    expect(g.created).toBe('weeknight');
    expect(p.createGroup('weeknight').created).toBe('weeknight');
    expect(p.groups().filter((x) => x.id === 'weeknight')).toHaveLength(1);
    const made = p.createItem({ label: 'Eclair' } as never, { groups: ['x'] });
    expect(chips(p, made.created!)).toEqual(['x']);
    p.deleteItems(['a']);
    expect(ids(p)).not.toContain('a');
    expect(p.toSeed().spaces.groups!.edges.some((e) => e.child === 'a')).toBe(false);
  });

  it('every write has an inverse that revert takes back, and isInverse vouches for it only', () => {
    const p = make();
    const before = JSON.stringify(p.toSeed());
    const r = p.untag(['a'], 'x');
    expect(p.isInverse!(r.inverse)).toBe(true);
    expect(p.isInverse!({ records: [], spaces: {} })).toBe(false);
    p.revert(r.inverse);
    expect(JSON.stringify(p.toSeed())).toBe(before);
    const d = p.deleteItems(['b']);
    p.revert(d.inverse);
    expect(JSON.stringify(p.toSeed())).toBe(before);
  });

  it('is not the seed it was given: writes do not reach the original', () => {
    const seed = structuredClone(STATUS);
    const p = collectionPortOf(seed);
    p.tag(['c'], 'x');
    expect(seed.spaces.groups!.edges).toHaveLength(5);
    expect(p.toSeed().spaces.groups!.edges).toHaveLength(6);
  });

  it('a seed without the named space is an error that names the spaces it has', () => {
    expect(() => collectionPortOf(structuredClone(STATUS), { space: 'nope' })).toThrow(/groups/);
  });

  it('takes a text read: records are the ids the input declared, and the model runs on it', async () => {
    const seed = toCollectionSeed(await readText(CSV, { filename: 'r.csv' }));
    const p = collectionPortOf(seed);
    const model = createViewModel(p, { shell: 'single', layout: { kind: 'table' }, interaction: { tagCommit: 'immediate', dragDefault: 'add', selectionAcrossFilter: 'keep-visible' } } as never);
    expect(model.items().map((r) => r.id).sort()).toEqual(['carbonara', 'margherita', 'notes']);
    expect(model.scopes().find((s) => s.id === 'italian')!.count).toBe(2);
  });
});

describe('app.mount(el): the one call, drawn', () => {
  const els: HTMLElement[] = [];
  afterEach(() => els.splice(0).forEach((e) => e.remove()));
  const el = () => {
    const e = document.createElement('div');
    document.body.append(e);
    els.push(e);
    return e;
  };

  it('draws the shell of the chosen view over the data, and what is done there is in app.collection', async () => {
    const app = await polytag({ data: { text: CSV }, view: 'three-pane' });
    const host = el();
    const mounted = app.mount(host);
    expect(host.querySelector('[data-shell="three-pane"]')).not.toBeNull();
    expect([...host.querySelectorAll('[data-layout] [data-id]')].map((n) => n.getAttribute('data-id')).sort()).toEqual(['carbonara', 'margherita', 'notes']);
    (host.querySelector('[data-id="notes"] input[data-row-select]') as HTMLElement).click();
    (host.querySelector('[data-inspector] button[data-tag="italian"]') as HTMLElement).click();
    expect(mounted.toSeed().spaces.groups!.edges.some((e) => e.parent === 'italian' && e.child === 'notes')).toBe(true);
    expect(app.collection.spaces.groups!.edges.some((e) => e.child === 'notes')).toBe(false); // the app's own read is not touched
    mounted.destroy();
    expect(host.childElementCount).toBe(0);
  });

  it('mounts a board, a triage and a timeline the same way, and uses the spaces\' profile for the navigator', async () => {
    const seed = structuredClone(STATUS);
    const board = await polytag({ data: { seed }, view: 'board' });
    const h1 = el();
    board.mount(h1);
    expect(h1.querySelector('[data-layout-board]')).not.toBeNull();
    const triage = await polytag({ data: { seed }, view: 'triage' });
    const h2 = el();
    triage.mount(h2);
    expect(h2.querySelector('[data-triage-current]')!.getAttribute('data-id')).toBe('c');
    const fs = await polytag({ data: { text: '- id: a\n  children: [{id: x, children: [{id: p}]}]\n', format: 'yaml', grammar: 'nested' }, view: 'three-pane' });
    const h3 = el();
    fs.mount(h3);
    expect(h3.querySelector('[data-navigator]')!.getAttribute('data-surface')).toBe('tree');
  });

  it('a space can be chosen to draw, and an unknown one is refused', async () => {
    const app = await polytag({ data: { seed: structuredClone(STATUS) } });
    expect(() => app.mount(el(), { space: 'nope' })).toThrow(/groups/);
  });
});
