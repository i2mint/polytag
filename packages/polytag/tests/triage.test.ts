// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { DEFAULT_VIEWS, createViewModel, renderLayout, type ViewConfig } from '../src/views/index.js';
import { GROUPS, ITEMS, type Item, memoryPort } from './support/memory-port.js';

const caps = { roles: {}, families: [], maxGroupsPerItem: 0 as number | null };
const triageLens: ViewConfig = DEFAULT_VIEWS.find((v) => v.id === 'triage')!.config({ ...caps, maxGroupsPerItem: null });
const UNFILED_ITEMS: Item[] = [
  { id: 'u1', title: 'First', groups: [] },
  { id: 'u2', title: 'Second', groups: [] },
  { id: 'u3', title: '<img src=x> Third', groups: [] },
  { id: 'f1', title: 'Filed', groups: ['x'] },
];
const make = (items: Item[] = structuredClone(UNFILED_ITEMS)) => {
  const port = memoryPort(items, structuredClone(GROUPS));
  const model = createViewModel(port, triageLens);
  return { port, model };
};

describe('the triage queue: what is in no group, one at a time', () => {
  it('the queue is the unfiled items in order; the first is current; filed items are not in it', () => {
    const { model } = make();
    const t = model.triage();
    expect(t.queue.map((r) => r.id)).toEqual(['u1', 'u2', 'u3']);
    expect(t.current?.id).toBe('u1');
    expect(t).toMatchObject({ remaining: 3, done: 0 });
  });

  it('assigning a tag files the current item, the next becomes current, and the progress moves', () => {
    const { model, port } = make();
    const r = model.dispatch('triage-assign', { group: 'x' });
    expect(r.ok).toBe(true);
    expect(port.list().find((i) => i.id === 'u1')!.groups).toEqual(['x']);
    expect(model.triage().current?.id).toBe('u2');
    expect(model.triage()).toMatchObject({ remaining: 2, done: 1 });
  });

  it('skip sends the current item to the back of the queue, and is a no-op with one left', () => {
    const { model } = make();
    model.dispatch('triage-skip');
    expect(model.triage().queue.map((r) => r.id)).toEqual(['u2', 'u3', 'u1']);
    model.dispatch('triage-assign', { group: 'x' });
    model.dispatch('triage-assign', { group: 'x' });
    expect(model.commands().find((c) => c.id === 'triage-skip')!.enabled).toBe(false);
  });

  it('undo brings the item back to the front of the queue and takes the count back', () => {
    const { model } = make();
    model.dispatch('triage-assign', { group: 'y' });
    expect(model.dispatch('revert').ok).toBe(true);
    expect(model.triage().current?.id).toBe('u1');
    expect(model.triage().done).toBe(0);
  });

  it('a refused assignment leaves the item current and says why; a computed group cannot be assigned', () => {
    const { model } = make([{ id: 'u', title: 'U', groups: [] }]);
    const r = model.dispatch('triage-assign', { group: 'recent' });
    expect(r.ok).toBe(false);
    expect(model.triage().current?.id).toBe('u');
    expect(model.dispatch('triage-assign', { group: 'nope' }).ok).toBe(false);
  });

  it('with nothing left the commands say so, and an empty queue has no current item', () => {
    const { model } = make([{ id: 'f', title: 'F', groups: ['x'] }]);
    expect(model.triage().current).toBeUndefined();
    const cmd = model.commands().find((c) => c.id === 'triage-assign')!;
    expect(cmd.enabled).toBe(false);
    expect(cmd.reason).toMatch(/nothing to triage/);
  });

  it('the commands exist only on a triage lens', () => {
    const model = createViewModel(memoryPort(structuredClone(ITEMS), structuredClone(GROUPS)), DEFAULT_VIEWS.find((v) => v.id === 'three-pane')!.config({ ...caps, maxGroupsPerItem: null }));
    expect(model.commands().find((c) => c.id === 'triage-assign')!.reason).toMatch(/triage/);
  });

  it('the filter narrows the queue; the scope does not hide unfiled items from it', () => {
    const { model } = make();
    model.dispatch('set-filter', { text: 'second' });
    expect(model.triage().queue.map((r) => r.id)).toEqual(['u2']);
  });
});

describe('the triage DOM', () => {
  const mount = (items?: Item[]) => {
    const { model, port } = make(items);
    const el = document.createElement('div');
    document.body.append(el);
    renderLayout(el, model);
    return { el, model, port };
  };
  const $ = (el: Element, s: string) => el.querySelector(s) as HTMLElement;

  it('shows the current item, a button per tag with its number, a skip button and the progress', () => {
    const { el } = mount();
    expect($(el, '[data-triage-current]').getAttribute('data-id')).toBe('u1');
    const tags = [...el.querySelectorAll('button[data-triage-assign]')].map((b) => b.getAttribute('data-triage-assign'));
    expect(tags).toEqual(['x', 'y', 'todo', 'done']); // not the computed group
    expect($(el, '[data-triage-assign="x"]').textContent).toMatch(/^1 /);
    expect($(el, '[data-triage-progress]').textContent).toMatch(/0 done, 3 left/);
    expect($(el, 'button[data-triage-skip]')).not.toBeNull();
  });

  it('clicking a tag files the item and shows the next; digits and keys do the same', () => {
    const { el, port } = mount();
    ($(el, '[data-triage-assign="y"]') as HTMLButtonElement).click();
    expect(port.list().find((i) => i.id === 'u1')!.groups).toEqual(['y']);
    expect($(el, '[data-triage-current]').getAttribute('data-id')).toBe('u2');
    $(el, '[data-triage-current]').dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }));
    expect(port.list().find((i) => i.id === 'u2')!.groups).toEqual(['x']);
    $(el, '[data-triage-current]').dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true }));
    expect($(el, '[data-triage-current]').getAttribute('data-id')).toBe('u3');
  });

  it('keys are ignored in a text field; an empty queue says everything is filed; labels are text', () => {
    const { el, port } = mount();
    expect(el.querySelector('img')).toBeNull();
    const input = document.createElement('input');
    el.append(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }));
    expect(port.list().filter((i) => i.groups.length === 0)).toHaveLength(3);
    const done = mount([{ id: 'f', title: 'F', groups: ['x'] }]);
    expect(done.el.textContent).toMatch(/all filed|nothing left/i);
  });

  it('keeps focus on a control after a redraw', () => {
    const { el } = mount();
    const skip = $(el, 'button[data-triage-skip]') as HTMLButtonElement;
    skip.focus();
    skip.click();
    expect((document.activeElement as HTMLElement | null)?.hasAttribute('data-triage-skip')).toBe(true);
  });
});
