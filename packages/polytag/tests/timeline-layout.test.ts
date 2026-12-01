// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { DEFAULT_VIEWS, createViewModel, renderLayout, type ViewConfig } from '../src/views/index.js';
import { GROUPS, type Item, memoryPort } from './support/memory-port.js';

type Dated = Item & { when?: string; until?: string };
const caps = { roles: { start: 'when' }, maxGroupsPerItem: null as number | null };
const lens: ViewConfig = { ...DEFAULT_VIEWS.find((v) => v.id === 'timeline')!.config(caps), layout: { kind: 'timeline', startField: 'when', endField: 'until' } };
const DATA: Dated[] = [
  { id: 'a', title: 'Old', groups: ['x'], when: '2019-05-03' },
  { id: 'b', title: 'Approx', groups: ['y'], when: 'around 2021' },
  { id: 'c', title: 'After', groups: [], when: 'after a' },
  { id: 'd', title: 'No date', groups: [] },
  { id: 'e', title: '<img src=x> Span', groups: ['x'], when: '2020', until: '2022' },
];
const mount = (items: Dated[] = structuredClone(DATA)) => {
  const model = createViewModel(memoryPort(items as Item[], structuredClone(GROUPS)), lens);
  const el = document.createElement('div');
  document.body.append(el);
  renderLayout(el, model as never);
  return { el, model };
};
const ids = (el: Element) => [...el.querySelectorAll('[data-id]')].map((n) => n.getAttribute('data-id'));
const $ = (el: Element, s: string) => el.querySelector(s) as HTMLElement;

describe('the timeline layout of a view model: dated items, newest first, undated apart', () => {
  it('lists placed items newest first under their years, and the undated ones in their own section', () => {
    const { el } = mount();
    expect(ids($(el, '[data-timeline="placed"]'))).toEqual(['b', 'e', 'c', 'a']);
    expect(ids($(el, '[data-bucket="undated"]'))).toEqual(['d']);
    expect([...el.querySelectorAll('details[data-year]')].map((d) => d.getAttribute('data-year'))).toEqual(['2021', '2020', '2019']);
  });

  it('shows each time as text, marks the approximate ones, shows a span with a dash', () => {
    const { el } = mount();
    expect($(el, '[data-id="b"]').getAttribute('data-approximate')).toBe('true');
    expect($(el, '[data-id="b"] time').textContent).toBe('c. 2021');
    expect($(el, '[data-id="e"] time').textContent).toBe('2020–2022');
    expect($(el, '[data-id="c"] time').textContent).toBe('after a');
    expect($(el, '[data-id="a"] time').getAttribute('datetime')).toBe('2019-05-03');
  });

  it('keeps selection, chips and labels as in the other layouts; labels are text', () => {
    const { el, model } = mount();
    ($(el, '[data-id="a"] input[data-row-select]') as HTMLInputElement).click();
    expect(model.selection().ids).toEqual(['a']);
    expect([...el.querySelectorAll('[data-id="a"] [data-chip]')].map((n) => n.textContent)).toEqual(['Baking']);
    expect(el.querySelector('img')).toBeNull();
    expect($(el, '[data-id="e"] [data-title]').textContent).toContain('<img');
  });

  it('a collapsed year stays collapsed across a redraw, and an empty collection says so', () => {
    const { el, model } = mount();
    ($(el, 'details[data-year="2019"]') as HTMLDetailsElement).open = false;
    model.dispatch('select', { ids: ['b'] });
    expect(($(el, 'details[data-year="2019"]') as HTMLDetailsElement).open).toBe(false);
    const none = mount([]);
    expect(none.el.textContent).toMatch(/nothing/i);
  });

  it('an unreadable date goes to the undated section, with the reason as its title', () => {
    const { el } = mount([{ id: 'z', title: 'Z', groups: [], when: 'sometime' }]);
    expect($(el, '[data-bucket="undated"] [data-id="z"]').getAttribute('title')).toMatch(/unparseable/);
  });

  it('a filter and a scope narrow the timeline like any other layout', () => {
    const { el, model } = mount();
    model.dispatch('set-filter', { text: 'approx' });
    expect(ids(el)).toEqual(['b']);
    model.dispatch('set-filter', { text: '' });
    model.dispatch('set-scope', { group: 'x' });
    expect(ids(el).sort()).toEqual(['a', 'e']);
  });
});
