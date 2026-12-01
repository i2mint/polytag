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

  it('forbid refuses an item that already holds several tags of the family, and changes nothing', () => {
    const { model, port } = make([{ id: 'm', title: 'Both', groups: ['todo', 'done'] }]);
    (port as { snapshot(): unknown }).snapshot();
    model.dispatch('select', { ids: ['m'] });
    const r = model.dispatch('move-to-column', { group: 'todo' });
    expect(r.ok).toBe(false);
    expect(r.messages[0]!.text).toMatch(/several status/);
    expect(port.list()[0]!.groups).toEqual(['todo', 'done']);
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
    expect([...el.querySelectorAll('[data-column]')].map((c) => c.getAttribute('data-column'))).toEqual(['todo', 'done', '(none)']);
    expect([...$(el, '[data-column="todo"]').querySelectorAll('[data-id]')].map((n) => n.getAttribute('data-id'))).toEqual(['a']);
    expect($(el, '[data-column="(none)"] h3').textContent).toMatch(/No status \(3\)/);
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
    expect($(el, '[data-column="(conflict)"] [data-id="m"]')).not.toBeNull();
  });

  it('labels are text', () => {
    const { el } = mount();
    expect(el.querySelector('img')).toBeNull();
  });
});
