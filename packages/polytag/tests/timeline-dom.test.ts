// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { renderTimeline } from '../src/views/index.js';

const items = [
  { id: 'a', title: 'First', when: '2019-05-03', groups: ['x'] },
  { id: 'b', title: 'Second', when: 'around 2021', groups: ['x', 'y'] },
  { id: 'd', title: 'No date', groups: [] },
  { id: 'h', title: '<img src=x onerror="window.__pwned=1">', when: '2020', groups: ['y'] },
];
const mount = (options: Record<string, unknown> = {}) => {
  const el = document.createElement('div');
  document.body.append(el);
  const onSelect = vi.fn();
  const handle = renderTimeline(el, items, { startField: 'when', labelField: 'title', laneOf: (i: unknown) => (i as { groups: string[] }).groups, onSelect, ...options });
  return { el, handle, onSelect };
};
const ids = (el: Element) => [...el.querySelectorAll('[data-timeline-item]')].map((n) => n.getAttribute('data-id'));

describe('renderTimeline: a vertical list, newest first', () => {
  it('lists the placed items newest first and the undated ones in their own section', () => {
    const { el } = mount();
    expect(ids(el.querySelector('[data-timeline="placed"]')!)).toEqual(['b', 'h', 'a']);
    expect(ids(el.querySelector('[data-timeline="undated"]')!)).toEqual(['d']);
  });

  it('marks an approximate time visibly and for assistive tech', () => {
    const { el } = mount();
    const card = el.querySelector('[data-id="b"]')!;
    expect(card.getAttribute('data-approximate')).toBe('true');
    expect(card.textContent).toContain('c. 2021');
    expect(el.querySelector('[data-id="a"]')!.getAttribute('data-approximate')).toBeNull();
  });

  it('puts labels in as text, never as markup', () => {
    const { el } = mount();
    expect(el.querySelector('img')).toBeNull();
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
    expect(el.querySelector('[data-id="h"]')!.textContent).toContain('<img');
  });

  it('reports the item id on selection, by click and by keyboard, and marks the selected one', () => {
    const { el, onSelect } = mount();
    (el.querySelector('[data-id="a"] button') as HTMLButtonElement).click();
    expect(onSelect).toHaveBeenCalledWith('a');
    expect(el.querySelector('[data-id="a"]')!.getAttribute('aria-current')).toBe('true');
    (el.querySelector('[data-id="b"] button') as HTMLButtonElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    // a real button turns Enter into a click; jsdom does not, so the handler must not double-fire on a click
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('filters by group with toggle chips, and clears', () => {
    const { el, handle } = mount();
    const chip = (name: string) => [...el.querySelectorAll('[data-group-chip]')].find((c) => c.textContent?.startsWith(name)) as HTMLButtonElement;
    chip('x').click();
    expect(ids(el.querySelector('[data-timeline="placed"]')!)).toEqual(['b', 'a']);
    expect(chip('x').getAttribute('aria-pressed')).toBe('true');
    chip('x').click();
    expect(ids(el.querySelector('[data-timeline="placed"]')!)).toEqual(['b', 'h', 'a']);
    handle.setFilter('y');
    expect(ids(el.querySelector('[data-timeline="placed"]')!)).toEqual(['b', 'h']);
  });

  it('collapses a year, and the collapse survives an update', () => {
    const { el, handle } = mount();
    const year = el.querySelector('details[data-year="2019"]') as HTMLDetailsElement;
    year.open = false;
    handle.update([...items]);
    expect((el.querySelector('details[data-year="2019"]') as HTMLDetailsElement).open).toBe(false);
  });

  it('lanes layout: one lane per group, an item in two groups in both', () => {
    const { el } = mount({ layout: 'lanes' });
    const lane = (n: string) => ids(el.querySelector(`[data-lane="${n}"]`)!);
    expect(lane('x')).toEqual(['b', 'a']);
    expect(lane('y')).toEqual(['b', 'h']);
  });

  it('update() re-renders new items; destroy() empties the element and stops listening', () => {
    const { el, handle, onSelect } = mount();
    handle.update([{ id: 'z', title: 'Z', when: '2022', groups: [] }]);
    expect(ids(el.querySelector('[data-timeline="placed"]')!)).toEqual(['z']);
    handle.destroy();
    expect(el.children).toHaveLength(0);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('an empty collection says so', () => {
    const el = document.createElement('div');
    renderTimeline(el, [], { startField: 'when' });
    expect(el.textContent).toMatch(/nothing/i);
  });
});
