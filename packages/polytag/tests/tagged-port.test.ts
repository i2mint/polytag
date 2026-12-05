// @vitest-environment jsdom
/**
 * `taggedPort(collection)` of `polytag/tagged` (i2mint/polytag#52, ADR 0004 §5): the view model over
 * zodal-groups' tagged collection. The 12-point contract runs over it with the contract's own dataset
 * (`ITEMS`, `GROUPS`: a status family with one tag per item), as a polytag app's seed; then what
 * only one shared state shows: a write made through the collection is seen by the view, and a write
 * made in the view is the collection's.
 */
import { describe, expect, it } from 'vitest';
import type { CollectionSeed } from '../src/collection-seed.js';
import { polytag } from '../src/index.js';
import { mountTagged, tagged, taggedPort } from '../src/tagged.js';
import { DEFAULT_VIEWS, createViewModel, viewFromLink, viewToLink, type ViewConfig } from '../src/views/index.js';
import { type ContractDriver, describeViewContract } from './contract/view-contract.js';
import { GROUPS, ITEMS } from './support/memory-port.js';

const caps = { roles: {}, families: [{ name: 'status', exclusive: true }], maxGroupsPerItem: null };
const lensOf = (id: string): ViewConfig => DEFAULT_VIEWS.find((v) => v.id === id)!.config(caps);

/** The contract's dataset as a seed: the status tags are children of a `status` family node (one per item). Its edges have no ids, as a plain JS caller may give them (`checkSeed` accepts that). */
const SEED = {
  records: ITEMS.map((i) => ({ id: i.id, label: i.title })),
  spaces: {
    groups: {
      nodes: [
        ...ITEMS.map((i) => ({ id: i.id })),
        ...GROUPS.filter((g) => !g.smart).map((g) => ({ id: g.id, label: g.label! })),
        { id: 'status', label: 'status', family: { maxPerItem: 1 } },
      ],
      edges: [
        ...ITEMS.flatMap((i) => i.groups.map((g) => ({ parent: g, child: i.id, kind: 'contains' }))),
        { parent: 'status', child: 'todo', kind: 'contains' },
        { parent: 'status', child: 'done', kind: 'contains' },
      ],
    },
  },
} as unknown as CollectionSeed;

const open = async (view: ViewConfig) => {
  const app = await polytag({ data: { seed: structuredClone(SEED) }, spaces: { groups: { profile: 'polyhierarchy' } } });
  const collection = await tagged(app);
  const port = await taggedPort(collection);
  return { collection, port, model: createViewModel(port, view) };
};

async function taggedDriver(view: ViewConfig): Promise<ContractDriver> {
  const { model } = await open(view);
  let last: unknown;
  const run = async (id: string, args?: Record<string, unknown>) => {
    const r = await model.dispatch(id, args);
    if (r.inverse !== undefined) last = r.inverse;
  };
  const scopeId = () => {
    const s = model.state().scope;
    return s.kind === 'group' ? s.group : s.kind === 'unfiled' ? '(unfiled)' : '(all)';
  };
  return {
    rows: () => model.items().map((r) => ({ id: r.id, label: r.label, chips: r.chips.map((c) => c.label), selected: r.selected })),
    scopeIds: () => model.scopes().map((s) => s.id),
    goTo: (scope) => run('set-scope', { group: scope }),
    select: (ids) => run('select', { ids }),
    selectAllMatching: () => run('select-all'),
    header: () => model.selection().header,
    liveText: () => model.selection().liveText,
    inspectedIds: () => model.inspected().map((r) => r.id),
    tagState: (g) => model.tagging().find((t) => t.group === g)!.state,
    tagDelta: (g) => model.tagging().find((t) => t.group === g)!.delta,
    toggleTag: (g) => run('toggle-tag', { group: g }),
    tagNew: (name) => run('tag-new', { name }),
    createItem: (title) => run('create-item', { record: { title } }),
    removeFromScope: () => run('remove-from-scope'),
    deleteSelected: () => run('delete'),
    undo: () => run('revert', { inverse: last }),
    messages: () => model.state().messages.flatMap((x) => [x.text, x.fix ?? '']),
    enabledCommands: () => model.commands().filter((c) => c.enabled).map((c) => c.id),
    disabledReason: (c) => model.commands().find((x) => x.id === c)?.reason,
    isDestructive: (c) => model.commands().find((x) => x.id === c)?.destructive === true,
    setFilter: (text) => run('set-filter', { text }),
    roundTrip: () => {
      const back = viewFromLink(viewToLink(model.toSavedView('v'), 'https://example.org/app').url);
      if (!back) throw new Error('the link did not read back');
      model.applySavedView(back);
      return { scope: scopeId(), filter: model.state().filterText };
    },
    currentScope: scopeId,
  };
}

describeViewContract('model over taggedPort (groups-collection), three-pane', () => taggedDriver(lensOf('three-pane')));

describe('one state: the view and the collection', () => {
  it('a write in the view is the collection’s, and undo is the collection’s inverse', async () => {
    const { collection, model } = await open(lensOf('three-pane'));
    model.dispatch('select', { ids: ['c'] });
    const r = await model.dispatch('toggle-tag', { group: 'y' });
    expect(r.ok).toBe(true);
    const has = () => [...collection.space('groups').edges.values()].some((e) => e.parent === 'y' && e.child === 'c');
    expect(has()).toBe(true);
    expect((await model.dispatch('revert')).ok).toBe(true);
    expect(has()).toBe(false);
  });

  it('a write made through the collection by someone else is read again and shown, and subscribers are told', async () => {
    const { collection, model } = await open(lensOf('three-pane'));
    let told = 0;
    model.subscribe(() => told++);
    await collection.tag(['c'], 'x');
    await model.settled();
    await new Promise((resolve) => setTimeout(resolve, 0)); // the port reads again, then tells the model
    expect(model.items().find((r) => r.id === 'c')!.chips.map((c) => c.label)).toEqual(['Baking']);
    expect(told).toBeGreaterThan(0);
  });

  it('a new tag is made in the collection, with its name as its label, by the first tagging', async () => {
    const { collection, model } = await open(lensOf('three-pane'));
    model.dispatch('select', { ids: ['c'] });
    expect((await model.dispatch('tag-new', { name: 'Gluten free' })).ok).toBe(true);
    expect(model.items().find((r) => r.id === 'c')!.chips.map((c) => c.label)).toEqual(['Gluten free']);
    const node = [...collection.space('groups').nodes.values()].find((n) => n.id === 'gluten-free') as { label?: string } | undefined;
    expect(node?.label).toBe('Gluten free');
  });

  it('deleting several items is one undo', async () => {
    const { model } = await open(lensOf('three-pane'));
    model.dispatch('select', { ids: ['b', 'c'] });
    expect((await model.dispatch('delete')).ok).toBe(true);
    expect(model.items().map((r) => r.id)).toEqual(['a', 'd']);
    expect((await model.dispatch('revert')).ok).toBe(true);
    expect(model.items().map((r) => r.id).sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('dispose stops listening to the collection; an unknown space is refused', async () => {
    const { collection, port, model } = await open(lensOf('three-pane'));
    port.dispose();
    await collection.tag(['c'], 'x');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(model.items().find((r) => r.id === 'c')!.chips).toEqual([]);
    await expect(taggedPort(collection, { space: 'nope' })).rejects.toThrow(/space 'nope' is not in the collection; it has: groups/);
  });
});

describe('tagged(): seed edges without ids', () => {
  it('keeps every membership (a group store keys edges by id)', async () => {
    const { collection } = await open(lensOf('three-pane'));
    expect([...collection.space('groups').edges.values()].filter((e) => ['a', 'b', 'd'].includes(e.child)).length).toBe(4);
  });
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('taggedPort: several views, and what fails part way (PR review regressions)', () => {
  it('two views on one port: a write in one shows in the other, and the one that made it keeps its undo', async () => {
    const { port, model: a } = await open(lensOf('three-pane'));
    const b = createViewModel(port, lensOf('three-pane'));
    a.dispatch('select', { ids: ['c'] });
    await a.dispatch('toggle-tag', { group: 'x' });
    await tick();
    expect(b.items().find((r) => r.id === 'c')!.chips.map((c) => c.label)).toEqual(['Baking']);
    expect(a.commands().find((c) => c.id === 'revert')?.enabled).toBe(true);
    expect(b.commands().find((c) => c.id === 'revert')?.enabled).toBe(false);
  });

  it('a read that fails after the collection wrote does not hide the write: it answers ok, with its undo', async () => {
    const app = await polytag({ data: { seed: structuredClone(SEED) }, spaces: { groups: { profile: 'polyhierarchy' } } });
    const collection = await tagged(app);
    const errors: unknown[] = [];
    const port = await taggedPort(collection, { onReadError: (e) => errors.push(e) });
    const getList = collection.provider.getList.bind(collection.provider);
    (collection.provider as { getList: unknown }).getList = async () => Promise.reject(new Error('network blip'));
    const r = await port.tag(['c'], 'x');
    expect(r.ok).toBe(true);
    expect(r.inverse).toBeDefined();
    expect(String(errors[0])).toMatch(/network blip/);
    (collection.provider as { getList: unknown }).getList = getList;
    expect((await port.revert(r.inverse)).ok).toBe(true);
    expect([...collection.space('groups').edges.values()].some((e) => e.parent === 'x' && e.child === 'c')).toBe(false);
  });

  it('a delete of several that fails on one keeps the undo of the others', async () => {
    const { collection, port } = await open(lensOf('three-pane'));
    const deleteItem = collection.deleteItem.bind(collection);
    (collection as { deleteItem: unknown }).deleteItem = async (id: string) => (id === 'c' ? Promise.reject(new Error('locked')) : deleteItem(id));
    const r = await port.deleteItems(['b', 'c', 'd']);
    expect(r.ok).toBe(false);
    expect(r.failed).toEqual([{ id: 'c', code: 'error', message: 'locked' }]);
    expect(port.list().map((x) => x.id)).toEqual(['a', 'c']);
    expect((await port.revert(r.inverse)).ok).toBe(true);
    expect(port.list().map((x) => x.id).sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('an undo of several that fails part way takes back the rest, and undoing again retries only what failed', async () => {
    const { collection, port } = await open(lensOf('three-pane'));
    const gone = await port.deleteItems(['b', 'd']);
    const revert = collection.revert.bind(collection);
    let refuse = true;
    let calls = 0;
    (collection as { revert: unknown }).revert = async (inv: never) => {
      calls++;
      if (refuse && calls === 1) return Promise.reject(new Error('busy')); // the first part undone (d, the last deleted)
      return revert(inv);
    };
    const first = await port.revert(gone.inverse);
    expect(first.ok).toBe(false);
    expect(port.list().map((x) => x.id).sort()).toEqual(['a', 'b', 'c']);
    refuse = false;
    calls = 0;
    expect((await port.revert(gone.inverse)).ok).toBe(true);
    expect(calls).toBe(1);
    expect(port.list().map((x) => x.id).sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('records are read to the end even from a provider that ignores pagination and gives no total', async () => {
    const { collection } = await open(lensOf('three-pane'));
    const getList = collection.provider.getList.bind(collection.provider);
    (collection.provider as { getList: unknown }).getList = async () => {
      const all = await getList({ pagination: { page: 1, pageSize: 100 } });
      return { data: all.data, total: undefined };
    };
    const port = await taggedPort(collection, { pageSize: 2 });
    expect(port.list().map((x) => x.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('a family refusal names what the item holds, never the tag being added', async () => {
    const { port } = await open(lensOf('three-pane'));
    const r = await port.tag(['a'], 'done');
    expect(r.failed).toEqual([{ id: 'a', code: 'violation', message: 'Apple pie already has To do; only one status tag is allowed', fix: 'remove To do first' }]);
  });

  it('toSeed() is the collection as read: a tag made in the view and not yet used is not in it', async () => {
    const { port } = await open(lensOf('three-pane'));
    expect((await port.createGroup('Someday')).created).toBe('someday');
    expect(port.groups().map((g) => g.id)).toContain('someday');
    expect(port.toSeed().spaces.groups!.nodes.map((n) => n.id)).not.toContain('someday');
  });
});

describe('taggedPort: second review regressions', () => {
  it('two views writing in turn: each keeps the undo of its own latest write', async () => {
    const { port, model: a } = await open(lensOf('three-pane'));
    const b = createViewModel(port, lensOf('three-pane'));
    b.dispatch('select', { ids: ['b'] });
    a.dispatch('select', { ids: ['c'] });
    const fromB = b.dispatch('toggle-tag', { group: 'x' });
    const fromA = a.dispatch('toggle-tag', { group: 'y' });
    await Promise.all([fromB, fromA]);
    await tick();
    expect(a.commands().find((c) => c.id === 'revert')?.enabled).toBe(true);
    expect(b.commands().find((c) => c.id === 'revert')?.enabled).toBe(false); // A wrote after B
  });

  it('a partial undo reports what it took back, with its redo', async () => {
    const { collection, port } = await open(lensOf('three-pane'));
    const gone = await port.deleteItems(['b', 'd']);
    const revert = collection.revert.bind(collection);
    let calls = 0;
    (collection as { revert: unknown }).revert = async (inv: never) => (++calls === 1 ? Promise.reject(new Error('busy')) : revert(inv));
    const r = await port.revert(gone.inverse);
    expect(r.ok).toBe(false);
    expect(r.succeeded.length).toBeGreaterThan(0);
    expect(r.inverse).toBeDefined();
  });
});

describe('app.mount over a tagged port, and mountTagged (i2mint/polytag#68)', () => {
  const fresh = async () => polytag({ data: { seed: structuredClone(SEED) }, spaces: { groups: { profile: 'polyhierarchy' } } });
  const text = (el: Element) => el.textContent ?? '';
  const told = (port: { subscribe?: (fn: (c?: any) => void) => () => void }) => {
    const seen: unknown[] = [];
    port.subscribe!((c) => seen.push(c));
    return seen;
  };

  it('mount takes a port: the view, the collection and the port share one state, and destroy leaves the port alone', async () => {
    const app = await fresh();
    const collection = await tagged(app);
    const port = await taggedPort(collection);
    const el = document.createElement('div');
    const mounted = app.mount(el, { port });
    expect(mounted.port).toBe(port);
    await mounted.model.dispatch('select', { ids: ['a'] });
    await mounted.model.dispatch('tag-new', { name: 'Fresh' });
    // the write went through the collection: a second view over the same port sees it
    const second = createViewModel(port, lensOf('three-pane'));
    expect(second.tagging().some((t) => t.label === 'Fresh')).toBe(true);
    expect(mounted.toSeed().spaces.groups!.edges.some((e) => e.parent === 'fresh' && e.child === 'a')).toBe(true);
    mounted.destroy();
    expect(text(el)).toBe(''); // the view is gone
    const seen = told(port);
    await collection.tag(['b'], 'later'); // the port still listens: it is the caller's
    await new Promise((r) => setTimeout(r, 30));
    expect(seen.length).toBeGreaterThan(0);
    port.dispose();
  });

  it('mountTagged builds the collection and the port, a write in the view is the collection\'s, and destroy stops the port it built', async () => {
    const app = await fresh();
    const m = await mountTagged(app, document.createElement('div'));
    const before = m.model.items().length;
    await m.model.dispatch('create-item', { record: { title: 'Brand new' } });
    expect(m.model.items().length).toBe(before + 1);
    expect(m.toSeed().records.some((r) => r.label === 'Brand new')).toBe(true);
    const seen = told(m.port);
    m.destroy();
    await m.collection.tag(['b'], 'after');
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toHaveLength(0); // disposed: it no longer tells anyone
  });

  it('mountTagged over a collection you hold shares state with it and leaves the collection alone on destroy', async () => {
    const app = await fresh();
    const collection = await tagged(app);
    const m = await mountTagged(app, document.createElement('div'), { collection });
    expect(m.collection).toBe(collection);
    m.destroy();
    const other = await taggedPort(collection);
    const seen = told(other);
    await collection.tag(['b'], 'still-works');
    await other.reload();
    expect(other.toSeed().spaces.groups!.edges.some((e) => e.parent === 'still-works')).toBe(true);
    expect(seen.length).toBeGreaterThan(0);
    other.dispose();
  });

  it('a space the app does not have is refused, and nothing is left listening', async () => {
    const app = await fresh();
    const port = await taggedPort(await tagged(app));
    expect(() => app.mount(document.createElement('div'), { port, space: 'nope' })).toThrow(/port shows the space "groups", not "nope"/);
    port.dispose();
  });

  it('the port\'s own space picks the profile, and a different `space` is refused', async () => {
    const app = await polytag({
      data: { seed: { records: [{ id: 'r', label: 'R' }], spaces: { topics: { nodes: [{ id: 'r' }, { id: 't' }], edges: [{ parent: 't', child: 'r', kind: 'contains' }] }, groups: { nodes: [{ id: 'r' }], edges: [] } } } as never },
      spaces: { groups: { profile: 'polyhierarchy' }, topics: { profile: 'taxonomy' } },
    });
    const port = await taggedPort(await tagged(app), { space: 'topics' });
    expect(port.space).toBe('topics');
    const el = document.createElement('div');
    const mounted = app.mount(el, { port });
    expect(mounted.model.items().map((r) => r.id)).toContain('r');
    mounted.destroy();
    expect(() => app.mount(document.createElement('div'), { port, space: 'groups' })).toThrow(/port shows the space "topics"/);
    port.dispose();
  });
});
