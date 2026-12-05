// @vitest-environment jsdom
/**
 * Miller columns in the shell's own navigator, and the layout's structure key (i2mint/polytag#3):
 * the top groups, then one column per group of the trail to the current one; a group under two
 * parents is shown under the one it was reached through; the scope set from elsewhere rebuilds the
 * trail; arrow keys move within and between columns. `itemsKey()` lets a renderer skip walking rows.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { CollectionSeed } from '../src/collection-seed.js';
import { collectionPortOf } from '../src/seed-port.js';
import { DEFAULT_VIEWS, createViewModel, renderShell, type ViewConfig } from '../src/views/index.js';
import { GROUPS, ITEMS, memoryPort } from './support/memory-port.js';

const e = (parent: string, child: string) => ({ id: `contains:${parent}/${child}`, parent, child, kind: 'contains' });
const SEED: CollectionSeed = {
  records: [
    { id: 'i1', label: 'Tomato' },
    { id: 'i2', label: 'Pear' },
    { id: 'i3', label: 'Report' },
  ],
  spaces: {
    groups: {
      nodes: [{ id: 'i1' }, { id: 'i2' }, { id: 'i3' }, { id: 'food', label: 'Food' }, { id: 'fruit', label: 'Fruit' }, { id: 'veg', label: 'Vegetables' }, { id: 'red', label: 'Red' }, { id: 'work', label: 'Work' }],
      edges: [e('food', 'fruit'), e('food', 'veg'), e('fruit', 'red'), e('veg', 'red'), e('red', 'i1'), e('fruit', 'i2'), e('work', 'i3')],
    },
  },
};
const caps = { roles: {}, families: [], maxGroupsPerItem: null };
const miller: ViewConfig = DEFAULT_VIEWS.find((v) => v.id === 'miller')!.config(caps);
const columnsLens: ViewConfig = { ...miller, navigator: { surface: 'columns' } };

const mounted: HTMLElement[] = [];
afterEach(() => mounted.splice(0).forEach((x) => x.remove()));
const mount = (view = columnsLens, seed = SEED) => {
  const model = createViewModel(collectionPortOf(structuredClone(seed)), view);
  const el = document.createElement('div');
  document.body.append(el);
  mounted.push(el);
  renderShell(el, model);
  return { el, model };
};
const columns = (el: Element) => [...el.querySelectorAll('[data-navigator] [data-column]')].map((c) => [...c.querySelectorAll('[data-scope]')].map((b) => b.getAttribute('data-scope')));
const btn = (el: Element, col: number, id: string) => el.querySelector(`[data-column="${col}"] [data-scope="${id}"]`) as HTMLButtonElement;
const key = (target: Element, k: string) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));

describe('Miller columns', () => {
  it('the first column is All, Unfiled and the top groups; a click opens the group’s column and goes to it', () => {
    const { el, model } = mount();
    expect(columns(el)).toEqual([['(all)', '(unfiled)', 'food', 'work']]);
    btn(el, 0, 'food').click();
    expect(model.state().scope).toEqual({ kind: 'group', group: 'food' });
    expect(columns(el)).toEqual([['(all)', '(unfiled)', 'food', 'work'], ['fruit', 'veg']]);
    btn(el, 1, 'fruit').click();
    expect(columns(el)).toEqual([['(all)', '(unfiled)', 'food', 'work'], ['fruit', 'veg'], ['red']]);
    expect(btn(el, 1, 'fruit').getAttribute('aria-current')).toBe('true');
    expect(btn(el, 0, 'food').getAttribute('data-in-trail')).toBe('true');
    expect(btn(el, 0, 'food').getAttribute('aria-expanded')).toBe('true');
  });

  it('a group under two parents is shown under the one it was reached through', () => {
    const { el } = mount();
    btn(el, 0, 'food').click();
    btn(el, 1, 'veg').click();
    btn(el, 2, 'red').click();
    expect(el.querySelector('[data-column="2"]')!.getAttribute('aria-label')).toBe('Vegetables, in Food');
    expect(btn(el, 1, 'veg').getAttribute('data-in-trail')).toBe('true');
    expect(btn(el, 1, 'fruit').getAttribute('data-in-trail')).toBeNull();
  });

  it('a click in an earlier column cuts the trail there', () => {
    const { el } = mount();
    btn(el, 0, 'food').click();
    btn(el, 1, 'fruit').click();
    btn(el, 0, 'work').click();
    expect(columns(el)).toEqual([['(all)', '(unfiled)', 'food', 'work']]);
    btn(el, 0, '(all)').click();
    expect(columns(el)).toHaveLength(1);
  });

  it('a scope set from elsewhere (a command, a saved view) rebuilds the trail up its first parents', () => {
    const { el, model } = mount();
    model.dispatch('set-scope', { group: 'red' });
    expect(columns(el)).toEqual([['(all)', '(unfiled)', 'food', 'work'], ['fruit', 'veg'], ['red']]);
    expect(btn(el, 2, 'red').getAttribute('aria-current')).toBe('true');
  });

  it('arrow keys: Down and Up within a column, Right into the next (opening it), Left back to the parent', () => {
    const { el } = mount();
    btn(el, 0, 'food').focus();
    key(document.activeElement!, 'ArrowDown');
    expect(document.activeElement?.getAttribute('data-scope')).toBe('work');
    key(document.activeElement!, 'ArrowUp');
    expect(document.activeElement?.getAttribute('data-scope')).toBe('food');
    key(document.activeElement!, 'ArrowRight');
    expect(document.activeElement?.getAttribute('data-scope')).toBe('fruit');
    key(document.activeElement!, 'ArrowLeft');
    expect(document.activeElement?.getAttribute('data-scope')).toBe('food');
  });

  it('without group parents from the port, groups nest by `/` in their ids', () => {
    const groups = [{ id: 'food', label: 'Food' }, { id: 'food/fruit', label: 'Fruit' }, { id: 'work', label: 'Work' }];
    const model = createViewModel(memoryPort([{ id: 'a', title: 'A', groups: ['food/fruit'] }], groups), columnsLens);
    const el = document.createElement('div');
    document.body.append(el);
    mounted.push(el);
    renderShell(el, model);
    expect(columns(el)).toEqual([['(all)', '(unfiled)', 'food', 'work']]);
    btn(el, 0, 'food').click();
    expect(columns(el)[1]).toEqual(['food/fruit']);
  });

  it('groups in a cycle with nothing above them are still reachable', () => {
    const seed: CollectionSeed = { records: [{ id: 'i1' }], spaces: { groups: { nodes: [{ id: 'i1' }, { id: 'p' }, { id: 'q' }], edges: [e('p', 'q'), e('q', 'p'), e('p', 'i1')] } } };
    const { el } = mount(columnsLens, seed);
    expect(columns(el)[0]).toContain('p');
    btn(el, 0, 'p').click();
    expect(columns(el)[1]).toEqual(['q']);
  });
});

describe('itemsKey: the rows are redrawn when the items change, not when the selection does', () => {
  it('changes with the data, the scope and the text filter; not with the selection', () => {
    const model = createViewModel(memoryPort(structuredClone(ITEMS), structuredClone(GROUPS)), DEFAULT_VIEWS.find((v) => v.id === 'three-pane')!.config({ ...caps, families: [{ name: 'status', exclusive: true }] }));
    const k0 = model.itemsKey();
    model.dispatch('select', { ids: ['a'] });
    expect(model.itemsKey()).toBe(k0);
    model.dispatch('toggle-tag', { group: 'y' });
    const k1 = model.itemsKey();
    expect(k1).not.toBe(k0);
    model.dispatch('set-scope', { group: 'x' });
    expect(model.itemsKey()).not.toBe(k1);
    const k2 = model.itemsKey();
    model.dispatch('set-filter', { text: 'apple' });
    expect(model.itemsKey()).not.toBe(k2);
  });

  it('a row element survives a selection change, and is redrawn after a write', () => {
    const { el, model } = mount(DEFAULT_VIEWS.find((v) => v.id === 'three-pane')!.config(caps));
    const row = () => el.querySelector('[data-layout] [data-id="i2"]');
    const before = row();
    model.dispatch('select', { ids: ['i2'] });
    expect(row()).toBe(before);
    model.dispatch('toggle-tag', { group: 'work' });
    expect(row()).not.toBe(before);
    expect(row()!.textContent).toContain('Work');
  });
});

describe('Miller columns: review regressions', () => {
  it('a scope set to a group in a cycle under a root shows the whole path to it', () => {
    const seed: CollectionSeed = { records: [{ id: 'i1' }], spaces: { groups: { nodes: [{ id: 'i1' }, { id: 'r' }, { id: 'a' }, { id: 'b' }], edges: [e('r', 'a'), e('b', 'a'), e('a', 'b'), e('b', 'i1')] } } };
    const { el, model } = mount(columnsLens, seed);
    model.dispatch('set-scope', { group: 'b' });
    expect(columns(el)).toEqual([['(all)', '(unfiled)', 'r'], ['a'], ['b'], ['a']]); // b contains a (the cycle): its column lists it
    expect(btn(el, 2, 'b').getAttribute('aria-current')).toBe('true');
  });

  it('a group drawn in two columns keeps the focus on the copy clicked', () => {
    // a → b → c and a → c: with the trail a, b, c is in column 1 and column 2
    const seed: CollectionSeed = { records: [{ id: 'i1' }], spaces: { groups: { nodes: [{ id: 'i1' }, { id: 'a' }, { id: 'b' }, { id: 'c' }], edges: [e('a', 'b'), e('b', 'c'), e('a', 'c'), e('c', 'i1')] } } };
    const { el } = mount(columnsLens, seed);
    btn(el, 0, 'a').click();
    btn(el, 1, 'b').click();
    btn(el, 2, 'c').focus();
    btn(el, 2, 'c').click();
    expect(document.activeElement?.closest('[data-column]')?.getAttribute('data-column')).toBe('2');
  });

  it('an arrow with a modifier is left to the browser', () => {
    const { el } = mount();
    btn(el, 0, 'food').click();
    btn(el, 1, 'fruit').focus();
    const ev = new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(document.activeElement?.getAttribute('data-scope')).toBe('fruit');
  });

  it('the tree nests by the port’s parents too (under the first parent)', () => {
    const { el } = mount({ ...columnsLens, navigator: { surface: 'tree' } });
    expect(el.querySelector('[data-surface="tree"] [data-scope="food"] ~ ul [data-scope="fruit"]')).not.toBeNull();
  });

  it('the triage key follows the queue', () => {
    const model = createViewModel(memoryPort([{ id: 'u1', title: 'U1', groups: [] }, { id: 'u2', title: 'U2', groups: [] }], structuredClone(GROUPS)), DEFAULT_VIEWS.find((v) => v.id === 'triage')!.config(caps));
    const k0 = model.itemsKey();
    model.dispatch('triage-skip');
    expect(model.itemsKey()).not.toBe(k0);
  });
});

describe('Miller columns: keyboard and ARIA (i2mint/polytag#71)', () => {
  const stops = (el: Element, col: number) => [...el.querySelectorAll<HTMLElement>(`[data-column="${col}"] button[data-scope]`)].filter((b) => b.tabIndex === 0).map((b) => b.getAttribute('data-scope'));

  it('one Tab stop per column: the group in the trail, else the first', () => {
    const { el } = mount();
    expect(stops(el, 0)).toEqual(['(all)']);
    btn(el, 0, 'food').click();
    expect(stops(el, 0)).toEqual(['food']);
    expect(stops(el, 1)).toEqual(['fruit']);
    btn(el, 1, 'veg').click();
    expect(stops(el, 1)).toEqual(['veg']);
  });

  it('the stop follows the focus within a column', () => {
    const { el } = mount();
    btn(el, 0, 'food').click();
    btn(el, 1, 'veg').focus();
    expect(stops(el, 1)).toEqual(['veg']);
    btn(el, 0, 'work').focus();
    expect(stops(el, 0)).toEqual(['work']);
  });

  it('an expanded group points at its column, and a column is a named list', () => {
    const { el } = mount();
    btn(el, 0, 'food').click();
    const col = el.querySelector('[data-column="1"]')!;
    expect(btn(el, 0, 'food').getAttribute('aria-controls')).toBe(col.id);
    expect(col.getAttribute('role')).toBe('list');
    expect(col.getAttribute('aria-label')).toBe('Food');
    btn(el, 1, 'fruit').click();
    expect(el.querySelector('[data-column="2"]')!.getAttribute('aria-label')).toBe('Fruit, in Food');
    expect(btn(el, 0, 'work').hasAttribute('aria-controls')).toBe(false);
  });
});
