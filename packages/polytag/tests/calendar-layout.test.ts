// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { DEFAULT_VIEWS, createViewModel, renderLayout, type ViewConfig } from '../src/views/index.js';
import { GROUPS, type Item, memoryPort } from './support/memory-port.js';

type Dated = Item & { when?: string };
const caps = { roles: { date: 'when', start: 'when' }, maxGroupsPerItem: null as number | null };
const lens = (range: 'month' | 'week' = 'month'): ViewConfig => ({ ...DEFAULT_VIEWS.find((v) => v.id === 'calendar')!.config(caps), layout: { kind: 'calendar', dateField: 'when', range } });
const DATA: Dated[] = [
  { id: 'a', title: 'Wedding', groups: ['x'], when: '2019-06-03' },
  { id: 'b', title: 'Honeymoon', groups: [], when: '2019-06-03T10:00:00Z' },
  { id: 'c', title: 'Move', groups: [], when: '2019-06-30' },
  { id: 'd', title: 'Whole month', groups: [], when: '2019-06' },
  { id: 'e', title: 'Whole year', groups: [], when: '2019' },
  { id: 'f', title: 'Next month', groups: [], when: '2019-07-04' },
  { id: 'g', title: 'Around', groups: [], when: 'around 2019-06-15' },
  { id: 'h', title: '<img src=x> No date', groups: [] },
];
const mount = (items: Dated[] = structuredClone(DATA), view: ViewConfig = lens(), options: { anchor?: number } = { anchor: Date.UTC(2019, 5, 10) }) => {
  const model = createViewModel(memoryPort(items as Item[], structuredClone(GROUPS)), view);
  const el = document.createElement('div');
  document.body.append(el);
  renderLayout(el, model as never, { calendar: options } as never);
  return { el, model };
};
const $ = (el: Element, s: string) => el.querySelector(s) as HTMLElement;
const ids = (el: Element) => [...el.querySelectorAll('[data-id]')].map((n) => n.getAttribute('data-id'));

describe('the calendar layout: a month (or week) of days, the rest around it', () => {
  it('draws the month of the anchor as weeks of seven days starting Monday, with a title', () => {
    const { el } = mount();
    expect($(el, '[data-calendar-title]').textContent).toBe('June 2019');
    expect([...el.querySelectorAll('[data-calendar-weekday]')].map((n) => n.textContent)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    const days = [...el.querySelectorAll('[data-date]')].map((n) => n.getAttribute('data-date')!);
    expect(days[0]).toBe('2019-05-27'); // the Monday before June 1 (a Saturday)
    expect(days.at(-1)).toBe('2019-06-30');
    expect(days.length % 7).toBe(0);
  });

  it('puts a day\'s items in its cell, an approximate one marked, and one cell can hold several', () => {
    const { el } = mount();
    expect([...$(el, '[data-date="2019-06-03"]').querySelectorAll('[data-id]')].map((n) => n.getAttribute('data-id'))).toEqual(['a', 'b']);
    expect($(el, '[data-date="2019-06-15"] [data-id="g"]').getAttribute('data-approximate')).toBe('true');
    expect($(el, '[data-date="2019-06-30"] [data-id="c"]')).not.toBeNull();
  });

  it('items known only to the month or the year are in a strip above the grid; items of other months are listed apart; undated ones too; every item once', () => {
    const { el } = mount();
    expect([...el.querySelectorAll('[data-calendar-coarse] [data-id]')].map((n) => n.getAttribute('data-id')).sort()).toEqual(['d', 'e']);
    expect($(el, '[data-calendar-coarse] [data-id="d"] time').textContent).toBe('June 2019');
    expect(ids($(el, '[data-calendar-elsewhere]'))).toEqual(['f']);
    expect(ids($(el, '[data-bucket="undated"]'))).toEqual(['h']);
    expect(ids(el).sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
  });

  it('previous and next move by a month, and the items follow; the strip follows the month shown', () => {
    const { el } = mount();
    ($(el, 'button[data-calendar-next]') as HTMLButtonElement).click();
    expect($(el, '[data-calendar-title]').textContent).toBe('July 2019');
    expect($(el, '[data-date="2019-07-04"] [data-id="f"]')).not.toBeNull();
    expect([...el.querySelectorAll('[data-calendar-coarse] [data-id]')].map((n) => n.getAttribute('data-id'))).toEqual(['e']);
    ($(el, 'button[data-calendar-prev]') as HTMLButtonElement).click();
    ($(el, 'button[data-calendar-prev]') as HTMLButtonElement).click();
    expect($(el, '[data-calendar-title]').textContent).toBe('May 2019');
  });

  it('a week range draws seven days and moves by a week', () => {
    const { el } = mount(structuredClone(DATA), lens('week'));
    expect([...el.querySelectorAll('[data-date]')].map((n) => n.getAttribute('data-date'))).toEqual(['2019-06-10', '2019-06-11', '2019-06-12', '2019-06-13', '2019-06-14', '2019-06-15', '2019-06-16']);
    ($(el, 'button[data-calendar-next]') as HTMLButtonElement).click();
    expect($(el, '[data-date]').getAttribute('data-date')).toBe('2019-06-17');
  });

  it('without an anchor it opens on the newest dated item; with no dated item it still draws, today or the epoch month', () => {
    const model = createViewModel(memoryPort(structuredClone(DATA) as Item[], structuredClone(GROUPS)), lens());
    const el = document.createElement('div');
    renderLayout(el, model as never);
    expect($(el, '[data-calendar-title]').textContent).toBe('July 2019');
    const none = document.createElement('div');
    renderLayout(none, createViewModel(memoryPort([{ id: 'z', title: 'Z', groups: [] }], structuredClone(GROUPS)), lens()) as never);
    expect($(none, '[data-calendar-title]').textContent).toMatch(/\d{4}/);
  });

  it('selection, chips and labels work as in the other layouts; labels are text; focus stays on prev/next', () => {
    const { el, model } = mount();
    ($(el, '[data-id="a"] input[data-row-select]') as HTMLInputElement).click();
    expect(model.selection().ids).toEqual(['a']);
    expect([...el.querySelectorAll('[data-id="a"] [data-chip]')].map((n) => n.textContent)).toEqual(['Baking']);
    expect(el.querySelector('img')).toBeNull();
    const next = $(el, 'button[data-calendar-next]') as HTMLButtonElement;
    next.focus();
    next.click();
    expect(document.activeElement?.hasAttribute('data-calendar-next')).toBe(true);
  });

  it('a filter narrows the grid; a collapsed state is not needed; an empty collection says so', () => {
    const { el, model } = mount();
    model.dispatch('set-filter', { text: 'wedding' });
    expect(ids(el)).toEqual(['a']);
    expect(mount([]).el.textContent).toMatch(/nothing/i);
  });

  it('the keys: arrow keys move between the row checkboxes of the cells in reading order', () => {
    const { el } = mount();
    const boxes = () => [...el.querySelectorAll<HTMLInputElement>('input[data-row-select]')];
    boxes()[0]!.focus();
    boxes()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(boxes()[1]);
  });
});

describe('the calendar layout, review fixes', () => {
  it('a BCE or year>9999 day item is drawn once, and every cell has its own date', () => {
    for (const y of [-1, 12019]) {
      const d = new Date(Date.UTC(2019, 0, 10));
      d.setUTCFullYear(y);
      const { el } = mount([{ id: 'x', title: 'X', groups: [], when: d.getTime() as never }], lens(), { anchor: d.getTime() });
      expect(el.querySelectorAll('[data-id="x"]').length).toBe(1);
      const dates = [...el.querySelectorAll('[data-date]')].map((n) => n.getAttribute('data-date'));
      expect(new Set(dates).size).toBe(dates.length);
    }
  });

  it('an `after`/`before` item is not put in a day cell; it is listed with its relation, named by title', () => {
    const items: Dated[] = [
      { id: 'm', title: 'June', groups: [], when: '2019-06' },
      { id: 'b', title: 'Before June', groups: [], when: 'before m' },
      { id: 'f', title: 'Next month', groups: [], when: '2019-07-04' },
      { id: 'r', title: 'After f', groups: [], when: 'after f' },
    ];
    const { el } = mount(items, lens(), { anchor: Date.UTC(2019, 5, 10) });
    expect(el.querySelector('[data-date] [data-id="b"]')).toBeNull();
    expect(el.querySelector('[data-calendar-elsewhere] [data-id="r"] time')!.textContent).toBe('after Next month');
    expect(el.querySelectorAll('[data-id="b"]').length).toBe(1);
  });

  it('the first period is locked: a filter or a newer item does not move the calendar', () => {
    const { el, model } = mount(structuredClone(DATA).filter((d) => ['a', 'f'].includes(d.id)), lens(), {});
    const t = $(el, '[data-calendar-title]').textContent;
    expect(t).toBe('July 2019');
    model.dispatch('set-filter', { text: 'wedding' });
    expect($(el, '[data-calendar-title]').textContent).toBe(t);
  });

  it('the default period is the newest item not after now, so a far-future sentinel does not take it', () => {
    const { el } = mount([{ id: 'a', title: 'A', groups: [], when: '2019-06-03' }, { id: 'z', title: 'Never expires', groups: [], when: '9999-12-31' }], lens(), {});
    expect($(el, '[data-calendar-title]').textContent).toBe('June 2019');
  });

  it('the period is announced in the persistent status region; the box of a day item says its date; focus on prev/next survives a rebuild', () => {
    const { el, model } = mount();
    const live = $(el, '[data-calendar-live]');
    expect(live.textContent).toBe('June 2019');
    ($(el, 'button[data-calendar-next]') as HTMLButtonElement).click();
    expect($(el, '[data-calendar-live]')).toBe(live);
    expect(live.textContent).toBe('July 2019');
    const box = $(el, '[data-date="2019-07-04"] input[data-row-select]');
    const described = document.getElementById(box.getAttribute('aria-describedby')!)!;
    expect(described.textContent).toBe('Thursday 4 July 2019');
    const next = $(el, 'button[data-calendar-next]') as HTMLButtonElement;
    next.focus();
    model.dispatch('set-filter', { text: 'next' });
    expect(document.activeElement?.hasAttribute('data-calendar-next')).toBe(true);
    const prev = $(el, 'button[data-calendar-prev]') as HTMLButtonElement;
    prev.focus();
    model.dispatch('set-filter', { text: '' });
    expect(document.activeElement?.hasAttribute('data-calendar-prev')).toBe(true);
  });

  it('the grid edges: the first padding Monday and the next month\'s first instant', () => {
    const items: Dated[] = [
      { id: 'p', title: 'P', groups: [], when: '2019-05-27' },
      { id: 'q', title: 'Q', groups: [], when: '2019-07-01T00:00:00Z' },
      { id: 'l', title: 'L', groups: [], when: '2019-06-30T23:59:59Z' },
    ];
    const { el } = mount(items, lens(), { anchor: Date.UTC(2019, 5, 10) });
    expect($(el, '[data-date="2019-05-27"] [data-id="p"]')).not.toBeNull();
    expect($(el, '[data-date="2019-06-30"] [data-id="l"]')).not.toBeNull();
    expect($(el, '[data-calendar-elsewhere] [data-id="q"]')).not.toBeNull();
    expect($(el, '[data-date="2019-05-27"]').hasAttribute('data-outside')).toBe(true);
  });

  it('February: 28 days in 2019 (4 weeks), 29 in 2020; two items at one instant keep an order by id; prev works too', () => {
    const feb = (y: number) => mount([{ id: 'b', title: 'B', groups: [], when: `${y}-02-10` }, { id: 'a', title: 'A', groups: [], when: `${y}-02-10` }], lens(), { anchor: Date.UTC(y, 1, 10) });
    expect(feb(2021).el.querySelectorAll('[data-date]').length).toBe(28); // February 2021 starts on a Monday
    const leap = feb(2020);
    expect(leap.el.querySelector('[data-date="2020-02-29"]')).not.toBeNull();
    expect(ids($(leap.el, '[data-date="2020-02-10"]'))).toEqual(['a', 'b']);
    ($(leap.el, 'button[data-calendar-prev]') as HTMLButtonElement).click();
    expect($(leap.el, '[data-calendar-title]').textContent).toBe('January 2020');
  });
});
