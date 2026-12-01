/**
 * `renderTimeline`: a framework-free DOM renderer for the `timeline` view (i2mint/polytag#31).
 *
 * A vertical, newest-first list of cards grouped by year (each year collapsible), group
 * filter chips, and an "undated" section for what has no usable time. `layout: 'lanes'`
 * draws one lane per group instead (an item in two groups is in both). An approximate time
 * shows `c. 2019`, carries `data-approximate="true"` and a marker with a title, so it reads as
 * approximate to the eye and to assistive tech. Selecting a card reports the item id.
 *
 * Everything the data supplies goes in as text, never markup. The model (placement, order,
 * what is undated) is `timelineModel`; this file only draws it.
 *
 * ```ts
 * const timeline = renderTimeline(el, items, {
 *   startField: 'when', labelField: 'title',
 *   laneOf: (item) => item.groups,
 *   onSelect: (id) => openSource(id),
 * });
 * timeline.update(newItems);   // re-render, keeping the filter, the selection and collapsed years
 * ```
 *
 * Tag-agnostic: no `@zodal/groups-*` import.
 */

import { type TimelineEntry, type TimelineModelOptions, formatTime, timelineModel } from './timeline.js';

export interface RenderTimelineOptions<T extends object = Record<string, unknown>> extends TimelineModelOptions<T> {
  /** The field shown as the card's title. Default: the id. */
  readonly labelField?: string;
  /** `list`: grouped by year, newest first. `lanes`: one lane per group. Default `list`. */
  readonly layout?: 'list' | 'lanes';
  /** Called with the item id when a card is chosen. */
  readonly onSelect?: (id: string) => void;
  /** The initially selected item id. */
  readonly selected?: string;
  /** A group (lane) name to filter by at the start. */
  readonly filter?: string;
}

export interface TimelineHandle<T extends object = Record<string, unknown>> {
  update(items: readonly T[]): void;
  setFilter(group: string | undefined): void;
  setSelection(id: string | undefined): void;
  destroy(): void;
}

/** Draw a timeline into `el`. */
export function renderTimeline<T extends object = Record<string, unknown>>(el: Element, items: readonly T[], options: RenderTimelineOptions<T>): TimelineHandle<T> {
  const doc = el.ownerDocument;
  const { labelField, layout = 'list', onSelect } = options;
  let current = items;
  let filter = options.filter;
  let selected = options.selected;
  const closedYears = new Set<string>();
  let alive = true;

  const labelOf = (item: T, id: string): string => {
    const value = labelField ? (item as Record<string, unknown>)[labelField] : undefined;
    return typeof value === 'string' && value !== '' ? value : id;
  };

  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const card = (entry: { id: string; item: T }, when?: TimelineEntry<T>): HTMLElement => {
    const li = make('li', { 'data-timeline-item': '', 'data-id': entry.id });
    if (when?.approximate) li.setAttribute('data-approximate', 'true');
    if (selected === entry.id) li.setAttribute('aria-current', 'true');
    const button = make('button', { type: 'button', 'data-select': entry.id });
    if (when) {
      const time = make('time', { datetime: new Date(when.start).toISOString() }, formatTime(when));
      button.append(time);
      if (when.approximate) button.append(make('span', { 'data-approx-marker': '', title: 'approximate time', 'aria-label': 'approximate' }, '≈'));
    }
    button.append(make('span', { 'data-title': '' }, labelOf(entry.item, entry.id)));
    li.append(button);
    return li;
  };

  const draw = (): void => {
    // keep the years the user collapsed: read them off the page before it is replaced
    for (const d of el.querySelectorAll<HTMLDetailsElement>('details[data-year]')) {
      const year = d.getAttribute('data-year')!;
      if (d.open) closedYears.delete(year);
      else closedYears.add(year);
    }
    const model = timelineModel(current, options);
    const inFilter = (item: T): boolean => !filter || (options.laneOf?.(item) ?? []).includes(filter);
    const root = make('section', { class: 'polytag-timeline', 'data-layout': layout });
    const groups = options.laneOf ? [...new Set(current.flatMap((i) => options.laneOf!(i)))].sort() : [];
    if (groups.length) {
      const chips = make('div', { role: 'group', 'aria-label': 'Filter by group', 'data-chips': '' });
      for (const name of groups) {
        chips.append(make('button', { type: 'button', 'data-group-chip': name, 'aria-pressed': String(filter === name) }, name));
      }
      root.append(chips);
    }
    const entries = model.entries.filter((e) => inFilter(e.item));
    const undated = model.undated.filter((u) => inFilter(u.item));
    if (entries.length === 0 && undated.length === 0) {
      root.append(make('p', { 'data-empty': '' }, 'Nothing to show.'));
    } else if (layout === 'lanes') {
      const lanes = make('div', { 'data-timeline': 'lanes' });
      for (const lane of model.lanes.filter((l) => !filter || l.name === filter)) {
        const col = make('section', { 'data-lane': lane.name });
        col.append(make('h3', {}, lane.name));
        const ol = make('ol');
        for (const entry of lane.entries) ol.append(card(entry, entry));
        col.append(ol);
        lanes.append(col);
      }
      root.append(lanes);
    } else {
      const placed = make('div', { 'data-timeline': 'placed' });
      const years = new Map<string, TimelineEntry<T>[]>();
      for (const entry of entries) {
        const year = String(new Date(entry.start).getUTCFullYear());
        years.set(year, [...(years.get(year) ?? []), entry]);
      }
      for (const [year, list] of years) {
        const details = make('details', { 'data-year': year });
        if (!closedYears.has(year)) details.setAttribute('open', '');
        details.append(make('summary', {}, `${year} (${list.length})`));
        const ol = make('ol');
        for (const entry of list) ol.append(card(entry, entry));
        details.append(ol);
        placed.append(details);
      }
      root.append(placed);
    }
    if (undated.length) {
      const section = make('section', { 'data-timeline': 'undated' });
      section.append(make('h3', {}, `Undated (${undated.length})`));
      const ol = make('ol');
      for (const u of undated) ol.append(card(u));
      section.append(ol);
      root.append(section);
    }
    el.replaceChildren(root);
  };

  const onClick = (event: Event): void => {
    const target = event.target as Element | null;
    const select = target?.closest('[data-select]');
    if (select && el.contains(select)) {
      selected = select.getAttribute('data-select') ?? undefined;
      draw();
      if (selected !== undefined) onSelect?.(selected);
      return;
    }
    const chip = target?.closest('[data-group-chip]');
    if (chip && el.contains(chip)) {
      const name = chip.getAttribute('data-group-chip') ?? undefined;
      filter = filter === name ? undefined : name;
      draw();
    }
  };
  el.addEventListener('click', onClick);
  draw();

  return {
    update(next) {
      if (!alive) return;
      current = next;
      draw();
    },
    setFilter(group) {
      if (!alive) return;
      filter = group;
      draw();
    },
    setSelection(id) {
      if (!alive) return;
      selected = id;
      draw();
    },
    destroy() {
      alive = false;
      el.removeEventListener('click', onClick);
      el.replaceChildren();
    },
  };
}
