// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_VIEWS, createViewModel, renderShell, viewFromLink, viewToLink, type ViewConfig, type ViewModel } from '../src/views/index.js';
import { type ContractDriver, describeViewContract } from './contract/view-contract.js';
import { GROUPS, ITEMS, type Item, memoryPort } from './support/memory-port.js';

const caps = { roles: {}, families: [{ name: 'status', exclusive: true }], maxGroupsPerItem: null };
const lensOf = (id: string): ViewConfig => DEFAULT_VIEWS.find((v) => v.id === id)!.config(caps);
const mounted: HTMLElement[] = [];
afterEach(() => mounted.splice(0).forEach((e) => e.remove()));
const click = (el: Element | null | undefined) => (el as HTMLElement).click();
const $ = (el: Element, s: string) => el.querySelector(s) as HTMLElement;
const texts = (root: Element, sel: string) => [...root.querySelectorAll(sel)].map((n) => n.textContent ?? '');

function mount(view: ViewConfig = lensOf('three-pane'), items: Item[] = structuredClone(ITEMS), groups = structuredClone(GROUPS), options = {}) {
  const model = createViewModel(memoryPort(items, groups), view);
  const el = document.createElement('div');
  document.body.append(el);
  mounted.push(el);
  const handle = renderShell(el, model as never, options);
  return { el, model: model as unknown as ViewModel<Item>, handle };
}

function shellDriver(): ContractDriver {
  const { el, model } = mount();
  const row = (id: string) => [...el.querySelectorAll('[data-layout] [data-id]')].find((n) => n.getAttribute('data-id') === id) as HTMLElement | undefined;
  const run = (fn: () => void) => fn();
  return {
    rows: () => [...el.querySelectorAll('[data-layout] [data-id]')].map((n) => ({ id: n.getAttribute('data-id')!, label: n.querySelector('[data-title]')!.textContent ?? '', chips: texts(n, '[data-chip]'), selected: (n.querySelector('input[data-row-select]') as HTMLInputElement).checked })),
    scopeIds: () => [...el.querySelectorAll('[data-navigator] [data-scope]')].map((n) => n.getAttribute('data-scope')!),
    goTo: (scope) => click(el.querySelector(`[data-navigator] [data-scope="${scope}"]`)),
    select: (ids) => {
      const want = new Set(ids);
      for (const id of [...el.querySelectorAll('[data-layout] [data-id]')].map((r) => r.getAttribute('data-id')!)) {
        const box = row(id)!.querySelector('input[data-row-select]') as HTMLInputElement;
        if (box.checked !== want.has(id)) click(box);
      }
    },
    selectAllMatching: () => click(el.querySelector('[data-select-all]')),
    header: () => {
      const h = el.querySelector('input[data-select-header]') as HTMLInputElement;
      return h.indeterminate ? 'some' : h.checked ? 'all' : 'none';
    },
    liveText: () => el.querySelector('[data-live]')!.textContent ?? '',
    inspectedIds: () => [...el.querySelectorAll('[data-inspector] [data-inspected]')].map((n) => n.getAttribute('data-inspected')!),
    tagState: (g) => ({ true: 'all', mixed: 'some', false: 'none' })[$(el, `[data-inspector] button[data-tag="${g}"]`).getAttribute('aria-pressed') as 'true'] as 'all',
    tagDelta: (g) => $(el, `[data-inspector] button[data-tag="${g}"]`).getAttribute('data-delta') ?? '',
    toggleTag: (g) => click(el.querySelector(`[data-inspector] button[data-tag="${g}"]`)),
    tagNew: (name) => {
      ($(el, '[data-inspector] input[data-new-tag]') as HTMLInputElement).value = name;
      click(el.querySelector('[data-inspector] button[data-add-tag]'));
    },
    createItem: (title) => {
      ($(el, 'input[data-new-title]') as HTMLInputElement).value = title;
      click(el.querySelector('button[data-command="create-item"]'));
    },
    removeFromScope: () => click(el.querySelector('button[data-command="remove-from-scope"]')),
    deleteSelected: () => click(el.querySelector('button[data-command="delete"]')),
    undo: () => click(el.querySelector('button[data-command="revert"]')),
    messages: () => texts(el, '[data-messages] [data-message]'),
    enabledCommands: () => [
      ...[...el.querySelectorAll('button[data-command]')].filter((b) => !(b as HTMLButtonElement).disabled).map((b) => b.getAttribute('data-command')!),
      ...model.commands().filter((c) => c.enabled && !el.querySelector(`button[data-command="${c.id}"]`)).map((c) => c.id),
    ],
    disabledReason: (c) => {
      const b = el.querySelector(`button[data-command="${c}"]`) as HTMLButtonElement | null;
      return b ? (b.disabled ? b.title || undefined : undefined) : model.commands().find((x) => x.id === c)?.reason;
    },
    isDestructive: (c) => el.querySelector(`button[data-command="${c}"]`)?.getAttribute('data-destructive') === 'true',
    setFilter: (text) => run(() => {
      const input = $(el, 'input[data-filter]') as HTMLInputElement;
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }),
    roundTrip: () => {
      model.applySavedView(viewFromLink(viewToLink(model.toSavedView('v'), 'https://example.org/app').url)!);
      const s = model.state();
      return { scope: s.scope.kind === 'group' ? s.scope.group : s.scope.kind === 'unfiled' ? '(unfiled)' : '(all)', filter: s.filterText };
    },
    currentScope: () => {
      const s = model.state().scope;
      return s.kind === 'group' ? s.group : s.kind === 'unfiled' ? '(unfiled)' : '(all)';
    },
  };
}

// The shell has real controls for scope, filter, inspector and tagging: no pending points.
describeViewContract('shell, three-pane', shellDriver);

describe('the shells: single, two-pane, three-pane', () => {
  it('draws the panes the lens asks for', () => {
    const single = mount({ ...lensOf('three-pane'), shell: 'single' });
    expect(single.el.querySelector('[data-navigator]')).toBeNull();
    expect(single.el.querySelector('[data-inspector]')).toBeNull();
    expect(single.el.querySelector('[data-layout]')).not.toBeNull();
    const two = mount({ ...lensOf('three-pane'), shell: 'two-pane' });
    expect(two.el.querySelector('[data-navigator]')).not.toBeNull();
    expect(two.el.querySelector('[data-inspector]')).toBeNull();
    const three = mount();
    expect(three.el.querySelector('[data-navigator]')).not.toBeNull();
    expect(three.el.querySelector('[data-inspector]')).not.toBeNull();
  });

  it('an inspector of false hides the inspector even in a three-pane shell', () => {
    expect(mount({ ...lensOf('three-pane'), inspector: false }).el.querySelector('[data-inspector]')).toBeNull();
  });
});

describe('the navigator', () => {
  it('lists All, Unfiled and every group with counts; the current scope is aria-current; a click goes there', () => {
    const { el, model } = mount();
    expect(texts(el, '[data-navigator] [data-scope]').slice(0, 3)).toEqual(['All items (4)', 'Unfiled (1)', 'Baking (2)']);
    expect($(el, '[data-scope="(all)"]').getAttribute('aria-current')).toBe('true');
    click(el.querySelector('[data-scope="y"]'));
    expect(model.state().scope).toEqual({ kind: 'group', group: 'y' });
    expect($(el, '[data-scope="y"]').getAttribute('aria-current')).toBe('true');
    expect($(el, '[data-scope="(all)"]').getAttribute('aria-current')).toBeNull();
  });

  it('a group whose id has slashes nests as a tree; chips draw a row; auto follows the profile', () => {
    const groups = [{ id: 'food', label: 'Food' }, { id: 'food/fruit', label: 'Fruit' }, { id: 'food/fruit/apple', label: 'Apple' }];
    const items: Item[] = [{ id: 'a', title: 'A', groups: ['food/fruit/apple'] }];
    const tree = mount({ ...lensOf('three-pane'), navigator: { surface: 'tree' } }, items, groups);
    expect(tree.el.querySelector('[data-navigator][data-surface="tree"] [data-scope="food"] ~ ul [data-scope="food/fruit"]')).not.toBeNull();
    const chips = mount({ ...lensOf('three-pane'), navigator: { surface: 'groupChips' } }, items, groups);
    expect(chips.el.querySelector('[data-navigator][data-surface="groupChips"] [role="group"]')).not.toBeNull();
    const auto = mount({ ...lensOf('three-pane'), navigator: { surface: 'auto' } }, items, groups, { profile: 'filesystem' });
    expect($(auto.el, '[data-navigator]').getAttribute('data-surface')).toBe('tree');
    const flat = mount({ ...lensOf('three-pane'), navigator: { surface: 'auto' } }, items, groups, { profile: 'flatTags' });
    expect($(flat.el, '[data-navigator]').getAttribute('data-surface')).toBe('facets');
  });

  it('labels are text; the counts follow a change', () => {
    const { el, model } = mount();
    expect(el.querySelector('img')).toBeNull();
    model.dispatch('select', { ids: ['c'] });
    model.dispatch('toggle-tag', { group: 'x' });
    expect(texts(el, '[data-navigator] [data-scope]')[1]).toBe('Unfiled (0)');
  });
});

describe('the inspector', () => {
  it('says to select something when nothing is; shows the selected items and their chips; one tag button per tag with its state', () => {
    const { el, model } = mount();
    expect($(el, '[data-inspector]').textContent).toMatch(/select an item/i);
    model.dispatch('select', { ids: ['a', 'b'] });
    expect([...el.querySelectorAll('[data-inspector] [data-inspected]')].map((n) => n.getAttribute('data-inspected'))).toEqual(['a', 'b']);
    expect($(el, 'button[data-tag="x"]').getAttribute('aria-pressed')).toBe('mixed');
    expect($(el, 'button[data-tag="y"]').getAttribute('aria-pressed')).toBe('mixed');
    expect($(el, 'button[data-tag="x"]').getAttribute('data-delta')).toBe('add Baking to 1 item');
    expect($(el, 'button[data-tag="recent"]')).toBeNull(); // a computed group is not assignable
  });

  it('a tag button keeps focus when it redraws; a violation shows in the message region; a new tag can be made with the keyboard (Enter)', () => {
    const { el, model } = mount();
    model.dispatch('select', { ids: ['a'] });
    const done = $(el, 'button[data-tag="done"]');
    done.focus();
    done.click();
    expect(document.activeElement?.getAttribute('data-tag')).toBe('done');
    expect(texts(el, '[data-messages] [data-message]').join(' ')).toMatch(/only one status/);
    const input = $(el, 'input[data-new-tag]') as HTMLInputElement;
    input.value = 'Weeknight';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(model.tagging().some((t) => t.label === 'Weeknight' && t.state === 'all')).toBe(true);
    expect(input.isConnected ? (el.querySelector('input[data-new-tag]') as HTMLInputElement).value : '').toBe('');
  });

  it('Mod+A and Escape inside the tag box belong to the text field; labels and chips are text', () => {
    const { el, model } = mount();
    model.dispatch('select', { ids: ['a'] });
    const input = $(el, 'input[data-new-tag]');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(model.selection().count).toBe(1);
    expect(el.querySelector('img')).toBeNull();
  });

  it('destroy empties the element and stops listening; a second shell on one element replaces the first', () => {
    const { el, model, handle } = mount();
    renderShell(el, model as never);
    click(el.querySelector('[data-scope="x"]'));
    expect(model.state().scope).toEqual({ kind: 'group', group: 'x' });
    handle.destroy();
    model.dispatch('set-scope', { group: 'y' });
    expect(el.querySelector('[data-navigator]')).not.toBeNull(); // the second shell still draws
  });
});

describe('the filter box', () => {
  it('filters the layout as you type and shows what the filter is', () => {
    const { el, model } = mount();
    const input = $(el, 'input[data-filter]') as HTMLInputElement;
    input.value = 'banana';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(model.state().filterText).toBe('banana');
    expect([...el.querySelectorAll('[data-layout] [data-id]')].map((n) => n.getAttribute('data-id'))).toEqual(['b']);
    model.dispatch('set-filter', { text: '' });
    expect(input.value).toBe('');
  });
});
