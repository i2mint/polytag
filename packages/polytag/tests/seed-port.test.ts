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

// ---- findings of the independent review

const lens = { shell: 'single', layout: { kind: 'table' }, interaction: { tagCommit: 'immediate', dragDefault: 'add', selectionAcrossFilter: 'keep-visible' } } as never;

describe('seed port, review fixes', () => {
  it('redo of tag-new re-tags (the redo parts are applied in order)', () => {
    const p = make();
    const m = createViewModel(p, lens);
    m.dispatch('select', { ids: ['c'] });
    const r = m.dispatch('tag-new', { name: 'Weeknight' });
    const u = m.dispatch('revert', { inverse: r.inverse });
    m.dispatch('revert', { inverse: u.inverse });
    expect(chips(p, 'c')).toContain('weeknight');
  });

  it('an inverse is an opaque token this port issued: forged, foreign, null and edited ones are refused', () => {
    const p = make();
    const other = make();
    const r = p.untag(['a'], 'x');
    expect(Object.keys(r.inverse as object)).toEqual([]);
    expect(p.revert({ records: [], spaces: {} }).ok).toBe(false);
    expect(p.revert(other.createGroup('k').inverse).ok).toBe(false);
    expect(p.revert(null).ok).toBe(false);
    expect(p.list()).toHaveLength(3);
    expect(p.revert(r.inverse).ok).toBe(true);
    expect(chips(p, 'a')).toEqual(['todo', 'x']);
  });

  it('a single undo can be redone', () => {
    const p = make();
    const r = p.untag(['a'], 'x');
    const u = p.revert(r.inverse);
    expect(u.inverse).toBeDefined();
    p.revert(u.inverse);
    expect(chips(p, 'a')).toEqual(['todo']);
  });

  it('reads are indexed: 5000 records and 20000 edges read in a fraction of a second', () => {
    const records = Array.from({ length: 5000 }, (_, i) => ({ id: `r${i}` }));
    const groups = Array.from({ length: 200 }, (_, i) => ({ id: `g${i}` }));
    const edges = records.flatMap((r, i) => [0, 1, 2, 3].map((k) => edge(i * 4 + k, `g${(i * 7 + k * 13) % 200}`, r.id)));
    const p = collectionPortOf({ records, spaces: { groups: { nodes: [...groups, ...records], edges } } });
    const m = createViewModel(p, lens);
    const t = performance.now();
    m.items();
    m.scopes();
    expect(performance.now() - t).toBeLessThan(500);
  });

  it('a declared profile is enforced; a guessed one is not; an unknown name is an error', async () => {
    const yaml = '- id: a\n  children: [{id: x, children: [{id: p}, {id: q}]}, {id: y}]\n';
    const guessed = await polytag({ data: { text: yaml, format: 'yaml', grammar: 'nested' } });
    const host = document.createElement('div');
    const m = guessed.mount(host);
    expect(m.port.tag(['p'], 'a').ok).toBe(true);
    const declared = await polytag({ data: { text: yaml, format: 'yaml', grammar: 'nested' }, spaces: { groups: { profile: 'filesystem' } } });
    expect(declared.mount(document.createElement('div')).port.tag(['p'], 'a').ok).toBe(false);
    expect(() => make(structuredClone(STATUS), 'nope')).toThrow(/profiles are/);
  });

  it('createGroup refuses a blank name and does not collide with a record; reuse is by id, with trimming', () => {
    const p = make();
    expect(p.createGroup('  ').ok).toBe(false);
    const g = p.createGroup('A');
    expect(g.created).not.toBe('a');
    expect(p.tag(['b'], g.created!).ok).toBe(true);
    expect(p.createGroup(' Weeknight ').created).toBe('weeknight');
    p.createGroup('weeknight');
    expect(p.toSeed().spaces.groups!.nodes.filter((n) => n.id === 'weeknight')).toHaveLength(1);
  });

  it('createItem applies the same limits as tag, and says what it dropped', () => {
    const p = make(structuredClone(STATUS), 'filesystem');
    const r = p.createItem({ label: 'E' } as never, { groups: ['nope', 'todo', 'done', 'x'] });
    expect(r.ok).toBe(false);
    expect(r.created).toBeDefined();
    expect(chips(p, r.created!)).toEqual(['todo']);
    expect(r.failed.map((f) => f.message).join(' ')).toMatch(/nope/);
  });

  it('a group in two families is held to both; the family root is not a tag; a limit below 1 is an error', () => {
    const seed: CollectionSeed = {
      records: [{ id: 'i' }],
      spaces: { groups: { nodes: [{ id: 'f1', family: { maxPerItem: 1 } }, { id: 'f2', family: { maxPerItem: 1 } }, { id: 'g' }, { id: 'h' }, { id: 'i' }], edges: [edge(0, 'f1', 'g'), edge(1, 'f2', 'g'), edge(2, 'f2', 'h'), edge(3, 'h', 'i')] } },
    };
    const p = collectionPortOf(seed);
    expect(p.tag(['i'], 'g').ok).toBe(false);
    expect(make().tag(['c'], 'status').ok).toBe(false);
    expect(() => collectionPortOf({ records: [], spaces: { groups: { nodes: [{ id: 's', family: { maxPerItem: 0 } }], edges: [] } } })).toThrow(/maxPerItem/);
  });

  it('only records are tagged, deleted or reported as deleted; a group is not an item', () => {
    const p = make();
    expect(p.tag(['zzz'], 'x').ok).toBe(false);
    expect(p.tag(['status'], 'todo').ok).toBe(false);
    expect(p.tag(['x'], 'x').ok).toBe(false);
    expect(p.deleteItems(['zzz'])).toMatchObject({ succeeded: [], inverse: undefined });
    p.deleteItems(['x']);
    expect(p.groups().some((g) => g.id === 'x')).toBe(true);
  });

  it('the small things: no inverse when nothing changed, copies out, default space, other spaces\' ids, payload errors name the record', () => {
    const p = make();
    expect(p.untag(['c'], 'x').inverse).toBeUndefined();
    expect(p.tag(['c'], 'nope').ok).toBe(false);
    const s = p.toSeed();
    (s.records as { id: string }[]).push({ id: 'z' });
    (p.list() as unknown as { id: string }[]).push({ id: 'y' });
    expect(p.toSeed().records).toHaveLength(3);
    const two: CollectionSeed = { records: [{ id: 'r' }], spaces: { links: { nodes: [{ id: 'l' }, { id: 'r' }], edges: [edge(0, 'l', 'r')] }, groups: { nodes: [{ id: 'g' }, { id: 'r' }], edges: [edge(0, 'g', 'r')] } } };
    expect(chips(collectionPortOf(two), 'r')).toEqual(['g']);
    const withItem: CollectionSeed = { records: [{ id: 'r' }], spaces: { groups: { nodes: [{ id: 'g' }, { id: 'r' }], edges: [] }, other: { nodes: [{ id: 'item-1' }], edges: [] } } };
    const q = collectionPortOf(withItem);
    expect(q.createItem({} as never, { groups: [] }).created).not.toBe('item-1');
    expect(() => collectionPortOf({ records: [{ id: 'bad', payload: () => 1 }], spaces: { groups: { nodes: [], edges: [] } } })).toThrow(/bad/);
  });

  it('a timeline reads its dates from the payload of a record, through the port\'s fieldOf', async () => {
    const seed = toCollectionSeed(await readText('[{"id":"a","when":"2020","tags":["x"]},{"id":"b","when":"2019","tags":[]}]', { format: 'json', grammar: 'tags-array' }));
    const p = collectionPortOf(seed);
    expect(p.fieldOf!(p.list()[0]!, 'when')).toBe('2020');
    const model = createViewModel(p, { shell: 'single', layout: { kind: 'timeline', startField: 'when' }, interaction: { tagCommit: 'immediate', dragDefault: 'add', selectionAcrossFilter: 'keep-visible' } } as never);
    expect(model.timeline().entries.map((e) => e.id)).toEqual(['a', 'b']);
  });
});
