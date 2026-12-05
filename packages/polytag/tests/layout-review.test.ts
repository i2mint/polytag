// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { DEFAULT_VIEWS, createViewModel, renderLayout, type ViewConfig } from '../src/views/index.js';
import { GROUPS, ITEMS, memoryPort } from './support/memory-port.js';

// Findings of the independent review of the layout DOM (i2mint/polytag#3, S2).

const caps = { roles: {}, families: [{ name: 'status', exclusive: true }], maxGroupsPerItem: null };
const lens = DEFAULT_VIEWS.find((v) => v.id === 'three-pane')!.config(caps) as ViewConfig;
const mount = (items = structuredClone(ITEMS), groups = structuredClone(GROUPS), view: ViewConfig = lens) => {
  const port = memoryPort(items, groups);
  const model = createViewModel(port, view);
  const el = document.createElement('div');
  document.body.append(el);
  renderLayout(el, model);
  return { port, model, el };
};
const $ = (el: Element, s: string) => el.querySelector(s) as HTMLElement;
const box = (el: Element, id: string) => [...el.querySelectorAll<HTMLInputElement>('input[data-row-select]')].find((n) => n.getAttribute('data-row-select') === id)!;
const key = (target: Element, init: KeyboardEventInit) => {
  const ev = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(ev);
  return ev;
};

describe('regions and focus', () => {
  it('the live and message regions persist across a redraw, so a screen reader hears changes', () => {
    const { el, model } = mount();
    const live = $(el, '[data-live]');
    const msgs = $(el, '[data-messages]');
    model.dispatch('select', { ids: ['a'] });
    expect($(el, '[data-live]')).toBe(live);
    expect($(el, '[data-messages]')).toBe(msgs);
    expect(live.textContent).toMatch(/1 item selected/);
  });

  it('focus stays in the layout after Delete (the button disables itself) and when the focused row goes', () => {
    const { el, model, port } = mount();
    box(el, 'a').click();
    const del = $(el, 'button[data-command="delete"]');
    del.focus();
    del.click();
    expect(el.contains(document.activeElement)).toBe(true);
    box(el, 'b').focus();
    port.deleteItems(['b']);
    model.refresh();
    expect(el.contains(document.activeElement)).toBe(true);
  });

  it('a selection change does not rebuild the rows, and only one checkbox is a tab stop', () => {
    const { el } = mount(Array.from({ length: 300 }, (_, i) => ({ id: `i${i}`, title: `Item ${i}`, groups: ['x'] })));
    const last = $(el, '[data-id="i299"]');
    box(el, 'i0').click();
    expect($(el, '[data-id="i299"]')).toBe(last);
    expect([...el.querySelectorAll<HTMLInputElement>('input[data-row-select]')].filter((b) => b.tabIndex === 0)).toHaveLength(1);
  });
});

describe('keys', () => {
  it('Ctrl+A and Escape in the title box belong to the text field', () => {
    const { el, model } = mount();
    const input = $(el, 'input[data-new-title]');
    expect(key(input, { key: 'a', ctrlKey: true }).defaultPrevented).toBe(false);
    expect(model.selection().mode).toBe('ids');
    box(el, 'a').click();
    key(input, { key: 'Escape' });
    expect(model.selection().count).toBe(1);
    key(box(el, 'a'), { key: 'Escape', isComposing: true });
    expect(model.selection().count).toBe(1);
  });

  it('a key with nothing to do is silent; a key event without a key does not throw; Mod+Z undoes', () => {
    const { el, model } = mount();
    key(box(el, 'a'), { key: 'Escape' });
    expect(model.state().messages).toEqual([]);
    const errs: unknown[] = [];
    const h = (e: ErrorEvent) => { errs.push(e.error); e.preventDefault(); };
    window.addEventListener('error', h);
    const ev = new Event('keydown', { bubbles: true });
    Object.defineProperty(ev, 'ctrlKey', { value: true });
    el.dispatchEvent(ev);
    window.removeEventListener('error', h);
    expect(errs).toEqual([]);
    box(el, 'c').click();
    model.dispatch('toggle-tag', { group: 'x' });
    key(box(el, 'c'), { key: 'z', ctrlKey: true });
    expect(model.items().find((r) => r.id === 'c')!.chips).toEqual([]);
  });
});

describe('the new-item box', () => {
  it('is empty after a create, and keeps the text when the create fails', () => {
    const { el, port } = mount();
    ($(el, 'input[data-new-title]') as HTMLInputElement).value = 'Eclair';
    $(el, 'button[data-command="create-item"]').click();
    expect(($(el, 'input[data-new-title]') as HTMLInputElement).value).toBe('');
    port.createItem = () => ({ ok: false, succeeded: [], failed: [{ id: '', code: 'error', message: 'offline' }] });
    ($(el, 'input[data-new-title]') as HTMLInputElement).value = 'Tart';
    $(el, 'button[data-command="create-item"]').click();
    expect(($(el, 'input[data-new-title]') as HTMLInputElement).value).toBe('Tart');
  });

  it('the record the layout creates is the caller\'s to shape', () => {
    const port = memoryPort(structuredClone(ITEMS), structuredClone(GROUPS));
    const model = createViewModel(port, lens);
    const el = document.createElement('div');
    renderLayout(el, model, { newRecord: (title) => ({ title: title.toUpperCase() }) });
    (el.querySelector('input[data-new-title]') as HTMLInputElement).value = 'tart';
    (el.querySelector('button[data-command="create-item"]') as HTMLElement).click();
    expect(port.list().some((i) => i.title === 'TART')).toBe(true);
  });
});

describe('text only', () => {
  it('chip labels and messages (with their fix) are text', () => {
    const { el, model } = mount([{ id: 'e', title: 'E', groups: ['evil', 'todo'] }], [...structuredClone(GROUPS), { id: 'evil', label: '<img src=x>' }]);
    expect([...el.querySelectorAll('[data-chip]')].map((n) => n.textContent)).toContain('<img src=x>');
    box(el, 'e').click();
    model.dispatch('tag', { group: 'done' });
    expect(el.querySelector('img')).toBeNull();
    expect(texts(el)).toContain('only one status');
  });
});
const texts = (el: Element) => [...el.querySelectorAll('[data-message]')].map((n) => n.textContent).join(' ');

describe('lifecycle', () => {
  it('a second renderLayout on one element replaces the first, not doubles every click', () => {
    const { el, model } = mount();
    renderLayout(el, model);
    box(el, 'a').click();
    expect(model.selection().ids).toEqual(['a']);
  });

  it('a first draw that throws leaves nothing subscribed or listening', () => {
    const port = memoryPort(structuredClone(ITEMS), structuredClone(GROUPS));
    let boom = true;
    const label = port.labelOf!;
    port.labelOf = (r) => { if (boom) throw new Error('bad'); return label(r); };
    const model = createViewModel(port, lens);
    const el = document.createElement('div');
    expect(() => renderLayout(el, model)).toThrow();
    boom = false;
    model.refresh();
    expect(el.children).toHaveLength(0);
  });

  it('a renderer that throws does not swallow the result of a write', () => {
    const { model, port } = mount();
    model.dispatch('select', { ids: ['c'] });
    const label = port.labelOf!;
    port.labelOf = () => { throw new Error('bad'); };
    let r;
    try {
      r = model.dispatch('toggle-tag', { group: 'x' });
    } finally {
      port.labelOf = label;
    }
    expect(r?.inverse).toBeDefined();
  });
});

describe('the header checkbox and the list rows', () => {
  it('the header acts on the shown rows only, and leaves hidden selected items alone', () => {
    const { el, model } = mount();
    model.dispatch('select', { ids: ['a', 'b'] });
    model.dispatch('set-filter', { text: 'apple' });
    $(el, 'input[data-select-header]').click();
    expect(model.selection().ids).toContain('b');
  });

  it('list rows carry no aria-selected without a role that allows it; the table claims no grid', () => {
    const m = createViewModel(memoryPort(structuredClone(ITEMS), structuredClone(GROUPS)), { ...lens, layout: { kind: 'list' } } as ViewConfig);
    const el = document.createElement('div');
    renderLayout(el, m);
    m.dispatch('select', { ids: ['a'] });
    expect($(el, 'li[data-id="a"]').getAttribute('aria-selected')).toBeNull();
    const t = mount();
    expect(t.el.querySelector('[role="grid"]')).toBeNull();
    expect(($(t.el, 'input[data-select-header]') as HTMLInputElement).hasAttribute('aria-checked')).toBe(false);
  });
});

describe('the model: undo is a capability, not a free-for-all', () => {
  it('revert refuses an inverse the model never issued', () => {
    const { model } = mount();
    const r = model.dispatch('revert', { inverse: { items: [{ id: 'evil', title: 'pwned', groups: [] }], groups: [] } });
    expect(r.ok).toBe(false);
    expect(model.items().map((x) => x.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(model.dispatch('revert', { inverse: null }).ok).toBe(false);
  });

  it('a failed Undo can be tried again; an external change drops the one-level undo', () => {
    const { model, port } = mount();
    model.dispatch('select', { ids: ['c'] });
    model.dispatch('toggle-tag', { group: 'x' });
    const rv = port.revert;
    port.revert = () => { throw new Error('offline'); };
    model.dispatch('revert');
    port.revert = rv;
    expect(model.commands().find((c) => c.id === 'revert')!.enabled).toBe(true);
    port.createItem({ title: 'Elsewhere' } as never, { groups: [] });
    model.refresh();
    expect(model.commands().find((c) => c.id === 'revert')!.enabled).toBe(false);
  });
});

describe('the selection bar (i2mint/polytag#63)', () => {
  it('Clear selection, Remove and Delete sit in their own bar, shown only while something is selected', () => {
    const { el } = mount();
    const bar = $(el, '[data-selection-bar]');
    expect(bar.hidden).toBe(true);
    expect([...$(el, '[data-commands]').querySelectorAll('[data-command]')].map((b) => b.getAttribute('data-command'))).not.toContain('delete');
    expect($(el, 'input[data-new-title]').hidden).toBe(false);
    box(el, 'a').click();
    expect(bar.hidden).toBe(false);
    // in the toolbar row, in place of the new-item box: the rows below do not move
    expect(bar.parentElement).toBe($(el, '[data-toolbar]'));
    expect($(el, 'input[data-new-title]').hidden).toBe(true);
    expect($(el, 'button[data-command="create-item"]').hidden).toBe(true);
    // in All items, Remove from the group can never apply: not listed
    expect([...bar.querySelectorAll('[data-command]')].map((b) => b.getAttribute('data-command'))).toEqual(['clear-selection', 'delete']);
    expect($(el, 'button[data-command="delete"]').textContent).toBe('Delete 1 item');
    $(el, 'button[data-command="clear-selection"]').click();
    expect(bar.hidden).toBe(true);
    expect($(el, 'input[data-new-title]').hidden).toBe(false);
    expect($(el, 'button[data-command="create-item"]').hidden).toBe(false);
  });

  it('when the bar goes with the selection, the focus goes to the items, not to the page', () => {
    const { el } = mount();
    box(el, 'a').click();
    const clear = $(el, 'button[data-command="clear-selection"]');
    clear.focus();
    clear.click();
    expect($(el, '[data-selection-bar]').hidden).toBe(true);
    expect((document.activeElement as HTMLElement).matches('input[data-row-select]')).toBe(true);
  });

  it('inside a group the bar has Remove from it too', () => {
    const { el, model } = mount();
    const g = model.groups()[0]!.id;
    model.dispatch('set-scope', { scope: { kind: 'group', group: g } });
    box(el, el.querySelector('input[data-row-select]')!.getAttribute('data-row-select')!).click();
    expect([...$(el, '[data-selection-bar]').querySelectorAll('[data-command]')].map((b) => b.getAttribute('data-command'))).toEqual(['clear-selection', 'remove-from-scope', 'delete']);
  });

  it('a smart group has no Remove in the bar: nothing is in it by hand', () => {
    const port = memoryPort(structuredClone(ITEMS), structuredClone(GROUPS), { smartMembers: { recent: ['a'] } });
    const model = createViewModel(port, lens);
    const el = document.createElement('div');
    document.body.append(el);
    renderLayout(el, model);
    model.dispatch('set-scope', { scope: { kind: 'group', group: 'recent' } });
    box(el, 'a').click();
    expect($(el, '[data-selection-bar]').hidden).toBe(false);
    expect([...$(el, '[data-selection-bar]').querySelectorAll('[data-command]')].map((b) => b.getAttribute('data-command'))).toEqual(['clear-selection', 'delete']);
  });
});


describe('what the playground design review of #63 found (#76, #77, #78)', () => {
  const many = Array.from({ length: 600 }, (_, i) => ({ id: `i${i}`, title: `Item ${i}`, groups: ['x'] }));

  it('#78: each row box sits in a label that carries the touch target, and a press on the label toggles it', () => {
    const { el } = mount();
    const cell = box(el, 'a').closest('label[data-row-box]') as HTMLElement;
    expect(cell).not.toBeNull();
    cell.click();
    expect(box(el, 'a').checked).toBe(true);
  });

  it('#78: a disabled command says why as text, not only as a title', () => {
    const { el } = mount();
    expect($(el, '[data-reasons]').textContent).toMatch(/Undo: nothing to undo/);
  });

  it('#76: Select all matching shows only when the list holds more than it draws; the header box and the count are one line apart from the create row', () => {
    const small = mount();
    expect(small.el.querySelector('[data-select-all]')).toBeNull();
    expect($(small.el, '[data-list-head] [data-select-header]')).not.toBeNull();
    expect($(small.el, '[data-count]').textContent).toBe('4 items');
    const big = mount(many);
    expect($(big.el, '[data-select-all]').textContent).toBe('Select all matching (600)');
    $(big.el, '[data-select-all]').click();
    expect($(big.el, '[data-live]').textContent).toMatch(/All 600 matching items selected/);
  });

  it('#76: Mod+A still selects all when the button is not drawn', () => {
    const { el, model } = mount();
    key(el, { key: 'a', ctrlKey: true });
    expect(model.selection().mode).toBe('query');
  });

  describe('#77: Delete asks first when selected items are hidden', () => {
    const hidden = () => {
      const m = mount();
      m.model.dispatch('select', { ids: ['a', 'b'] });
      m.model.dispatch('set-filter', { text: m.port.list().find((i) => i.id === 'a')!.title });
      return m;
    };
    it('the command carries the question, and a headless dispatch without confirmed is refused', async () => {
      const { model, port } = hidden();
      const hiddenN = model.selection().hiddenSelectedCount;
      expect(hiddenN).toBeGreaterThan(0);
      const del = model.commands().find((c) => c.id === 'delete')!;
      expect(del.confirm).toMatch(new RegExp(`Delete 2 items\\? ${hiddenN} (is|are) not shown`));
      const before = port.list().length;
      expect(await model.dispatch('delete')).toMatchObject({ ok: false });
      expect(port.list()).toHaveLength(before);
      expect(await model.dispatch('delete', { confirmed: true })).toMatchObject({ ok: true });
      expect(port.list()).toHaveLength(before - 2);
    });
    it('the DOM asks, Cancel keeps everything, Delete goes ahead', () => {
      const { el, port } = hidden();
      const before = port.list().length;
      $(el, 'button[data-command="delete"]').click();
      expect($(el, '[data-confirm]').hidden).toBe(false);
      expect($(el, '[data-confirm-text]').textContent).toMatch(/not shown/);
      expect(port.list()).toHaveLength(before);
      expect($(el, '[data-selection-bar]').inert).toBe(true);
      $(el, 'button[data-confirm-no]').click();
      expect($(el, '[data-confirm]').hidden).toBe(true);
      expect($(el, '[data-selection-bar]').inert).toBe(false);
      expect(port.list()).toHaveLength(before);
      $(el, 'button[data-command="delete"]').click();
      $(el, 'button[data-confirm-yes]').click();
      expect(port.list()).toHaveLength(before - 2);
    });
    it('the question follows the selection: a yes to a stale question deletes nothing, and the dialog shows the new one', async () => {
      const { el, model, port } = hidden();
      $(el, 'button[data-command="delete"]').click();
      const before = $(el, '[data-confirm-text]').textContent;
      model.dispatch('select', { ids: ['a'], how: 'toggle' }); // untick the visible row
      expect($(el, '[data-confirm-text]').textContent).not.toBe(before);
      expect(await model.dispatch('delete', { confirmed: before })).toMatchObject({ ok: false });
      expect(port.list().some((i) => i.id === 'b')).toBe(true);
    });
    it('the focus stays in the layout after the answer, and the reasons line lists only the buttons that show', () => {
      const { el, port } = hidden();
      $(el, 'button[data-command="delete"]').click();
      $(el, 'button[data-confirm-yes]').click();
      expect(el.contains(document.activeElement)).toBe(true);
      expect(port.list().length).toBeGreaterThan(0);
      const idle = mount();
      expect($(idle.el, '[data-reasons]').textContent).not.toMatch(/Delete items|Clear selection/);
    });
    it('Escape cancels the question; with nothing hidden Delete needs no question', () => {
      const { el } = hidden();
      $(el, 'button[data-command="delete"]').click();
      key(el, { key: 'Escape' });
      expect($(el, '[data-confirm]').hidden).toBe(true);
      const plain = mount();
      plain.model.dispatch('select', { ids: ['a'] });
      expect(plain.model.commands().find((c) => c.id === 'delete')!.confirm).toBeUndefined();
      $(plain.el, 'button[data-command="delete"]').click();
      expect($(plain.el, '[data-confirm]').hidden).toBe(true);
    });
  });
});
