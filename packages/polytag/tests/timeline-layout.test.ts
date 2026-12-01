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
    expect($(el, '[data-id="c"] time').textContent).toBe('after Old');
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

  it('an unreadable date goes to the undated section, with the reason in words', () => {
    const { el } = mount([{ id: 'z', title: 'Z', groups: [], when: 'sometime' }]);
    expect($(el, '[data-bucket="undated"] [data-id="z"]').textContent).toMatch(/unreadable date/);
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

// ---- findings of the independent review

const one = (items: object[]) => mount(items as Dated[]);

describe('the timeline layout, review fixes', () => {
  it('a filter that hides the reference does not move a relative item (relations are placed over the whole collection)', () => {
    const { el, model } = one([{ id: 'a', title: 'Wedding', groups: [], when: '2019-06-01' }, { id: 'c', title: 'Honeymoon', groups: [], when: 'after a' }]);
    model.dispatch('set-filter', { text: 'honey' });
    expect(el.querySelector('details[data-year="2019"] [data-id="c"]')).not.toBeNull();
  });

  it('a relative time names its reference by label', () => {
    const { el } = one([{ id: 'k3f9-uuid', title: 'Wedding', groups: [], when: '2019' }, { id: 'b', title: 'B', groups: [], when: 'after k3f9-uuid' }]);
    expect($(el, '[data-id="b"] time').textContent).toContain('Wedding');
    expect($(el, '[data-id="b"] time').textContent).not.toContain('uuid');
  });

  it('a record with an empty or a repeated id goes to the undated section; the others are still drawn', () => {
    const { el } = one([{ id: 'a', title: 'A', groups: [], when: '2021' }, { id: '', title: 'Blank', groups: [], when: '2020' }, { id: 'a', title: 'Again', groups: [], when: '2018' }]);
    expect(el.querySelector('[data-timeline="placed"] [data-id="a"]')).not.toBeNull();
    expect(el.querySelector('[data-error]')).toBeNull();
    expect($(el, '[data-bucket="undated"]').textContent).toMatch(/no id|same id/i);
  });

  it('arrow keys skip rows in a collapsed year, and the tab stop is never inside one', () => {
    const { el, model } = one([{ id: 'a', title: 'A', groups: [], when: '2021' }, { id: 'b', title: 'B', groups: [], when: '2020' }, { id: 'c', title: 'C', groups: [], when: '2019' }]);
    ($(el, 'details[data-year="2020"]') as HTMLDetailsElement).open = false;
    const a = $(el, '[data-row-select="a"]');
    a.focus();
    a.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect((document.activeElement as HTMLElement).getAttribute('data-row-select')).toBe('c');
    ($(el, 'details[data-year="2021"]') as HTMLDetailsElement).open = false;
    model.dispatch('select', { ids: ['c'] });
    const stop = $(el, 'input[data-row-select][tabindex="0"]');
    expect(stop.closest('details:not([open])')).toBeNull();
  });

  it('says in words why an item is undated, and on screen', () => {
    const { el } = one([{ id: 'a', title: 'A', groups: [], when: 'after nobody' }, { id: 'b', title: 'B', groups: [] }, { id: 'c', title: 'C', groups: [], when: 'sometime' }]);
    const text = $(el, '[data-bucket="undated"]').textContent!;
    expect(text).toMatch(/not found/i);
    expect(text).toMatch(/no date/i);
    expect(text).toMatch(/unreadable/i);
  });

  it('a BCE year heading says BC; a collapsed year says how many of its items are selected', () => {
    const bce = one([{ id: 'c', title: 'Caesar', groups: [], when: Date.UTC(2000, 0, 1) - 2044 * 365.25 * 86_400_000 }]);
    expect($(bce.el, 'details summary').textContent).toMatch(/BC/);
    const { el } = one([{ id: 'a', title: 'A', groups: [], when: '2021' }, { id: 'b', title: 'B', groups: [], when: '2020' }]);
    ($(el, 'details[data-year="2020"]') as HTMLDetailsElement).open = false;
    ($(el, 'input[data-select-header]') as HTMLInputElement).click();
    expect($(el, 'details[data-year="2020"] summary').textContent).toMatch(/1 selected/);
  });

  it('a date changed in place is redrawn; a collapsed year survives a rebuild; the year is the UTC one', () => {
    const a = one([{ id: 'a', title: 'A', groups: [], when: '2021' }]);
    ((a.model as unknown as { items(): { record: Dated }[] }).items()[0]!.record).when = '2018';
    a.model.refresh();
    expect($(a.el, '[data-id="a"] time').textContent).toBe('2018');
    const { el, model } = one([{ id: 'a', title: 'Alpha', groups: [], when: '2021' }, { id: 'b', title: 'Beta', groups: [], when: '2020' }]);
    ($(el, 'details[data-year="2020"]') as HTMLDetailsElement).open = false;
    const before = $(el, 'details[data-year="2020"]');
    model.dispatch('set-filter', { text: 'beta' });
    model.dispatch('set-filter', { text: '' });
    expect($(el, 'details[data-year="2020"]')).not.toBe(before);
    expect(($(el, 'details[data-year="2020"]') as HTMLDetailsElement).open).toBe(false);
    const late = one([{ id: 'l', title: 'L', groups: [], when: '2019-12-31T23:30:00Z' }]);
    expect(late.el.querySelector('details[data-year="2019"]')).not.toBeNull();
  });

  it('the approximate marker is hidden from assistive tech (the text says c.), and the date describes the checkbox', () => {
    const { el } = one([{ id: 'a', title: 'A', groups: [], when: 'c. 2019' }]);
    expect($(el, '[data-approx-marker]').getAttribute('aria-hidden')).toBe('true');
    const time = $(el, '[data-id="a"] time');
    expect($(el, '[data-id="a"] input[data-row-select]').getAttribute('aria-describedby')).toBe(time.id);
    expect(time.id).not.toBe('');
  });
});
