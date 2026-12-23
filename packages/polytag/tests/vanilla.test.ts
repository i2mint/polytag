// @vitest-environment jsdom
/**
 * `polytag/vanilla` (i2mint/polytag#3, ADR 0006): zodal-groups' Miller columns and tree as the
 * shell's navigator, through `renderShell`'s `navigator` option, built from the model's groups.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { CollectionSeed } from '../src/collection-seed.js';
import { collectionPortOf } from '../src/seed-port.js';
import { groupsNavigator } from '../src/vanilla.js';
import { DEFAULT_VIEWS, createViewModel, renderShell, type NavigatorRenderer } from '../src/views/index.js';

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
const lens = DEFAULT_VIEWS.find((v) => v.id === 'miller')!.config({ roles: {}, families: [], maxGroupsPerItem: null });
const mounted: HTMLElement[] = [];
afterEach(() => mounted.splice(0).forEach((x) => x.remove()));
const mount = (navigator: NavigatorRenderer<never>) => {
  const model = createViewModel(collectionPortOf(structuredClone(SEED)), lens);
  const el = document.createElement('div');
  document.body.append(el);
  mounted.push(el);
  const handle = renderShell(el, model, { navigator: navigator as never });
  return { el, model, handle };
};
const columnIds = (el: Element) => [...el.querySelectorAll('.zg-column')].map((c) => [...c.querySelectorAll('[data-node-id]')].map((r) => r.getAttribute('data-node-id')));
const row = (el: Element, id: string, col = 0) => el.querySelectorAll('.zg-column')[col]!.querySelector(`[data-node-id="${id}"]`) as HTMLElement;
const rowIds = (el: Element) => [...el.querySelectorAll('[data-layout] [data-id]')].map((n) => n.getAttribute('data-id'));

describe('groupsNavigator: zodal-groups Miller columns in the shell', () => {
  it('replaces the shell’s own navigator; the first column is the top groups, no items; All and Unfiled above', () => {
    const { el } = mount(groupsNavigator({ surface: 'columns' }));
    expect(el.querySelector('[data-navigator]')!.getAttribute('data-surface')).toBe('custom');
    expect(el.querySelector('[data-navigator] [data-scope]')).toBeNull();
    expect(columnIds(el)[0]).toEqual(['food', 'work']);
    expect([...el.querySelectorAll('[data-scope-kind]')].map((b) => b.textContent)).toEqual(['All items', 'Unfiled']);
  });

  it('choosing a group goes to it, and its column opens', () => {
    const { el, model } = mount(groupsNavigator({ surface: 'columns' }));
    row(el, 'food').click();
    expect(model.state().scope).toEqual({ kind: 'group', group: 'food' });
    expect(columnIds(el)[1]).toEqual(['fruit', 'veg']);
    row(el, 'veg', 1).click();
    row(el, 'red', 2).click();
    expect(rowIds(el)).toEqual(['i1']);
    // reached through Vegetables: the columns keep that path
    expect(row(el, 'veg', 1).getAttribute('aria-selected')).toBe('true');
  });

  it('a scope set from elsewhere opens the path to it', () => {
    const { el, model } = mount(groupsNavigator({ surface: 'columns' }));
    model.dispatch('set-scope', { group: 'red' });
    expect(columnIds(el).length).toBeGreaterThanOrEqual(3);
    expect(row(el, 'red', 2).getAttribute('aria-selected')).toBe('true');
  });

  it('a new group is drawn after the write that makes it', () => {
    const { el, model } = mount(groupsNavigator({ surface: 'columns' }));
    model.dispatch('select', { ids: ['i3'] });
    model.dispatch('tag-new', { name: 'Urgent' });
    expect(columnIds(el)[0]).toContain('urgent');
  });

  it('the tree surface: choosing a group goes to it', () => {
    const { el, model } = mount(groupsNavigator({ surface: 'tree' }));
    const food = el.querySelector('[data-groups-navigator="tree"] [data-node-id="food"]') as HTMLElement;
    food.click();
    expect(model.state().scope).toEqual({ kind: 'group', group: 'food' });
  });

  it('destroying the shell destroys the navigator', () => {
    const { el, handle } = mount(groupsNavigator());
    handle.destroy();
    expect(el.querySelector('[data-groups-navigator]')).toBeNull();
  });
});

describe('the navigator option of renderShell', () => {
  it('is made once and told of every change', () => {
    let made = 0;
    let updates = 0;
    const { model } = mount(() => {
      made++;
      return { update: () => updates++, destroy: () => {} };
    });
    model.dispatch('set-scope', { group: 'food' });
    model.dispatch('select', { ids: ['i2'] });
    expect(made).toBe(1);
    expect(updates).toBeGreaterThanOrEqual(2);
  });
});

describe('groupsNavigator: review regressions', () => {
  const mountSeed = (seed: CollectionSeed, navigator: NavigatorRenderer<never>) => {
    const model = createViewModel(collectionPortOf(structuredClone(seed)), lens);
    const el = document.createElement('div');
    document.body.append(el);
    mounted.push(el);
    renderShell(el, model, { navigator: navigator as never });
    return { el, model };
  };

  it('a cycle among the groups is drawn (the edge back up left out), not thrown', () => {
    const seed: CollectionSeed = { records: [{ id: 'i1' }], spaces: { groups: { nodes: [{ id: 'i1' }, { id: 'a' }, { id: 'b' }], edges: [e('a', 'b'), e('b', 'a'), e('a', 'i1')] } } };
    for (const surface of ['tree', 'columns'] as const) {
      const { el } = mountSeed(seed, groupsNavigator({ surface }));
      expect(el.querySelector('[data-groups-navigator] [data-node-id="a"]')).not.toBeNull();
    }
  });

  it('a drawing that cannot be built keeps the last one and reports it', () => {
    const errors: unknown[] = [];
    // a diamond under a profile that allows one parent: refused by zodal-groups
    const { el } = mount(groupsNavigator({ surface: 'columns', profile: 'filesystem', onError: (x) => errors.push(x) }));
    expect(errors.length).toBe(1);
    expect(el.querySelector('[data-navigator] [data-scope-kind="all"]')).not.toBeNull();
  });

  it('a group whose id looks like a pseudo-scope stays a group', () => {
    const seed: CollectionSeed = { records: [{ id: 'i1' }], spaces: { groups: { nodes: [{ id: 'i1' }, { id: '(all)', label: 'Odd' }], edges: [e('(all)', 'i1')] } } };
    const { el, model } = mountSeed(seed, groupsNavigator({ surface: 'columns' }));
    row(el, '(all)').click();
    expect(model.state().scope).toEqual({ kind: 'group', group: '(all)' });
  });

  it('All items and Unfiled go there, and the columns let go of the group', () => {
    const { el, model } = mount(groupsNavigator({ surface: 'columns' }));
    row(el, 'food').click();
    (el.querySelector('[data-scope-kind="all"]') as HTMLElement).click();
    expect(model.state().scope).toEqual({ kind: 'all' });
    expect(el.querySelector('[data-scope-kind="all"]')!.getAttribute('aria-current')).toBe('true');
    expect(row(el, 'food').getAttribute('aria-selected')).toBe('false');
    (el.querySelector('[data-scope-kind="unfiled"]') as HTMLElement).click();
    expect(model.state().scope).toEqual({ kind: 'unfiled' });
  });

  it('the path the user took is kept across a redraw (a new group)', () => {
    const { el, model } = mount(groupsNavigator({ surface: 'columns' }));
    row(el, 'food').click();
    row(el, 'veg', 1).click();
    row(el, 'red', 2).click();
    model.dispatch('select', { ids: ['i3'] });
    model.dispatch('tag-new', { name: 'Urgent' });
    expect(row(el, 'veg', 1).getAttribute('aria-selected')).toBe('true');
  });

  it('the tree is the default, and lets go of a group the view has left', () => {
    const { el, model } = mount(groupsNavigator());
    expect(el.querySelector('[data-groups-navigator="tree"]')).not.toBeNull();
    (el.querySelector('[data-groups-navigator] [data-node-id="food"]') as HTMLElement).click();
    expect(model.state().scope).toEqual({ kind: 'group', group: 'food' });
    expect(el.querySelector('[data-groups-navigator] [aria-selected="true"]')?.getAttribute('data-node-id')).toBe('food');
    model.dispatch('set-scope', { scope: { kind: 'all' } });
    expect(el.querySelector('[data-groups-navigator] [aria-selected="true"]')).toBeNull();
  });

  it('a group listed twice under one parent is drawn once, not refused', () => {
    const seed: CollectionSeed = { records: [{ id: 'i1' }], spaces: { groups: { nodes: [{ id: 'i1' }, { id: 'a' }, { id: 'x' }], edges: [e('a', 'x'), { id: 'other:a/x', parent: 'a', child: 'x', kind: 'contains' }, e('x', 'i1')] } } };
    const errors: unknown[] = [];
    const { el } = mountSeed(seed, groupsNavigator({ surface: 'columns', onError: (x) => errors.push(x) }));
    expect(errors).toEqual([]);
    expect(row(el, 'a')).not.toBeNull();
  });

  it('a drawing that cannot be built is reported once, not on every change of scope', () => {
    const errors: unknown[] = [];
    const { model } = mount(groupsNavigator({ profile: 'filesystem', onError: (x) => errors.push(x) }));
    model.dispatch('set-scope', { scope: { kind: 'group', group: 'food' } });
    model.dispatch('set-scope', { scope: { kind: 'all' } });
    model.dispatch('set-scope', { scope: { kind: 'unfiled' } });
    expect(errors.length).toBe(1);
  });
});

describe('groupsNavigator: the tree keeps its view state (i2mint/polytag#74)', () => {
  const treeRow = (el: Element, id: string) => el.querySelector(`[data-groups-navigator] [data-node-id="${id}"]`) as HTMLElement | null;
  const selected = (el: Element) => [...el.querySelectorAll('[data-groups-navigator] [aria-selected="true"]')].map((n) => n.getAttribute('data-node-id'));

  it('a scope set from elsewhere opens the path to it and highlights it', () => {
    const { el, model } = mount(groupsNavigator({ surface: 'tree' }));
    expect(treeRow(el, 'red')).toBeNull(); // closed to the top level
    model.dispatch('set-scope', { scope: { kind: 'group', group: 'red' } });
    expect(treeRow(el, 'red')).not.toBeNull();
    expect(selected(el)).toEqual(['red']);
    expect(model.state().scope).toEqual({ kind: 'group', group: 'red' });
  });

  it('what the user opened survives a rebuild of the groups (a new group), and so does the highlight', () => {
    const { el, model } = mount(groupsNavigator({ surface: 'tree' }));
    treeRow(el, 'food')!.click(); // select: the tree opens it through the twisty
    (treeRow(el, 'food')!.querySelector('.zg-twisty') as HTMLElement).click();
    expect(treeRow(el, 'fruit')).not.toBeNull();
    const before = el.querySelector('.zg-tree');
    model.dispatch('select', { ids: ['i3'] });
    model.dispatch('tag-new', { name: 'Urgent' });
    expect(el.querySelector('.zg-tree')).not.toBe(before); // the tree was mounted again
    expect(treeRow(el, 'fruit')).not.toBeNull(); // still open
    expect(selected(el)).toEqual(['food']);
  });

  it('a scope set from elsewhere does not collapse what is open, and All clears the highlight', () => {
    const { el, model } = mount(groupsNavigator({ surface: 'tree' }));
    (treeRow(el, 'food')!.querySelector('.zg-twisty') as HTMLElement).click();
    model.dispatch('set-scope', { scope: { kind: 'group', group: 'red' } });
    expect(treeRow(el, 'veg')).not.toBeNull(); // opened by the user, still open
    expect(selected(el)).toEqual(['red']);
    model.dispatch('set-scope', { scope: { kind: 'all' } });
    expect(selected(el)).toEqual([]);
  });

  it('the tab stop and keyboard focus stay in the tree across a rebuild', () => {
    const { el, model } = mount(groupsNavigator({ surface: 'tree' }));
    treeRow(el, 'food')!.focus();
    model.dispatch('select', { ids: ['i3'] });
    model.dispatch('tag-new', { name: 'Urgent' });
    expect(el.querySelector('[data-groups-navigator]')!.contains(document.activeElement)).toBe(true);
  });
});
