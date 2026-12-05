// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { DEFAULT_VIEWS, createViewModel, renderLayout, type ViewConfig } from '../src/views/index.js';
import { GROUPS, memoryPort } from './support/memory-port.js';

// A view of thousands of items draws a page of rows and a "Show more" button (i2mint/polytag#3).

const caps = { roles: {}, families: [{ name: 'status', exclusive: true }], maxGroupsPerItem: null };
const lensOf = (layout: 'table' | 'list' | 'cards'): ViewConfig => ({ ...(DEFAULT_VIEWS.find((v) => v.id === 'three-pane')!.config(caps) as ViewConfig), layout: { kind: layout } as never });
const items = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `i${i}`, title: `Item ${i}`, groups: [] as string[] }));
const mount = (n: number, layout: 'table' | 'list' | 'cards', maxRows: number) => {
  const model = createViewModel(memoryPort(items(n), structuredClone(GROUPS)), lensOf(layout));
  const el = document.createElement('div');
  document.body.append(el);
  renderLayout(el, model, { maxRows });
  return { model, el };
};
const rowCount = (el: Element) => el.querySelectorAll('[data-content] [data-id]').length;

describe.each(['table', 'list', 'cards'] as const)('the %s layout draws a page of rows', (layout) => {
  it('shows the cap, says how many there are, and "Show more" draws the next page with the focus on its first row', () => {
    const { el } = mount(25, layout, 10);
    expect(rowCount(el)).toBe(10);
    expect(el.querySelector('[data-rows-shown]')!.textContent).toBe('Showing 10 of 25');
    const more = el.querySelector<HTMLButtonElement>('button[data-show-more]')!;
    expect(more.textContent).toBe('Show 10 more');
    more.click();
    expect(rowCount(el)).toBe(20);
    expect((document.activeElement as HTMLElement).getAttribute('data-row-select')).toBe('i10');
    el.querySelector<HTMLButtonElement>('button[data-show-more]')!.click();
    expect(rowCount(el)).toBe(25);
    expect(el.querySelector('[data-show-more]')).toBeNull();
    expect(el.querySelector('[data-rows-shown]')).toBeNull();
  });

  it('selection and select-all matching act on every item, shown or not', () => {
    const { el, model } = mount(25, layout, 10);
    expect(el.querySelector('button[data-select-all]')!.textContent).toBe('Select all matching (25)');
    (el.querySelector('button[data-select-all]') as HTMLElement).click();
    expect(model.selection().count).toBe(25);
    expect(el.querySelectorAll('[data-content] [data-selected]').length).toBe(10);
  });

  it('a list that fits has no button', () => {
    const { el } = mount(10, layout, 10);
    expect(rowCount(el)).toBe(10);
    expect(el.querySelector('[data-show-more]')).toBeNull();
  });
});

it('the default page is 500 rows', () => {
  const model = createViewModel(memoryPort(items(600), structuredClone(GROUPS)), lensOf('list'));
  const el = document.createElement('div');
  document.body.append(el);
  renderLayout(el, model);
  expect(rowCount(el)).toBe(500);
});
