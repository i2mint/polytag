// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { formatTime, parseTime, renderTimeline, timelineModel } from '../src/views/index.js';

// Findings of the independent review of the timeline (i2mint/polytag#31).

type Item = Record<string, unknown>;

describe('time ranges and display', () => {
  it('a number or date outside the Date range is unparseable, not a crash in the renderer', () => {
    expect(parseTime(8.64e15 + 1)).toBeUndefined();
    expect(parseTime(-1e16)).toBeUndefined();
    expect(parseTime(new Date(NaN))).toBeUndefined();
    expect(() => renderTimeline(document.createElement('div'), [{ id: 'a', w: 8.64e15 + 1 }], { startField: 'w' })).not.toThrow();
  });

  it('a year before 1 CE is not shown as a CE date', () => {
    const m = timelineModel([{ id: 'a', w: -62198755200000 }], { startField: 'w' });
    expect(formatTime(m.entries[0]!)).not.toMatch(/^1 January 2, 00:00 UTC$/);
    expect(formatTime(m.entries[0]!)).toMatch(/BC|BCE/);
  });

  it('the datetime attribute is as exact as the time: a year is a year', () => {
    const el = document.createElement('div');
    renderTimeline(el, [{ id: 'a', w: '2019' }, { id: 'b', w: '2019-05' }, { id: 'c', w: '2019-05-03' }], { startField: 'w' });
    const at = (id: string) => el.querySelector(`[data-id="${id}"] time`)!.getAttribute('datetime');
    expect([at('a'), at('b'), at('c')]).toEqual(['2019', '2019-05', '2019-05-03']);
  });
});

describe('the model: every item once, in the right order, in linear time', () => {
  it('a duplicate id is refused, not silently merged', () => {
    expect(() => timelineModel([{ id: 'a', w: '2019' }, { id: 'a', w: '2020' }], { startField: 'w' })).toThrow(/duplicate/i);
  });

  it('after and before an instant sit on the right side of it, newest first', () => {
    const m = timelineModel([{ id: 'a', w: '2019-05-03T10:00Z' }, { id: 'b', w: 'after a' }, { id: 'c', w: 'before a' }], { startField: 'w' });
    expect(m.entries.map((e) => e.id)).toEqual(['b', 'a', 'c']);
  });

  it('a chain of after keeps chain order, whatever the ids sort like', () => {
    const items = [{ id: 'c0', w: '2019' }, ...Array.from({ length: 11 }, (_, i) => ({ id: `c${i + 1}`, w: `after c${i}` }))];
    expect(timelineModel(items, { startField: 'w' }).entries.map((e) => e.id)).toEqual(items.map((i) => i.id).reverse());
  });

  it('formatTime says where a relative item sits, for after and for before', () => {
    const m = timelineModel([{ id: 'a', w: '2019' }, { id: 'b', w: 'after a' }, { id: 'c', w: 'before a' }], { startField: 'w' });
    const text = Object.fromEntries(m.entries.map((e) => [e.id, formatTime(e)]));
    expect([text.b, text.c]).toEqual(['after a', 'before a']);
  });

  it('a relative start with an unreadable end is undated, like an interval start with one', () => {
    const m = timelineModel([{ id: 'a', w: '2019' }, { id: 'b', w: 'after a', e: 'garbage' }], { startField: 'w', endField: 'e' });
    expect(m.undated.map((u) => u.id)).toEqual(['b']);
  });

  it('is fast on 20000 items in one lane, and on a long chain listed in forward order', () => {
    const t0 = performance.now();
    timelineModel(Array.from({ length: 20000 }, (_, i) => ({ id: `i${i}`, w: '2019-05-03', g: ['x'] })), { startField: 'w', laneOf: (i: Item) => i.g as string[] });
    expect(performance.now() - t0).toBeLessThan(500);
    const chain = [{ id: 'k0', w: '2019' }, ...Array.from({ length: 8000 }, (_, i) => ({ id: `k${i + 1}`, w: `after k${i}` }))];
    const t1 = performance.now();
    timelineModel(chain, { startField: 'w' });
    expect(performance.now() - t1).toBeLessThan(500);
  });

  it('laneOf is normalised: a lone string is one lane, members are strings, nothing else throws', () => {
    const lanes = (r: unknown) => timelineModel([{ id: 'a', w: '2019' }], { startField: 'w', laneOf: () => r as never }).lanes.map((l) => l.name);
    expect(lanes('work')).toEqual(['work']);
    expect(lanes([1, '1'])).toEqual(['1']);
    expect(lanes(5)).toEqual([]);
    expect(lanes(undefined)).toEqual([]);
  });
});

describe('the renderer', () => {
  const el = () => {
    const e = document.createElement('div');
    document.body.append(e);
    return e;
  };

  it('lanes layout shows items with no group, in an ungrouped lane', () => {
    const e = el();
    renderTimeline(e, [{ id: 'a', w: '2019' }, { id: 'b', w: '2020', g: ['x'] }], { startField: 'w', layout: 'lanes', laneOf: (i: Item) => (i.g as string[]) ?? [] });
    expect(e.querySelector('[data-id="a"]')).not.toBeNull();
    expect(e.querySelector('[data-lane="x"] [data-id="b"]')).not.toBeNull();
    const bare = el();
    renderTimeline(bare, [{ id: 'a', w: '2019' }], { startField: 'w', layout: 'lanes' });
    expect(bare.querySelector('[data-id="a"]')).not.toBeNull();
  });

  it('focus stays on the control that was used, after a selection and after a chip', () => {
    const e = el();
    renderTimeline(e, [{ id: 'a', w: '2019', g: ['x'] }], { startField: 'w', laneOf: (i: Item) => i.g as string[] });
    (e.querySelector('[data-select="a"]') as HTMLButtonElement).focus();
    (e.querySelector('[data-select="a"]') as HTMLButtonElement).click();
    expect(document.activeElement?.getAttribute('data-select')).toBe('a');
    (e.querySelector('[data-group-chip="x"]') as HTMLButtonElement).focus();
    (e.querySelector('[data-group-chip="x"]') as HTMLButtonElement).click();
    expect(document.activeElement?.getAttribute('data-group-chip')).toBe('x');
  });

  it('a filter whose group is gone is dropped, not left silently active', () => {
    const e = el();
    const h = renderTimeline(e, [{ id: 'a', w: '2019', g: ['x'] }, { id: 'b', w: '2019', g: ['y'] }], { startField: 'w', laneOf: (i: Item) => i.g as string[], filter: 'x' });
    h.update([{ id: 'b', w: '2019', g: ['y'] }]);
    expect(e.querySelector('[data-id="b"]')).not.toBeNull();
  });

  it('a filter chip is not pressed when it is not the filter', () => {
    const e = el();
    renderTimeline(e, [{ id: 'a', w: '2019', g: ['x'] }, { id: 'b', w: '2019', g: ['y'] }], { startField: 'w', laneOf: (i: Item) => i.g as string[], filter: 'x' });
    expect(e.querySelector('[data-group-chip="x"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(e.querySelector('[data-group-chip="y"]')!.getAttribute('aria-pressed')).toBe('false');
  });

  it('two renderers on one element: the replaced one does not report ids it does not own', () => {
    const e = el();
    const first = vi.fn();
    const second = vi.fn();
    renderTimeline(e, [{ id: 'a', w: '2019' }], { startField: 'w', onSelect: first });
    renderTimeline(e, [{ id: 'b', w: '2019' }], { startField: 'w', onSelect: second });
    (e.querySelector('button[data-select]') as HTMLButtonElement).click();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith('b');
  });

  it('after destroy, a click and an update do nothing', () => {
    const e = el();
    const onSelect = vi.fn();
    const h = renderTimeline(e, [{ id: 'a', w: '2019' }], { startField: 'w', onSelect });
    const button = e.querySelector('button[data-select]') as HTMLButtonElement;
    h.destroy();
    e.append(button);
    button.click();
    h.update([{ id: 'z', w: '2020' }]);
    expect(onSelect).not.toHaveBeenCalled();
    expect(e.querySelector('[data-id="z"]')).toBeNull();
  });

  it('an approximate marker and a relative time are shown, and the selected card is marked once', () => {
    const e = el();
    renderTimeline(e, [{ id: 'a', w: 'around 2019' }, { id: 'b', w: 'after a' }], { startField: 'w', selected: 'a' });
    expect(e.querySelector('[data-id="a"] [data-approx-marker]')).not.toBeNull();
    expect(e.querySelector('[data-id="b"]')!.textContent).toContain('after a');
    expect(e.querySelectorAll('[aria-current="true"]')).toHaveLength(1);
  });
});
