// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { DEFAULT_VIEWS, boardOf, createViewModel, renderLayout, type GroupInfo, type ViewConfig } from '../src/views/index.js';
import { GROUPS, ITEMS, type Item, memoryPort } from './support/memory-port.js';

const caps = { roles: {}, families: [{ name: 'status', exclusive: true }], maxGroupsPerItem: null };
const boardLens = (multiValue: 'duplicate' | 'primary' | 'forbid' = 'forbid', showEmpty = true): ViewConfig => ({
  ...DEFAULT_VIEWS.find((v) => v.id === 'board')!.config(caps),
  layout: { kind: 'board', groupBy: { family: 'status' }, multiValue, showEmpty },
});
const groups: GroupInfo[] = [...GROUPS];
const row = (id: string, ...tags: string[]) => ({ id, label: id, record: {} as never, selected: false, chips: tags.map((g) => ({ group: g, label: g, kind: 'static' as const, removable: true })) });

describe('boardOf: columns from a family, a card in a column by its tags', () => {
  const rows = [row('a', 'todo'), row('b', 'done'), row('c'), row('d', 'todo', 'done'), row('e', 'x')];

  it('one column per tag of the family, in the groups order, then the cards with none', () => {
    const b = boardOf(rows, groups, { family: 'status', multiValue: 'primary', showEmpty: true });
    expect(b.columns.map((c) => [c.id, c.cards.map((x) => x.id)])).toEqual([['todo', ['a', 'd']], ['done', ['b']]]);
    expect(b.none.map((x) => x.id)).toEqual(['c', 'e']);
    expect(b.distinct).toBe(5);
  });

  it('multiValue: primary puts a card in its first tag only; duplicate in each, counted once; forbid sets it apart as a conflict', () => {
    expect(boardOf(rows, groups, { family: 'status', multiValue: 'duplicate', showEmpty: true }).columns.map((c) => c.cards.length)).toEqual([2, 2]);
    const dup = boardOf(rows, groups, { family: 'status', multiValue: 'duplicate', showEmpty: true });
    expect(dup.distinct).toBe(5);
    const forbid = boardOf(rows, groups, { family: 'status', multiValue: 'forbid', showEmpty: true });
    expect(forbid.columns.map((c) => c.cards.map((x) => x.id))).toEqual([['a'], ['b']]);
    expect(forbid.conflicts.map((x) => x.id)).toEqual(['d']);
  });

  it('showEmpty false leaves out a column nobody is in', () => {
    const only = [row('a', 'todo')];
    expect(boardOf(only, groups, { family: 'status', multiValue: 'primary', showEmpty: false }).columns.map((c) => c.id)).toEqual(['todo']);
    expect(boardOf(only, groups, { family: 'status', multiValue: 'primary', showEmpty: true }).columns.map((c) => c.id)).toEqual(['todo', 'done']);
  });

  it('a family with no groups is no columns, and every card is in none', () => {
    const b = boardOf(rows, groups, { family: 'nope', multiValue: 'primary', showEmpty: true });
    expect(b.columns).toEqual([]);
    expect(b.none).toHaveLength(5);
  });
});

describe('move-to-column: a menu twin of dragging', () => {
  const make = (items: Item[] = structuredClone(ITEMS), multiValue: 'duplicate' | 'primary' | 'forbid' = 'forbid') => {
    const port = memoryPort(items, structuredClone(GROUPS));
    return { port, model: createViewModel(port, boardLens(multiValue)) };
  };

  it('moves the selection to the column: the other tags of the family go, the rest stay; undo puts it back', () => {
    const { model, port } = make();
    model.dispatch('select', { ids: ['a', 'c'] }); // a: To do, c: nothing
    const r = model.dispatch('move-to-column', { group: 'done' });
    expect(r.ok).toBe(true);
    expect(port.list().find((i) => i.id === 'a')!.groups.sort()).toEqual(['done', 'x']);
    expect(port.list().find((i) => i.id === 'c')!.groups).toEqual(['done']);
    expect(model.dispatch('revert').ok).toBe(true);
    expect(port.list().find((i) => i.id === 'a')!.groups.sort()).toEqual(['todo', 'x']);
    expect(port.list().find((i) => i.id === 'c')!.groups).toEqual([]);
  });

  it('is disabled with a reason outside a board, with nothing selected, and for a group of another family', () => {
    const { model } = make();
    expect(model.commands().find((c) => c.id === 'move-to-column')!.enabled).toBe(false);
    model.dispatch('select', { ids: ['a'] });
    expect(model.dispatch('move-to-column', { group: 'x' }).ok).toBe(false); // x is not a status
    const table = createViewModel(memoryPort(structuredClone(ITEMS), structuredClone(GROUPS)), DEFAULT_VIEWS.find((v) => v.id === 'three-pane')!.config(caps));
    table.dispatch('select', { ids: ['a'] });
    expect(table.commands().find((c) => c.id === 'move-to-column')!.reason).toMatch(/board/);
  });

  it('forbid sets a conflict card apart on the board, and moving it to one column is how it is fixed, with a message saying what went', () => {
    const { model, port } = make([{ id: 'm', title: 'Both', groups: ['todo', 'done'] }]);
    model.dispatch('select', { ids: ['m'] });
    const r = model.dispatch('move-to-column', { group: 'todo' });
    expect(r.ok).toBe(true);
    expect(port.list()[0]!.groups).toEqual(['todo']);
    expect(r.messages.map((m) => m.text).join(' ')).toMatch(/Done/);
  });

  it('primary and duplicate accept it and leave exactly the target', () => {
    for (const mv of ['primary', 'duplicate'] as const) {
      const { model, port } = make([{ id: 'm', title: 'Both', groups: ['todo', 'done', 'x'] }], mv);
      model.dispatch('select', { ids: ['m'] });
      model.dispatch('move-to-column', { group: 'todo' });
      expect(port.list()[0]!.groups.sort()).toEqual(['todo', 'x']);
    }
  });
});

describe('the board DOM', () => {
  const mount = (items: Item[] = structuredClone(ITEMS)) => {
    const model = createViewModel(memoryPort(items, structuredClone(GROUPS)), boardLens());
    const el = document.createElement('div');
    document.body.append(el);
    renderLayout(el, model);
    return { el, model };
  };
  const $ = (el: Element, s: string) => el.querySelector(s) as HTMLElement;

  it('draws a column per tag with its cards, a column for the untagged, and the counts', () => {
    const { el } = mount();
    expect(el.querySelector('[data-layout="board"]')).not.toBeNull();
    expect([...el.querySelectorAll('[data-column]')].map((c) => c.getAttribute('data-column'))).toEqual(['todo', 'done']);
    expect(el.querySelector('[data-bucket="none"]')).not.toBeNull();
    expect([...$(el, '[data-column="todo"]').querySelectorAll('[data-id]')].map((n) => n.getAttribute('data-id'))).toEqual(['a']);
    expect($(el, '[data-bucket="none"] h3').textContent).toMatch(/No status \(3\)/);
  });

  it('each column has a "move selected here" button, the menu twin of a drop; it needs a selection', () => {
    const { el, model } = mount();
    const move = () => $(el, '[data-column="done"] button[data-move-to]') as HTMLButtonElement;
    expect(move().disabled).toBe(true);
    ($(el, '[data-id="b"] input[data-row-select]') as HTMLInputElement).click();
    expect(move().disabled).toBe(false);
    move().click();
    expect([...$(el, '[data-column="done"]').querySelectorAll('[data-id]')].map((n) => n.getAttribute('data-id'))).toEqual(['b']);
    expect(model.items().find((r) => r.id === 'b')!.chips.map((c) => c.group)).toEqual(['y', 'done']);
  });

  it('a card with several tags of an exclusive family is set apart as a conflict, not hidden', () => {
    const { el } = mount([{ id: 'm', title: 'Both', groups: ['todo', 'done'] }]);
    expect($(el, '[data-bucket="conflict"] [data-id="m"]')).not.toBeNull();
  });

  it('labels are text', () => {
    const { el } = mount();
    expect(el.querySelector('img')).toBeNull();
  });
});


// ---- findings of the independent review

const wrapPort = (port: ReturnType<typeof memoryPort>, over: Record<string, unknown>) => ({ ...port, ...over }) as typeof port;

describe('a move never loses an item its status', () => {
  it('a refused target tag leaves the item where it was, says so, and can be undone', () => {
    const inner = memoryPort(structuredClone(ITEMS), structuredClone(GROUPS));
    const port = wrapPort(inner, {
      tag: (ids: readonly string[], g: string) =>
        g === 'done' ? { ok: false, succeeded: [], failed: ids.map((id) => ({ id, code: 'violation', message: `${id} cannot be done` })) } : inner.tag(ids, g),
    });
    const model = createViewModel(port, boardLens());
    model.dispatch('select', { ids: ['a'] });
    const r = model.dispatch('move-to-column', { group: 'done' });
    expect(r.ok).toBe(false);
    expect(port.list().find((i) => i.id === 'a')!.groups.sort()).toEqual(['todo', 'x']);
    expect(r.messages.map((m) => m.text).join(' ')).toMatch(/stayed in To do/);
  });

  it('a mixed selection: the refused item keeps its tag, the others move, one undo restores all', () => {
    const inner = memoryPort(structuredClone(ITEMS), structuredClone(GROUPS));
    const port = wrapPort(inner, {
      tag: (ids: readonly string[], g: string) => {
        const ok = g === 'done' ? ids.filter((i) => i !== 'a') : [...ids];
        const bad = g === 'done' ? ids.filter((i) => i === 'a') : [];
        const r = ok.length ? inner.tag(ok, g) : { ok: true, succeeded: [] as string[], failed: [], inverse: undefined };
        return { ...r, ok: bad.length === 0 && r.ok, failed: [...r.failed, ...bad.map((id) => ({ id, code: 'violation', message: `${id} refused` }))] };
      },
    });
    const model = createViewModel(port, boardLens());
    model.dispatch('select', { ids: ['a', 'c'] });
    model.dispatch('move-to-column', { group: 'done' });
    expect(port.list().find((i) => i.id === 'a')!.groups).toContain('todo');
    expect(port.list().find((i) => i.id === 'c')!.groups).toEqual(['done']);
    expect(model.dispatch('revert').ok).toBe(true);
    expect(port.list().find((i) => i.id === 'c')!.groups).toEqual([]);
    expect(port.list().find((i) => i.id === 'a')!.groups.sort()).toEqual(['todo', 'x']);
  });

  it('a port that can retag in one write is asked to, once, with one inverse', () => {
    const inner = memoryPort(structuredClone(ITEMS), structuredClone(GROUPS));
    const calls: unknown[] = [];
    const port = wrapPort(inner, { retag: (ids: readonly string[], change: unknown) => (calls.push([ids, change]), inner.tag(ids, 'done')) });
    const model = createViewModel(port, boardLens());
    model.dispatch('select', { ids: ['c'] });
    model.dispatch('move-to-column', { group: 'done' });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual([['c'], { remove: ['todo'], add: 'done' }]);
  });
});

describe('the board, smaller things', () => {
  it('the move label says how many are hidden; the move buttons are named by their column', () => {
    const model = createViewModel(memoryPort(structuredClone(ITEMS), structuredClone(GROUPS)), boardLens());
    model.dispatch('select', { ids: ['a', 'b'] });
    model.dispatch('set-filter', { text: 'banana' });
    expect(model.commands().find((c) => c.id === 'move-to-column')!.label).toMatch(/hidden/);
    const el = document.createElement('div');
    renderLayout(el, model);
    const names = [...el.querySelectorAll('button[data-move-to]')].map((b) => b.getAttribute('aria-label'));
    expect(new Set(names).size).toBe(names.length);
    expect(names[0]).toMatch(/To do/);
  });

  it('a disabled move button says why', () => {
    const model = createViewModel(memoryPort(structuredClone(ITEMS), structuredClone(GROUPS)), boardLens());
    const el = document.createElement('div');
    renderLayout(el, model);
    expect((el.querySelector('button[data-move-to]') as HTMLButtonElement).title).toMatch(/select items/);
  });

  it('focus stays on the copy of a duplicated card that was used', () => {
    const model = createViewModel(memoryPort([{ id: 'm', title: 'M', groups: ['todo', 'done'] }], structuredClone(GROUPS), { exclusiveFamilies: [] }), boardLens('duplicate'));
    const el = document.createElement('div');
    document.body.append(el);
    renderLayout(el, model);
    const copies = () => [...el.querySelectorAll<HTMLInputElement>('input[data-row-select="m"]')];
    copies()[1]!.focus();
    copies()[1]!.click();
    expect(document.activeElement).toBe(copies()[1]);
  });

  it('duplicate group ids make one column; a group named like a bucket does not clash; a renamed empty column is redrawn', () => {
    const dup = boardOf([row('a', 'todo')], [...groups, { id: 'todo', label: 'To do again', family: 'status' }], { family: 'status', multiValue: 'primary', showEmpty: true });
    expect(dup.columns.map((c) => c.id)).toEqual(['todo', 'done']);
    const port = memoryPort(structuredClone(ITEMS), [...structuredClone(GROUPS), { id: '(none)', label: 'Odd', family: 'status' }]);
    const el = document.createElement('div');
    const model = createViewModel(port, boardLens());
    renderLayout(el, model);
    expect(el.querySelectorAll('[data-bucket="none"]')).toHaveLength(1);
    expect(el.querySelectorAll('[data-column="(none)"]')).toHaveLength(1);
    ((port.groups() as { id: string; label?: string }[]).find((g) => g.id === 'done')!).label = 'Finished';
    model.refresh();
    expect(el.querySelector('[data-column="done"] h3')!.textContent).toMatch(/Finished/);
  });

  it('smart family groups are neither columns nor targets; the none and conflict buckets have no move button; a move untags only the other tags', () => {
    const late: GroupInfo = { id: 'late', label: 'Late', family: 'status', smart: true };
    const port = memoryPort([{ id: 'a', title: 'A', groups: ['todo'] }], [...structuredClone(GROUPS), late], { smartMembers: { late: ['a'] } });
    const model = createViewModel(port, boardLens());
    expect(boardOf(model.items(), model.groups(), { family: 'status', multiValue: 'forbid', showEmpty: true }).columns.map((c) => c.id)).toEqual(['todo', 'done']);
    model.dispatch('select', { ids: ['a'] });
    expect(model.dispatch('move-to-column', { group: 'late' }).ok).toBe(false);
    expect(port.list()[0]!.groups).toEqual(['todo']);
    const calls: string[] = [];
    const spied = wrapPort(memoryPort([{ id: 'm', title: 'M', groups: ['todo', 'done'] }], structuredClone(GROUPS)), {});
    const inner = spied.untag;
    spied.untag = (ids, g) => (calls.push(g), inner(ids, g));
    const m2 = createViewModel(spied, boardLens('primary'));
    m2.dispatch('select', { ids: ['m'] });
    m2.dispatch('move-to-column', { group: 'todo' });
    expect(calls).toEqual(['done']);
    const el = document.createElement('div');
    renderLayout(el, createViewModel(memoryPort([{ id: 'm', title: 'M', groups: ['todo', 'done'] }, { id: 'c', title: 'C', groups: [] }], structuredClone(GROUPS)), boardLens('forbid')));
    expect(el.querySelector('[data-bucket] button[data-move-to]')).toBeNull();
  });
});
