// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_VIEWS, LAYOUT_COMMANDS, createViewModel, renderLayout, viewFromLink, viewToLink, type ViewConfig, type ViewModel } from '../src/views/index.js';
import { type ContractDriver, describeViewContract } from './contract/view-contract.js';
import { GROUPS, ITEMS, memoryPort } from './support/memory-port.js';

const caps = { roles: {}, families: [{ name: 'status', exclusive: true }], maxGroupsPerItem: null };
const lensOf = (id: string): ViewConfig => DEFAULT_VIEWS.find((v) => v.id === id)!.config(caps);
const mounted: HTMLElement[] = [];
afterEach(() => mounted.splice(0).forEach((e) => e.remove()));

const click = (el: Element | null) => (el as HTMLElement).click();
const texts = (root: Element, sel: string) => [...root.querySelectorAll(sel)].map((n) => n.textContent ?? '');

/** The layout is driven through the DOM; the shell's concerns (scope, filter, inspector, links) go through the model. */
function layoutDriver(layout: 'table' | 'list' | 'cards' | 'board' | 'timeline' | 'calendar'): ContractDriver & { el: HTMLElement; model: ViewModel<never> } {
  const base = lensOf('three-pane');
  const view: ViewConfig = { ...base, layout: layout === 'table' ? { kind: 'table' } : layout === 'list' ? { kind: 'list' } : layout === 'board' ? { kind: 'board', groupBy: { family: 'status' }, multiValue: 'primary', showEmpty: true } : layout === 'timeline' ? { kind: 'timeline', startField: 'when' } : layout === 'calendar' ? { kind: 'calendar', dateField: 'when', range: 'month' } : { kind: 'cards' } };
  const model = createViewModel(memoryPort(structuredClone(ITEMS), structuredClone(GROUPS)), view) as unknown as ViewModel<never>;
  const el = document.createElement('div');
  document.body.append(el);
  mounted.push(el);
  renderLayout(el, model as never);
  const row = (id: string) => [...el.querySelectorAll('[data-id]')].find((n) => n.getAttribute('data-id') === id) as HTMLElement | undefined;
  return {
    el,
    model,
    rows: () =>
      [...el.querySelectorAll('[data-id]')].map((n) => ({
        id: n.getAttribute('data-id')!,
        label: n.querySelector('[data-title]')!.textContent ?? '',
        chips: texts(n, '[data-chip]'),
        selected: (n.querySelector('input[data-row-select]') as HTMLInputElement).checked,
      })),
    scopeIds: () => model.scopes().map((s) => s.id),
    goTo: (scope) => void model.dispatch('set-scope', { group: scope }),
    select: (ids) => {
      const want = new Set(ids);
      // each click redraws: find the row's checkbox afresh every time
      for (const id of [...el.querySelectorAll('[data-id]')].map((r) => r.getAttribute('data-id')!)) {
        const box = row(id)!.querySelector('input[data-row-select]') as HTMLInputElement;
        if (box.checked !== want.has(id)) click(box);
      }
    },
    // the button only shows when the list holds more than it draws (#76); otherwise the gesture is Mod+A
    selectAllMatching: () => {
      const b = el.querySelector('[data-select-all]');
      if (b) click(b);
      else el.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }));
    },
    header: () => {
      const h = el.querySelector('input[data-select-header]') as HTMLInputElement;
      return h.indeterminate ? 'some' : h.checked ? 'all' : 'none';
    },
    liveText: () => el.querySelector('[data-live]')!.textContent ?? '',
    inspectedIds: () => model.inspected().map((r) => r.id),
    tagState: (g) => model.tagging().find((t) => t.group === g)!.state,
    tagDelta: (g) => model.tagging().find((t) => t.group === g)!.delta,
    toggleTag: (g) => void model.dispatch('toggle-tag', { group: g }),
    tagNew: (name) => void model.dispatch('tag-new', { name }),
    createItem: (title) => {
      (el.querySelector('input[data-new-title]') as HTMLInputElement).value = title;
      click(el.querySelector('button[data-command="create-item"]'));
    },
    removeFromScope: () => click(el.querySelector('button[data-command="remove-from-scope"]')),
    deleteSelected: () => click(el.querySelector('button[data-command="delete"]')),
    undo: () => click(el.querySelector('button[data-command="revert"]')),
    messages: () => texts(el, '[data-messages] [data-message]'),
    // the layout has buttons for the argument-less commands; the others (a group, a tag, text) are the shell's, read from the model
    enabledCommands: () => [
      ...[...el.querySelectorAll('button[data-command]')].filter((b) => !(b as HTMLButtonElement).disabled).map((b) => b.getAttribute('data-command')!),
      ...model.commands().filter((c) => c.enabled && (!LAYOUT_COMMANDS.includes(c.id as never) || (c.id === 'select-all' && !el.querySelector('[data-select-all]')))).map((c) => c.id), // select-all without its button is Mod+A
    ],
    disabledReason: (c) => {
      const b = el.querySelector(`button[data-command="${c}"]`) as HTMLButtonElement | null;
      if (b) return b.disabled ? b.title || undefined : undefined;
      return model.commands().find((x) => x.id === c)?.reason;
    },
    isDestructive: (c) => el.querySelector(`button[data-command="${c}"]`)?.getAttribute('data-destructive') === 'true',
    setFilter: (text) => void model.dispatch('set-filter', { text }),
    roundTrip: () => {
      const back = viewFromLink(viewToLink(model.toSavedView('v'), 'https://example.org/app').url);
      model.applySavedView(back!);
      return { scope: model.state().scope.kind === 'group' ? (model.state().scope as { group: string }).group : model.state().scope.kind === 'unfiled' ? '(unfiled)' : '(all)', filter: model.state().filterText };
    },
    currentScope: () => (model.state().scope.kind === 'group' ? (model.state().scope as { group: string }).group : model.state().scope.kind === 'unfiled' ? '(unfiled)' : '(all)'),
  };
}

// The layout draws and reports; the inspector, the tag widgets and the navigator are the shell's (slice S4).
// Until then the driver runs those gestures (tagging, scope, filter, inspector) through the model's
// commands and reads their effect from the DOM: M3 (inspector), M4, M5 and M9 therefore say nothing about
// widgets, and the shell's own contract run (S4) is where they are met by real controls.
for (const layout of ['table', 'list', 'cards', 'board', 'timeline', 'calendar'] as const) {
  describeViewContract(`layout DOM, ${layout}`, () => layoutDriver(layout));
}

describe('the layout DOM itself', () => {
  it('draws the right element for each layout, labelled for assistive tech', () => {
    expect(layoutDriver('table').el.querySelector('table[data-layout-table]')).not.toBeNull();
    expect(layoutDriver('list').el.querySelector('ul[data-layout-list]')).not.toBeNull();
    expect(layoutDriver('cards').el.querySelector('ul[data-layout-cards]')).not.toBeNull();
    const live = layoutDriver('table').el.querySelector('[data-live]')!;
    expect(live.getAttribute('role')).toBe('status');
    expect(live.getAttribute('aria-live')).toBe('polite');
  });

  it('puts labels in as text, never as markup', () => {
    const d = layoutDriver('table');
    expect(d.el.querySelector('img')).toBeNull();
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it('shows at most three chips and +N for the rest, with the rest in a title', () => {
    const port = memoryPort([{ id: 'm', title: 'Many', groups: ['x', 'y', 'todo', 'done'] }], structuredClone(GROUPS), { exclusiveFamilies: [] });
    const model = createViewModel(port, lensOf('three-pane'));
    const el = document.createElement('div');
    renderLayout(el, model);
    expect(texts(el, '[data-chip]')).toEqual(['Baking', 'Quick', 'To do']);
    const more = el.querySelector('[data-chips-more]')!;
    expect(more.textContent).toBe('+1');
    expect(more.getAttribute('title')).toBe('Done');
  });

  it('the header checkbox is indeterminate for some, and clicking it selects all then none', () => {
    const d = layoutDriver('table');
    d.select(['a']);
    const header = () => d.el.querySelector('input[data-select-header]') as HTMLInputElement; // redrawn after each click
    expect(header().indeterminate).toBe(true);
    click(header());
    expect(d.header()).toBe('all');
    click(header());
    expect(d.header()).toBe('none');
  });

  it('arrow keys move between rows, Mod+A selects all matching, Escape clears', () => {
    const d = layoutDriver('table');
    const boxes = () => [...d.el.querySelectorAll('input[data-row-select]')] as HTMLInputElement[];
    boxes()[0]!.focus();
    boxes()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(boxes()[1]);
    boxes()[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(document.activeElement).toBe(boxes()[boxes().length - 1]);
    boxes()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }));
    expect(d.liveText()).toMatch(/All 4 matching items selected/);
    boxes()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(d.header()).toBe('none');
  });

  it('keeps focus on the control that was used when the list redraws', () => {
    const d = layoutDriver('list');
    const box = d.el.querySelector('[data-id="b"] input[data-row-select]') as HTMLInputElement;
    box.focus();
    click(box);
    expect((document.activeElement as HTMLElement).closest('[data-id]')?.getAttribute('data-id')).toBe('b');
  });

  it('a disabled command says why, and a destructive one is marked', () => {
    const d = layoutDriver('table');
    const del = d.el.querySelector('button[data-command="delete"]') as HTMLButtonElement;
    expect(del.disabled).toBe(true);
    expect(del.title).toMatch(/select items/);
    expect(del.getAttribute('data-destructive')).toBe('true');
  });

  it('follows the model: a change made elsewhere redraws, and destroy stops it', () => {
    const port = memoryPort(structuredClone(ITEMS), structuredClone(GROUPS));
    const model = createViewModel(port, lensOf('three-pane'));
    const el = document.createElement('div');
    const handle = renderLayout(el, model);
    model.dispatch('set-filter', { text: 'banana' });
    expect(texts(el, '[data-title]')).toEqual(['Banana bread']);
    handle.destroy();
    model.dispatch('set-filter', { text: '' });
    expect(el.children).toHaveLength(0);
  });

  it('an empty list says so, and an unknown layout draws as a list', () => {
    const model = createViewModel(memoryPort([], structuredClone(GROUPS)), lensOf('three-pane'));
    const el = document.createElement('div');
    renderLayout(el, model);
    expect(el.textContent).toMatch(/nothing/i);
    const odd = createViewModel(memoryPort(structuredClone(ITEMS), structuredClone(GROUPS)), { ...lensOf('three-pane'), layout: { kind: 'hologram' } as never });
    const e2 = document.createElement('div');
    renderLayout(e2, odd);
    expect(e2.querySelector('ul[data-layout-list]')).not.toBeNull();
  });
});
