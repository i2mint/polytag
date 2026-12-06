import { describe, expect, it } from 'vitest';
import { DEFAULT_VIEWS, createViewModel, type CollectionPort, type WriteResult } from '../src/views/index.js';
import { GROUPS, ITEMS, type Item, memoryPort } from './support/memory-port.js';

// Findings of the independent review of the view model (i2mint/polytag#3, S1).

const lens = DEFAULT_VIEWS.find((v) => v.id === 'three-pane')!.config({ roles: {}, maxGroupsPerItem: null });
const fresh = (extra: Item[] = [], smart: Record<string, string[]> = {}) =>
  memoryPort([...structuredClone(ITEMS), ...extra], structuredClone(GROUPS), { smartMembers: smart });
const ids = (m: ReturnType<typeof createViewModel>) => m.items().map((r) => r.id).sort();
const wrap = (port: ReturnType<typeof fresh>, over: Partial<CollectionPort<Item>>): CollectionPort<Item> => ({ ...port, ...over });

describe('undo of a combined command', () => {
  it('tag-new, undone, restores the collection (and a failed tag after a created group is still undoable)', () => {
    const m = createViewModel(fresh(), lens);
    m.dispatch('select', { ids: ['c'] });
    const r = m.dispatch('tag-new', { name: 'Weeknight' });
    expect(m.dispatch('revert', { inverse: r.inverse }).ok).toBe(true);
    expect(ids(m)).toEqual(['a', 'b', 'c', 'd']);
    expect(m.tagging().some((t) => t.label === 'Weeknight')).toBe(false);
  });

  it('a tag-new whose tagging fails everywhere keeps the inverse of the created group', () => {
    const port = fresh();
    const m = createViewModel(wrap(port, { tag: (i) => ({ ok: false, succeeded: [], failed: i.map((id) => ({ id, code: 'violation', message: 'no' })) }) }), lens);
    m.dispatch('select', { ids: ['c'] });
    const r = m.dispatch('tag-new', { name: 'Weeknight' });
    expect(r.ok).toBe(false);
    expect(r.inverse).toBeDefined();
  });
});

describe('a partial undo of a combined command (i2mint/polytag#83)', () => {
  it('trims the parts that did revert: undoing again retries only what failed', () => {
    const port = fresh();
    const calls: unknown[] = [];
    let refuse = true;
    const flaky = wrap(port, {
      revert: (inverse) => {
        calls.push(inverse);
        // the tagging is undone first (it was made last): fail it once
        if (refuse && calls.length === 1) return { ok: false, succeeded: [], failed: [{ id: 'c', code: 'error', message: 'busy' }] };
        return port.revert(inverse);
      },
    });
    const m = createViewModel(flaky, lens);
    m.dispatch('select', { ids: ['c'] });
    const made = m.dispatch('tag-new', { name: 'Weeknight' });

    const first = m.dispatch('revert', { inverse: made.inverse });
    expect(first.ok).toBe(false);
    expect(calls).toHaveLength(2); // both parts were tried

    refuse = false;
    calls.length = 0;
    const again = m.dispatch('revert', { inverse: made.inverse });
    expect(again.ok).toBe(true);
    expect(calls).toHaveLength(1); // only the tagging that failed: the group is not undone twice
    expect(m.items().find((r) => r.id === 'c')!.chips.some((c) => c.label === 'Weeknight')).toBe(false);
  });
});

describe('selection never outlives the scope', () => {
  it('an item tagged out of the unfiled scope is not tagged again by the next command', () => {
    const port = fresh([{ id: 'e', title: 'Eclair', groups: [] }]);
    const m = createViewModel(port, lens);
    m.dispatch('set-scope', { group: '(unfiled)' });
    m.dispatch('select', { ids: ['c'] });
    m.dispatch('tag', { group: 'x' });
    m.dispatch('select', { ids: ['e'], how: 'add' });
    m.dispatch('tag', { group: 'y' });
    expect(port.list().find((i) => i.id === 'c')!.groups).toEqual(['x']);
    expect(m.selection().hiddenSelectedCount).toBe(0);
  });

  it('the live text blames the filter only for what the filter hides', () => {
    const m = createViewModel(fresh(), lens);
    m.dispatch('select', { ids: ['a', 'b'] });
    m.dispatch('set-filter', { text: 'apple' });
    expect(m.selection().liveText).toMatch(/1 hidden by the filter/);
  });
});

describe('dispatch is safe for untrusted callers and ports that throw', () => {
  it('malformed args and a throwing port become messages, not exceptions', () => {
    const m = createViewModel(fresh(), lens);
    expect(() => m.dispatch('select', null as never)).not.toThrow();
    expect(m.dispatch('select', { ids: 'b' as never }).ok).toBe(false);
    const boom = createViewModel(wrap(fresh(), { tag: () => { throw new Error('network down'); } }), lens);
    boom.dispatch('select', { ids: ['a'] });
    const r = boom.dispatch('tag', { group: 'y' });
    expect(r.ok).toBe(false);
    expect(r.messages[0]!.text).toMatch(/network down/);
  });

  it('a group inherited through the prototype is not a group argument; a record cannot name its own id or groups', () => {
    const port = fresh();
    const m = createViewModel(port, lens);
    m.dispatch('select', { ids: ['c'] });
    expect(m.dispatch('tag', Object.create({ group: 'x' })).ok).toBe(false);
    m.dispatch('create-item', { record: { title: 'Z', id: 'a', groups: ['x', 'y'] } });
    expect(port.list().filter((i) => i.id === 'a')).toHaveLength(1);
    expect(port.list().find((i) => i.title === 'Z')!.groups).toEqual([]);
  });

  it('a failed write that explains nothing still says it failed', () => {
    const silent = (): WriteResult => ({ ok: false, succeeded: [], failed: [] });
    const m = createViewModel(wrap(fresh(), { tag: silent }), lens);
    m.dispatch('select', { ids: ['a'] });
    expect(m.dispatch('tag', { group: 'y' }).messages.length).toBeGreaterThan(0);
  });
});

describe('groups that do not exist, are computed, or are held only through a parent', () => {
  it('going to a missing group is refused; a saved view of one falls back to everything, saying so', () => {
    const m = createViewModel(fresh(), lens);
    const r = m.dispatch('set-scope', { group: 'gone' });
    expect(r.ok).toBe(false);
    expect(m.state().scope.kind).toBe('all');
    m.applySavedView({ name: 'v', viewConfig: lens, scope: { group: 'gone', descendants: false, includeSmart: false } });
    expect(m.state().scope.kind).toBe('all');
    expect(m.state().messages[0]!.text).toMatch(/gone/);
  });

  it('a new item in a computed group says it falls outside it', () => {
    const m = createViewModel(fresh(), lens);
    m.dispatch('set-scope', { group: 'recent' });
    const r = m.dispatch('create-item', { record: { title: 'Z' } });
    expect(r.messages.map((x) => x.text).join(' ')).toMatch(/Recent/);
  });

  it('remove-from-scope is disabled when no selected item is in the group by hand, with the reason', () => {
    const m = createViewModel(fresh([], { x: ['c'] }), lens);
    m.dispatch('set-scope', { group: 'x' });
    m.dispatch('select', { ids: ['c'] });
    const cmd = m.commands().find((c) => c.id === 'remove-from-scope')!;
    expect(cmd.enabled).toBe(false);
    expect(cmd.reason).toMatch(/computed|parent|by hand/);
  });

  it('a saved view says what it covers: smart members are shown, so includeSmart is true', () => {
    const m = createViewModel(fresh([], { x: ['c'] }), lens);
    m.dispatch('set-scope', { group: 'x' });
    expect(m.toSavedView('v').scope).toMatchObject({ group: 'x', includeSmart: true });
    expect(() => m.toSavedView('')).not.toThrow();
  });

  it('applying a saved view with parts the model does not apply says so', () => {
    const m = createViewModel(fresh(), lens);
    m.applySavedView({ name: 'v', viewConfig: lens, sort: [{ field: 'title', direction: 'asc' }] });
    expect(m.state().messages.map((x) => x.text).join(' ')).toMatch(/sort/);
  });
});

describe('commands', () => {
  it('a tag can be created with nothing selected, and reused case-insensitively', () => {
    const m = createViewModel(fresh(), lens);
    expect(m.commands().find((c) => c.id === 'tag-new')!.enabled).toBe(true);
    m.dispatch('tag-new', { name: 'Baking' });
    expect(m.tagging().filter((t) => t.label.toLowerCase() === 'baking')).toHaveLength(1);
  });

  it('a scope can be given as a value, so a group named like a sentinel stays reachable', () => {
    const m = createViewModel(fresh(), lens);
    m.dispatch('set-scope', { scope: { kind: 'unfiled' } });
    expect(m.state().scope.kind).toBe('unfiled');
    m.dispatch('set-scope', { scope: { kind: 'group', group: 'x' } });
    expect(m.state().scope).toEqual({ kind: 'group', group: 'x' });
  });

  it('the filter reads the label and what the port offers as search text, not every field', () => {
    const port = wrap(fresh(), { list: () => [{ id: 'q', title: 'Quiche', groups: [], secretNote: 'password hunter2' } as Item] });
    const m = createViewModel(port, lens);
    m.dispatch('set-filter', { text: 'hunter2' });
    expect(m.items()).toHaveLength(0);
    m.dispatch('set-filter', { text: 'quiche' });
    expect(m.items()).toHaveLength(1);
  });

  it('delete says how many it will remove and how many are hidden', () => {
    const m = createViewModel(fresh(), lens);
    m.dispatch('select', { ids: ['a', 'b'] });
    m.dispatch('set-filter', { text: 'apple' });
    expect(m.commands().find((c) => c.id === 'delete')!.label).toMatch(/2 items \(1 hidden\)/);
  });
});

describe('behaviours the contract left unchecked', () => {
  it('untag removes, toggle deselects, a new scope clears the selection, delete clears it', () => {
    const m = createViewModel(fresh(), lens);
    m.dispatch('select', { ids: ['a'] });
    m.dispatch('untag', { group: 'x' });
    expect(m.items().find((r) => r.id === 'a')!.chips.map((c) => c.group)).toEqual(['todo']);
    m.dispatch('select', { ids: ['a'], how: 'toggle' });
    expect(m.selection().count).toBe(0);
    m.dispatch('select', { ids: ['b'] });
    m.dispatch('set-scope', { group: 'x' });
    expect(m.selection().count).toBe(0);
    m.dispatch('select', { ids: ['d'] });
    m.dispatch('set-scope', { group: '(all)' });
    m.dispatch('select', { ids: ['d'] });
    m.dispatch('delete');
    expect(m.selection().count).toBe(0);
  });

  it('scope counts are counts, Unfiled does not count a smart-only item as filed, and query mode marks every row', () => {
    const m = createViewModel(fresh([], { recent: ['c'] }), lens);
    const count = (id: string) => m.scopes().find((s) => s.id === id)!.count;
    expect([count('(all)'), count('x'), count('y'), count('(unfiled)')]).toEqual([4, 2, 1, 1]);
    m.dispatch('select-all');
    expect(m.items().every((r) => r.selected)).toBe(true);
    expect(m.inspected()).toHaveLength(4);
  });

  it('a violation is a violation, and a partial write reports what was done', () => {
    const m = createViewModel(fresh(), lens);
    m.dispatch('select', { ids: ['a', 'b'] }); // a has "To do", b has no status
    const r = m.dispatch('tag', { group: 'done' });
    expect(r.messages.some((x) => x.kind === 'violation')).toBe(true);
    expect(r.messages.some((x) => x.kind === 'info' && /1 item done/.test(x.text))).toBe(true);
    expect(r.inverse).toBeDefined();
  });

  it('subscribers hear about a refused command too, and about a change the port makes itself', () => {
    const port = fresh();
    let notify: () => void = () => {};
    const sub = wrap(port, { subscribe: (l: () => void) => { notify = l; return () => {}; } } as never);
    const m = createViewModel(sub, lens);
    let calls = 0;
    m.subscribe(() => calls++);
    m.dispatch('delete'); // nothing selected: refused
    expect(calls).toBe(1);
    notify();
    expect(calls).toBe(2);
  });
});

describe('a render is cheap on a big collection', () => {
  it('items, selection, tagging, commands and scopes together read each item a few times, not once per group', () => {
    const N = 5000;
    const items: Item[] = Array.from({ length: N }, (_, i) => ({ id: `i${i}`, title: `Item ${i}`, groups: [`g${i % 20}`] }));
    const groups = Array.from({ length: 20 }, (_, i) => ({ id: `g${i}`, label: `G${i}` }));
    const port = memoryPort(items, groups);
    let calls = 0;
    const counted = { ...port, memberships: (id: string) => { calls++; return port.memberships(id); } } as CollectionPort<Item>;
    const m = createViewModel(counted, lens);
    m.dispatch('select-all');
    calls = 0;
    m.items(); m.selection(); m.inspected(); m.tagging(); m.commands(); m.scopes();
    expect(calls).toBeLessThan(N * 3);
  });
});
