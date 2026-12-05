/**
 * The view model over a port whose writes answer later (i2mint/polytag#52, ADR 0004): the same
 * 12-point contract as over the synchronous port, then what is new: one write at a time, view
 * commands that do not wait, `settled()`, a rejected write as a message.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_VIEWS, createViewModel, viewFromLink, viewToLink, type AsyncCollectionPort, type CollectionPort, type PortChange, type ViewConfig, type WriteResult } from '../src/views/index.js';
import { type ContractDriver, describeViewContract } from './contract/view-contract.js';
import { GROUPS, ITEMS, memoryPort, type Item } from './support/memory-port.js';

const caps = { roles: {}, families: [{ name: 'status', exclusive: true }], maxGroupsPerItem: null };
const lensOf = (id: string): ViewConfig => DEFAULT_VIEWS.find((v) => v.id === id)!.config(caps);

/**
 * The synchronous port with every write answering later; `log` records when each write starts and
 * ends, and `delayOf` how long each takes (default 0 ms, on a later tick).
 */
function later(inner: CollectionPort<Item>, log: string[] = [], delayOf: (name: string) => number = () => 0): AsyncCollectionPort<Item> {
  const defer = (name: string, run: () => WriteResult): Promise<WriteResult> => {
    log.push(`start ${name}`);
    return new Promise((resolve) => setTimeout(() => {
      log.push(name);
      resolve(run());
    }, delayOf(name)));
  };
  return {
    list: () => inner.list(),
    idOf: (r) => inner.idOf(r),
    labelOf: (r) => inner.labelOf!(r),
    memberships: (id) => inner.memberships(id),
    groups: () => inner.groups(),
    tag: (ids, g) => defer(`tag ${g} ${ids.join(',')}`, () => inner.tag(ids, g)),
    untag: (ids, g) => defer(`untag ${g} ${ids.join(',')}`, () => inner.untag(ids, g)),
    createGroup: (name) => defer(`createGroup ${name}`, () => inner.createGroup(name)),
    createItem: (record, o) => defer('createItem', () => inner.createItem(record, o)),
    deleteItems: (ids) => defer(`delete ${ids.join(',')}`, () => inner.deleteItems(ids)),
    revert: (inverse) => defer('revert', () => inner.revert(inverse)),
  };
}

function asyncDriver(view: ViewConfig): ContractDriver {
  const model = createViewModel(later(memoryPort(structuredClone(ITEMS), structuredClone(GROUPS))), view);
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
    messages: () => model.state().messages.flatMap((m) => [m.text, m.fix ?? '']),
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

for (const id of ['three-pane', 'file-manager', 'gallery', 'faceted', 'miller']) {
  describeViewContract(`model over an asynchronous port, ${id}`, () => asyncDriver(lensOf(id)));
}

describe('the model over an asynchronous port (ADR 0004)', () => {
  const make = (log: string[] = []) => createViewModel(later(memoryPort(structuredClone(ITEMS), structuredClone(GROUPS)), log), lensOf('three-pane'));

  it('a write answers with a Promise; a view command answers at once, even while a write is in flight', async () => {
    const model = make();
    model.dispatch('select', { ids: ['c'] });
    const pending = model.dispatch('toggle-tag', { group: 'x' });
    expect(pending).toBeInstanceOf(Promise);
    const now = model.dispatch('select', { ids: ['a'] });
    expect(now).not.toBeInstanceOf(Promise);
    expect(model.selection().ids).toEqual(['a']);
    expect((await pending).ok).toBe(true);
    expect(model.items().find((r) => r.id === 'c')!.chips.map((c) => c.group)).toContain('x');
  });

  it('writes run one at a time, in the order they were dispatched, each on the selection it was dispatched with', async () => {
    const log: string[] = [];
    // the first write is the slow one: without the queue the second would start, and end, before it
    const model = createViewModel(later(memoryPort(structuredClone(ITEMS), structuredClone(GROUPS)), log, (name) => (name === 'tag x c' ? 30 : 0)), lensOf('three-pane'));
    model.dispatch('select', { ids: ['c'] });
    const first = model.dispatch('tag', { group: 'x' });
    model.dispatch('select', { ids: ['d'] });
    const second = model.dispatch('tag', { group: 'todo' });
    const third = model.dispatch('delete');
    await model.settled();
    expect(log).toEqual(['start tag x c', 'tag x c', 'start tag todo d', 'tag todo d', 'start delete d', 'delete d']);
    expect((await first).ok && (await second).ok && (await third).ok).toBe(true);
  });

  it('settled() waits for every write in flight or waiting, and resolves at once when there is none', async () => {
    const model = make();
    await model.settled();
    model.dispatch('select', { ids: ['c', 'd'] });
    void model.dispatch('tag', { group: 'x' });
    void model.dispatch('untag', { group: 'x' });
    await model.settled();
    expect(model.items().filter((r) => r.chips.some((c) => c.group === 'x')).map((r) => r.id).sort()).toEqual(['a']);
  });

  it('a write that rejects is a failed command with a message, and the next write still runs', async () => {
    const inner = memoryPort(structuredClone(ITEMS), structuredClone(GROUPS));
    const port: AsyncCollectionPort<Item> = { ...later(inner), tag: async () => Promise.reject(new Error('the server is down')) };
    const model = createViewModel(port, lensOf('three-pane'));
    model.dispatch('select', { ids: ['c'] });
    const failed = model.dispatch('tag', { group: 'x' });
    const next = model.dispatch('delete');
    expect(await failed).toMatchObject({ ok: false });
    expect(model.state().messages.map((m) => m.text).join(' ')).toMatch(/the server is down/);
    expect((await next).ok).toBe(true);
  });

  it('undo of a composed change (a new tag and its tagging) reverts both parts, each answering later', async () => {
    const model = make();
    model.dispatch('select', { ids: ['c'] });
    const made = await model.dispatch('tag-new', { name: 'Urgent' });
    expect(made.ok).toBe(true);
    expect(model.items().find((r) => r.id === 'c')!.chips.map((c) => c.label)).toContain('Urgent');
    const undone = await model.dispatch('revert');
    expect(undone.ok).toBe(true);
    expect(model.items().find((r) => r.id === 'c')!.chips.map((c) => c.label)).not.toContain('Urgent');
  });

  // ---- what a write acts on is fixed when it is dispatched (ADR 0004 §3; the PR review's findings) ----
  const slow = (log: string[], items: Item[] = structuredClone(ITEMS), view = lensOf('three-pane')) =>
    createViewModel(later(memoryPort(items, structuredClone(GROUPS)), log, (name) => (name.startsWith('tag ') ? 30 : 0)), view);

  it('remove-from-scope takes the item out of the group the person was in, not the one they moved to', async () => {
    const log: string[] = [];
    const model = slow(log);
    model.dispatch('select', { ids: ['c'] });
    void model.dispatch('tag', { group: 'y' }); // in flight
    model.dispatch('set-scope', { group: 'x' });
    model.dispatch('select', { ids: ['a'] });
    void model.dispatch('remove-from-scope');
    model.dispatch('set-scope', { group: 'todo' });
    await model.settled();
    expect(log.filter((l) => !l.startsWith('start'))).toEqual(['tag y c', 'untag x a']);
  });

  it('a toggle decides tag or untag over the items it was dispatched for', async () => {
    const log: string[] = [];
    const model = slow(log);
    model.dispatch('select', { ids: ['b'] });
    void model.dispatch('tag', { group: 'todo' }); // in flight
    model.dispatch('select', { ids: ['c'] }); // c has no x: the toggle adds it
    void model.dispatch('toggle-tag', { group: 'x' });
    model.dispatch('select', { ids: ['a', 'd'] }); // both have x: had this selection decided, it would remove it
    await model.settled();
    expect(log.filter((l) => !l.startsWith('start'))).toEqual(['tag todo b', 'tag x c']);
  });

  it('triage files the item the person saw, even pressed twice before the first write ends', async () => {
    const log: string[] = [];
    const items: Item[] = [
      { id: 'u1', title: 'First', groups: [] },
      { id: 'u2', title: 'Second', groups: [] },
    ];
    const model = slow(log, items, DEFAULT_VIEWS.find((v) => v.id === 'triage')!.config(caps));
    expect(model.triage().current?.id).toBe('u1');
    void model.dispatch('triage-assign', { group: 'x' });
    void model.dispatch('triage-assign', { group: 'y' });
    await model.settled();
    expect(log.filter((l) => !l.startsWith('start'))).toEqual(['tag x u1', 'tag y u1']);
  });

  it('a delete takes only its own items out of the selection: what was selected meanwhile stays', async () => {
    const model = slow([]);
    model.dispatch('select', { ids: ['c'] });
    void model.dispatch('tag', { group: 'x' }); // in flight
    model.dispatch('select', { ids: ['d'] });
    const gone = model.dispatch('delete');
    model.dispatch('select', { ids: ['a', 'b'] });
    await gone;
    expect(model.selection().ids).toEqual(['a', 'b']);
  });

  it('busy() is true while a write is in flight or waiting, and subscribers hear it change', async () => {
    const model = slow([]);
    const seen: boolean[] = [];
    model.subscribe(() => seen.push(model.busy()));
    expect(model.busy()).toBe(false);
    model.dispatch('select', { ids: ['c'] });
    const w = model.dispatch('tag', { group: 'x' });
    expect(model.busy()).toBe(true);
    await w;
    await model.settled();
    await Promise.resolve();
    expect(model.busy()).toBe(false);
    expect(seen).toContain(true);
    expect(seen.at(-1)).toBe(false);
  });

  it('over a synchronous port a write is never a Promise and never busy', () => {
    const model = createViewModel(memoryPort(structuredClone(ITEMS), structuredClone(GROUPS)), lensOf('three-pane'));
    model.dispatch('select', { ids: ['c'] });
    const r = model.dispatch('tag', { group: 'x' });
    expect(r).not.toBeInstanceOf(Promise);
    expect(model.busy()).toBe(false);
  });

  it('a port notice naming this model’s own write keeps its undo; any other notice drops it', async () => {
    const inner = memoryPort(structuredClone(ITEMS), structuredClone(GROUPS));
    const listeners: ((change?: PortChange) => void)[] = [];
    const port: AsyncCollectionPort<Item> = { ...later(inner), subscribe: (l) => (listeners.push(l), () => {}) };
    const model = createViewModel(port, lensOf('three-pane'));
    model.dispatch('select', { ids: ['c'] });
    const r = await model.dispatch('tag', { group: 'x' });
    expect(r.ok).toBe(true);
    // the port tells every listener about its write, naming its result: still this model's to undo
    const origin = (await (port.tag(['b'], 'x') as Promise<WriteResult>)); // a stand-in result the model never saw
    listeners.forEach((l) => l({ origin }));
    expect(model.commands().find((c) => c.id === 'revert')?.enabled).toBe(false);
  });

  it('a select-all made while a delete is in flight stays a select-all', async () => {
    const model = slow([]);
    model.dispatch('select', { ids: ['c'] });
    void model.dispatch('tag', { group: 'x' }); // in flight
    model.dispatch('select', { ids: ['d'] });
    const gone = model.dispatch('delete');
    model.dispatch('select-all');
    await gone;
    expect([...model.selection().ids].sort()).toEqual(['a', 'b', 'c']);
  });

  it('a delete pressed twice while the first is waiting deletes once', async () => {
    const log: string[] = [];
    const model = slow(log);
    model.dispatch('select', { ids: ['c'] });
    void model.dispatch('tag', { group: 'x' }); // in flight
    model.dispatch('select', { ids: ['d'] });
    const first = model.dispatch('delete');
    const again = await model.dispatch('delete');
    expect(again).toMatchObject({ ok: false, messages: [{ text: 'already being deleted' }] });
    expect((await first).ok).toBe(true);
    await model.settled();
    expect(log.filter((l) => l.startsWith('delete'))).toEqual(['delete d']);
  });

  it('busy() is already false when the last write’s answer reaches the caller', async () => {
    const model = slow([]);
    model.dispatch('select', { ids: ['c'] });
    const seen = await Promise.resolve(model.dispatch('tag', { group: 'x' })).then(() => model.busy());
    expect(seen).toBe(false);
  });
});

describe('whenDone (renderers)', () => {
  it('a rejected command still calls back, as a failed result, so a pending control is released', async () => {
    const { whenDone } = await import('../src/views/when-done.js');
    const got: unknown[] = [];
    const error = console.error;
    console.error = () => {};
    whenDone(Promise.reject(new Error('boom')), (r) => got.push(r));
    await new Promise((resolve) => setTimeout(resolve, 0));
    console.error = error;
    expect(got).toEqual([{ ok: false, messages: [{ kind: 'error', text: 'boom' }] }]);
  });
});

