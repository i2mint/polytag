/**
 * `renderShell`: the panes of a view (i2mint/polytag#3, slice S4), dependency-free and
 * tag-agnostic: a filter box, a **navigator** (the scopes of the model: All, Unfiled, each
 * group, with counts), the **layout** (`renderLayout`) and an **inspector** with tag controls,
 * composed as the lens's `shell` says (`single`: layout; `two-pane`: navigator + layout;
 * `three-pane`: + inspector, unless `inspector: false`).
 *
 * The navigator has the surfaces of `NavigatorSurfaceSchema`: `tree` (group ids with `/`
 * nest), `columns` (Miller columns: the top groups, then one column per group of the trail to the
 * current one, nesting by the port's group `parents` or else by `/` in ids; a group with several
 * parents is shown under the one it was reached through; arrow keys move within and between columns),
 * `facets` (a flat list with counts; with several spaces, or the spaces the lens names, one
 * panel per space with toggle buttons and counts, any value within a panel and every panel, ADR
 * 0005) and `groupChips` (a row of toggle chips); `auto` picks by
 * the `profile` option (filesystem and nested tags: tree; polyhierarchy, thesaurus and
 * taxonomy: columns; anything else: facets). A click goes to the scope the model gave the
 * button (a group named like a pseudo-scope stays a group).
 *
 * The inspector lists up to
 * 20 of them with their chips and the fields the lens lists (`fields.order`, minus
 * `fields.hidden`; none when the lens lists none: a record's other fields are not shown),
 * and has one tag button per assignable tag (`aria-pressed` true / false / `mixed` for some of
 * the selection, with what a press does as its title) and a box to make a new tag. A
 * computed (smart) group is shown on a chip but has no button.
 *
 * Keys: Mod+Z, Mod+A and Escape work from anywhere in the shell except a text field (the
 * layout handles them itself inside its own pane). Everything the data supplies goes in as
 * text. Focus, the filter box and the new-tag box survive a redraw. One shell per element.
 *
 * Tag-agnostic: no `@zodal/groups-*` import (it draws what `ViewModel` gives).
 */

import { releaseLayout, renderLayout, type LayoutHandle } from './layout-dom.js';
import type { AsyncViewModel, Chip, ItemRow, ScopeEntry } from './model.js';
import { hierarchyOf, parentLookup, trailTo } from './navigation.js';
import { whenDone } from './when-done.js';

export interface RenderShellOptions<R extends object = Record<string, unknown>> {
  /** The profile of the group space (`filesystem`, `polyhierarchy`, `flatTags`...): what `navigator: auto` follows. */
  readonly profile?: string;
  /** Passed to `renderLayout`. */
  readonly layout?: Parameters<typeof renderLayout<R>>[2];
  /**
   * Draw the navigator pane yourself (ADR 0006): called once with the pane and the model; its
   * `update()` runs on every change of the model, its `destroy()` with the shell's. Default: the
   * shell's own navigator (the lens's `navigator.surface`). `groupsNavigator` of `polytag/vanilla`
   * is one, over zodal-groups' tree and Miller columns.
   */
  readonly navigator?: NavigatorRenderer<R>;
}

/** What a navigator other than the shell's own gives back. */
export interface NavigatorHandle {
  /** The model changed: redraw what changed. */
  update(): void;
  destroy(): void;
}

/** Draws a navigator into the shell's navigator pane, going to a scope through `model.dispatch('set-scope', ...)`. */
export type NavigatorRenderer<R extends object = Record<string, unknown>> = (pane: HTMLElement, model: AsyncViewModel<R>) => NavigatorHandle;

export interface ShellHandle {
  destroy(): void;
}

let shells = 0;

type Surface = 'tree' | 'columns' | 'facets' | 'groupChips';
const mountedShells = new WeakMap<Element, ShellHandle>();
const INSPECTED_MAX = 20;
const FIELD_MAX = 200;

const surfaceFor = (requested: string | undefined, profile: string | undefined): Surface => {
  if (requested === 'tree' || requested === 'columns' || requested === 'facets' || requested === 'groupChips') return requested;
  if (profile === 'filesystem' || profile === 'nestedTags') return 'tree';
  if (profile === 'polyhierarchy' || profile === 'thesaurus' || profile === 'taxonomy') return 'columns';
  return 'facets';
};

const isTextTarget = (t: EventTarget | null): boolean => {
  const n = t as HTMLElement | null;
  if (!n || typeof n.tagName !== 'string') return false;
  const tag = n.tagName.toLowerCase();
  return tag === 'textarea' || n.isContentEditable === true || (tag === 'input' && !['checkbox', 'radio', 'button'].includes((n as HTMLInputElement).type));
};

/** Draw the shell of `model` into `el`. */
export function renderShell<R extends object>(el: Element, model: AsyncViewModel<R>, options: RenderShellOptions<R> = {}): ShellHandle {
  const uid = ++shells;
  mountedShells.get(el)?.destroy();
  releaseLayout(el);
  const doc = el.ownerDocument;
  let alive = true;
  let lastDispatchedFilter = '';

  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const shell = model.view.shell;
  const root = make('div', { class: 'polytag-shell', 'data-shell': shell });
  const filter = make('input', { type: 'search', 'data-filter': '', 'aria-label': 'Filter items', placeholder: 'Filter' });
  const top = make('div', { 'data-shell-bar': '' });
  top.append(filter);
  const nav = shell === 'single' ? undefined : make('nav', { 'data-navigator': '', 'aria-label': 'Groups' });
  const host = make('div', { 'data-layout-host': '' });
  const inspector = shell === 'three-pane' && model.view.inspector !== false ? make('aside', { 'data-inspector': '', 'aria-label': 'Inspector' }) : undefined;
  // the inspector's parts that persist (so a caret, a composition and focus are not lost) and the part that is redrawn
  const inspectorBody = make('div', { 'data-inspector-body': '' });
  const addBox = make('div', { 'data-add': '' });
  const newTagInput = make('input', { type: 'text', 'data-new-tag': '', 'aria-label': 'New tag', placeholder: 'New tag' });
  addBox.append(newTagInput, make('button', { type: 'button', 'data-add-tag': '' }, 'Add tag'));
  inspector?.append(make('h2', {}, 'Inspector'), inspectorBody, addBox);
  root.append(top, ...(nav ? [nav] : []), host, ...(inspector ? [inspector] : []));

  // ---- the navigator ----
  let entries: ScopeEntry[] = [];
  const sameScope = (a: ScopeEntry['scope'], b: ScopeEntry['scope']): boolean => a.kind === b.kind && (a.kind !== 'group' || (b.kind === 'group' && a.group === b.group));
  const scopeButton = (s: ScopeEntry, index: number): HTMLElement => {
    const b = make('button', { type: 'button', 'data-scope': s.id, 'data-scope-index': String(index) }, `${s.label} (${s.count})`);
    if (sameScope(s.scope, model.state().scope)) b.setAttribute('aria-current', 'true');
    return b;
  };
  /** The facet panels the `facets` surface draws: when the lens names its spaces, or the data has more than one. */
  const facetPanels = () => {
    const nav = model.view.navigator;
    // only a lens that asks for facets gets panels: `auto` (and every other surface) keeps the group scopes
    if (nav?.surface !== 'facets') return [];
    const panels = model.facets();
    return nav.spaces || panels.length > 1 ? panels : [];
  };
  // ---- Miller columns: one column per level of the trail to the current group (i2mint/polytag#3, ADR 0006) ----
  /** The groups clicked through, left to right: which parent a group was reached under (a group may have several). */
  let trail: string[] = [];
  const drawColumns = (holder: HTMLElement, fixed: readonly ScopeEntry[], groups: readonly ScopeEntry[], indexOf: Map<ScopeEntry, number>): void => {
    const ids = groups.map((g) => g.id);
    const h = hierarchyOf(ids, parentLookup(ids, model.groups()));
    const byId = new Map(groups.map((g) => [g.id, g] as const));
    const scope = model.state().scope;
    trail = trailTo(scope.kind === 'group' && byId.has(scope.group) ? scope.group : undefined, trail, h);
    const columnId = (index: number): string => `polytag-column-${uid}-${index}`;
    const column = (index: number, label: string, entries: readonly ScopeEntry[], extra: readonly ScopeEntry[] = []): HTMLElement => {
      // role=list is stated: a list with its bullets removed loses it in some screen readers
      const ul = make('ul', { 'data-column': String(index), 'aria-label': label, role: 'list', id: columnId(index) });
      for (const g of [...extra, ...entries]) {
        const item = make('li');
        const b = scopeButton(g, indexOf.get(g)!);
        if (trail[index] === g.id) b.setAttribute('data-in-trail', 'true');
        if (h.kids.has(g.id)) {
          b.setAttribute('data-has-children', 'true');
          b.setAttribute('aria-expanded', String(trail[index] === g.id));
          if (trail[index] === g.id) b.setAttribute('aria-controls', columnId(index + 1));
        }
        item.append(b);
        ul.append(item);
      }
      // roving tabindex: one Tab stop per column, the group in the trail, else the first
      const stops = [...ul.querySelectorAll<HTMLElement>('button[data-scope]')];
      const stop = stops.find((b) => b.getAttribute('data-in-trail') === 'true') ?? stops[0];
      for (const b of stops) b.tabIndex = b === stop ? 0 : -1;
      return ul;
    };
    const entriesOf = (list: readonly string[]): ScopeEntry[] => list.map((id) => byId.get(id)!).filter(Boolean);
    const wrap = make('div', { 'data-columns': '' });
    wrap.append(column(0, 'Groups', entriesOf(h.roots), fixed));
    trail.forEach((id, i) => {
      const children = h.kids.get(id);
      if (children?.length) {
        const name = byId.get(id)?.label ?? id;
        const parent = i > 0 ? (byId.get(trail[i - 1]!)?.label ?? trail[i - 1]) : undefined;
        wrap.append(column(i + 1, parent ? `${name}, in ${parent}` : name, entriesOf(children))); // "Fruit, in Food"
      }
    });
    holder.append(wrap);
  };
  let custom: NavigatorHandle | undefined;
  const drawNavigator = (): void => {
    if (!nav) return;
    if (options.navigator) {
      // a navigator of the caller's: made once, then told of each change
      if (custom) custom.update();
      else {
        nav.setAttribute('data-surface', 'custom');
        custom = options.navigator(nav, model);
      }
      return;
    }
    const surface = surfaceFor(model.view.navigator?.surface, options.profile);
    nav.setAttribute('data-surface', surface);
    entries = [...model.scopes()];
    const indexOf = new Map(entries.map((s, i) => [s, i] as const));
    const fixed = entries.slice(0, 2);
    const groups = entries.slice(2);
    const holder = make('div');
    let panels: ReturnType<typeof facetPanels> = [];
    if (surface === 'groupChips') {
      const row = make('div', { role: 'group' });
      for (const s of entries) row.append(scopeButton(s, indexOf.get(s)!));
      holder.append(row);
    } else if (surface === 'columns') {
      drawColumns(holder, fixed, groups, indexOf);
    } else if (surface === 'tree') {
      // the same parents as the columns; a tree shows each group once, under its first parent
      const lookup = parentLookup(groups.map((g) => g.id), model.groups());
      const parentOf = (id: string): string | undefined => lookup(id)[0];
      const kids = new Map<string | undefined, ScopeEntry[]>();
      for (const g of groups) {
        const p = parentOf(g.id);
        const list = kids.get(p);
        if (list) list.push(g);
        else kids.set(p, [g]);
      }
      const li = (g: ScopeEntry, depth: number): HTMLElement => {
        const item = make('li');
        item.append(scopeButton(g, indexOf.get(g)!));
        if (kids.has(g.id)) item.append(build(g.id, depth + 1));
        return item;
      };
      const build = (parent: string | undefined, depth: number): HTMLElement => {
        const ul = make('ul');
        if (depth > 200) {
          // very deep: the rest of the subtree is listed flat rather than dropped
          const stack = [...(kids.get(parent) ?? [])].reverse();
          while (stack.length) {
            const g = stack.pop()!;
            const item = make('li');
            item.append(scopeButton(g, indexOf.get(g)!));
            ul.append(item);
            stack.push(...[...(kids.get(g.id) ?? [])].reverse());
          }
          return ul;
        }
        for (const g of kids.get(parent) ?? []) ul.append(li(g, depth));
        return ul;
      };
      const head = make('ul');
      for (const s of fixed) {
        const item = make('li');
        item.append(scopeButton(s, indexOf.get(s)!));
        head.append(item);
      }
      holder.append(head, build(undefined, 0));
    } else if ((panels = facetPanels()).length > 0) {
      // one panel per space (ADR 0005): any value within a panel, every panel with a choice
      const head = make('ul');
      // All, Unfiled, and the group scope when one is set (by a saved view, a command): what narrows the list is always shown
      const current = model.state().scope;
      const shownScopes = [...fixed, ...groups.filter((g) => sameScope(g.scope, current))];
      for (const s of shownScopes) {
        const item = make('li');
        item.append(scopeButton(s, indexOf.get(s)!));
        head.append(item);
      }
      holder.append(head);
      for (const panel of panels) {
        const section = make('section', { 'data-facet': panel.space, role: 'group', 'aria-label': panel.label });
        const title = make('div', { 'data-facet-title': '' });
        title.append(make('span', {}, panel.label));
        if (panel.active) title.append(make('button', { type: 'button', 'data-facet-clear': panel.space, 'aria-label': `Clear ${panel.label}` }, 'Clear'));
        const ul = make('ul');
        for (const v of panel.values) {
          const b = make('button', { type: 'button', 'data-facet-space': panel.space, 'data-facet-value': v.id, 'aria-pressed': String(v.selected) }, `${v.label} (${v.count})`);
          if (v.count === 0 && !v.selected) b.disabled = true; // shown, so the panel keeps its shape, but nothing to narrow to
          const item = make('li');
          item.append(b);
          ul.append(item);
        }
        section.append(title, ul);
        holder.append(section);
      }
    } else {
      const ul = make('ul');
      for (const s of entries) {
        const item = make('li');
        item.append(scopeButton(s, indexOf.get(s)!));
        ul.append(item);
      }
      holder.append(ul);
    }
    nav.replaceChildren(...holder.childNodes);
  };

  // ---- the inspector ----
  const chipsOf = (chips: readonly Chip[]): HTMLElement => {
    const wrap = make('span', { 'data-chips': '' });
    for (const c of chips) wrap.append(make('span', { 'data-chip': c.group, 'data-kind': c.kind }, c.label));
    return wrap;
  };
  const shownFields = (): string[] => {
    const f = model.view.fields;
    if (!f) return [];
    const hidden = new Set(f.hidden ?? []);
    return f.order.filter((k) => !hidden.has(k));
  };
  const fieldsOf = (row: ItemRow<R>): HTMLElement | undefined => {
    const keys = shownFields();
    const dl = make('dl');
    for (const k of keys) {
      if (!Object.hasOwn(row.record, k)) continue;
      const v = (row.record as Record<string, unknown>)[k];
      if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') continue;
      const text = String(v);
      dl.append(make('dt', {}, k), make('dd', {}, text.length > FIELD_MAX ? `${text.slice(0, FIELD_MAX)}…` : text));
    }
    return dl.childElementCount ? dl : undefined;
  };
  const drawInspector = (): void => {
    if (!inspector) return;
    const sections = model.view.inspector === false || model.view.inspector === undefined ? ['fields', 'memberships'] : model.view.inspector.sections;
    const active = doc.activeElement;
    const focusTag = active && inspectorBody.contains(active) ? active.getAttribute('data-tag') : null;
    const sel = model.selection();
    const inspected = model.inspected();
    const parts: Node[] = [];
    if (sel.count === 0) parts.push(make('p', { 'data-empty': '' }, 'Select an item to see it and tag it.'));
    else {
      // the count is said once: by the live region (on change) and the list head ("3 of 12 selected", or "not shown"); not again here
      const list = make('ul', { 'data-inspected-list': '' });
      for (const row of inspected.slice(0, INSPECTED_MAX)) {
        const li = make('li', { 'data-inspected': row.id });
        li.append(make('strong', { 'data-title': '' }, row.label));
        if (sections.includes('memberships')) li.append(chipsOf(row.chips));
        if (sections.includes('fields')) {
          const dl = fieldsOf(row);
          if (dl) li.append(dl);
        }
        list.append(li);
      }
      if (inspected.length > INSPECTED_MAX) list.append(make('li', { 'data-more': '' }, `and ${inspected.length - INSPECTED_MAX} more`));
      parts.push(list);
    }
    if (sections.includes('memberships')) {
      const tags = make('div', { role: 'group', 'aria-label': 'Tags' });
      for (const t of model.tagging().filter((x) => !x.smart)) {
        const b = make('button', { type: 'button', 'data-tag': t.group, 'aria-pressed': t.state === 'all' ? 'true' : t.state === 'some' ? 'mixed' : 'false', 'data-delta': t.delta, title: t.delta }, t.label);
        const toggle = model.commands().find((c) => c.id === 'toggle-tag');
        const off = sel.count > 0 && toggle !== undefined && !toggle.enabled;
        b.disabled = sel.count === 0 || off;
        if (off && toggle.reason) b.title = toggle.reason;
        tags.append(b);
      }
      parts.push(tags);
    }
    addBox.hidden = !sections.includes('memberships');
    for (const control of addBox.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')) control.disabled = !model.commands().some((c) => c.id === 'tag-new' && c.enabled);
    inspectorBody.replaceChildren(...parts);
    if (focusTag !== null) {
      const again = [...inspectorBody.querySelectorAll<HTMLElement>('[data-tag]')].find((n) => n.getAttribute('data-tag') === focusTag);
      if (again && !(again as HTMLButtonElement).disabled) again.focus();
    }
  };

  const draw = (): void => {
    if (!alive) return;
    const state = model.state();
    // the box follows what the model has, unless what is in it is what the shell itself just sent
    if (filter.value !== state.filterText && state.filterText !== lastDispatchedFilter) filter.value = state.filterText;
    else if (filter.value !== state.filterText && doc.activeElement !== filter && !composing) filter.value = state.filterText;
    lastDispatchedFilter = state.filterText;
    const active = doc.activeElement;
    const focusScope = active && nav?.contains(active) ? active.getAttribute('data-scope') : null;
    const focusColumn = active && nav?.contains(active) ? (active.closest('[data-column]')?.getAttribute('data-column') ?? null) : null;
    const inNav = active && nav?.contains(active) ? active : null;
    const focusFacet = inNav?.hasAttribute('data-facet-value') ? { space: inNav.getAttribute('data-facet-space'), value: inNav.getAttribute('data-facet-value') } : null;
    const focusClear = inNav?.getAttribute('data-facet-clear') ?? null;
    drawNavigator();
    if (focusScope !== null) {
      // a group drawn in two columns (a diamond): the copy in the column that had the focus
      const same = [...(nav?.querySelectorAll<HTMLElement>('[data-scope]') ?? [])].filter((n) => n.getAttribute('data-scope') === focusScope);
      (same.find((n) => n.closest('[data-column]')?.getAttribute('data-column') === focusColumn) ?? same[0])?.focus();
    }
    const navButtons = (): HTMLElement[] => [...(nav?.querySelectorAll<HTMLElement>('button') ?? [])];
    const firstEnabledIn = (space: string | null): HTMLElement | undefined => navButtons().find((n) => n.getAttribute('data-facet-space') === space && !(n as HTMLButtonElement).disabled);
    if (focusFacet) {
      // a value toggled off may now be disabled (nothing to show): focus stays in its panel
      const same = navButtons().find((n) => n.getAttribute('data-facet-space') === focusFacet.space && n.getAttribute('data-facet-value') === focusFacet.value);
      (same && !(same as HTMLButtonElement).disabled ? same : firstEnabledIn(focusFacet.space))?.focus();
    }
    // the Clear button goes with the last choice: focus stays in its panel
    if (focusClear !== null) (navButtons().find((n) => n.getAttribute('data-facet-clear') === focusClear) ?? firstEnabledIn(focusClear))?.focus();
    drawInspector();
  };

  let adding = false; // a tag-new write is in flight
  const addTag = (): void => {
    const sent = newTagInput.value;
    const name = sent.trim();
    if (!name || adding) return; // one press, one tag, even while the write is in flight
    adding = true;
    whenDone(model.dispatch('tag-new', { name }), (result) => {
      adding = false;
      if (result.ok && newTagInput.value === sent) newTagInput.value = ''; // text typed meanwhile stays
    });
  };

  let composing = false;
  const sendFilter = (): void => {
    lastDispatchedFilter = filter.value;
    model.dispatch('set-filter', { text: filter.value });
  };

  const onClick = (event: Event): void => {
    const target = event.target as Element | null;
    if (!alive || !target || typeof target.closest !== 'function') return;
    const value = target.closest('button[data-facet-value]');
    if (value && nav?.contains(value) && !(value as HTMLButtonElement).disabled) {
      model.dispatch('toggle-facet', { space: value.getAttribute('data-facet-space'), value: value.getAttribute('data-facet-value') });
      return;
    }
    const clear = target.closest('button[data-facet-clear]');
    if (clear && nav?.contains(clear)) {
      model.dispatch('clear-facets', { space: clear.getAttribute('data-facet-clear') });
      return;
    }
    const scope = target.closest('button[data-scope]');
    if (scope && nav?.contains(scope)) {
      const entry = entries[Number(scope.getAttribute('data-scope-index'))];
      const col = scope.closest('[data-column]');
      if (entry && col) {
        // Miller columns: the trail is cut at the column clicked in, then goes through the group clicked
        const k = Number(col.getAttribute('data-column'));
        trail = entry.scope.kind === 'group' ? [...trail.slice(0, k), entry.scope.group] : [];
      }
      if (entry && !sameScope(entry.scope, model.state().scope)) model.dispatch('set-scope', { scope: entry.scope });
      else if (entry && col) draw();
      return;
    }
    const tag = target.closest('button[data-tag]');
    if (tag && inspector?.contains(tag) && !(tag as HTMLButtonElement).disabled) {
      model.dispatch('toggle-tag', { group: tag.getAttribute('data-tag') });
      return;
    }
    if (target.closest('button[data-add-tag]') && inspector?.contains(target)) addTag();
  };
  const onInput = (event: Event): void => {
    if (event.target !== filter) return;
    if ((event as InputEvent).isComposing || composing) return; // half-composed text is not a filter
    sendFilter();
  };
  const onCompositionStart = (event: Event): void => {
    if (event.target === filter) composing = true;
  };
  const onCompositionEnd = (event: Event): void => {
    if (event.target !== filter) return;
    composing = false;
    sendFilter();
  };
  const enabled = (id: string): boolean => model.commands().some((c) => c.id === id && c.enabled);
  const onKeydown = (event: Event): void => {
    const e = event as KeyboardEvent;
    if (!alive || typeof e.key !== 'string' || e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && inspector && (e.target as Element | null)?.hasAttribute?.('data-new-tag')) {
      e.preventDefault();
      addTag();
      return;
    }
    // Miller columns: Up and Down within a column, Right into the next column, Left back to the parent
    const inColumn = (e.target as Element | null)?.closest?.('[data-column]');
    if (inColumn && nav?.contains(inColumn) && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      const buttons = (ul: Element | null | undefined): HTMLElement[] => [...(ul?.querySelectorAll<HTMLElement>('button[data-scope]') ?? [])];
      const here = buttons(inColumn);
      const i = here.indexOf(e.target as HTMLElement);
      const k = Number(inColumn.getAttribute('data-column'));
      const next = (n: number): Element | null => nav.querySelector(`[data-column="${n}"]`);
      let to: HTMLElement | undefined;
      if (e.key === 'ArrowDown') to = here[Math.min(here.length - 1, i + 1)];
      else if (e.key === 'ArrowUp') to = here[Math.max(0, i - 1)];
      else if (e.key === 'ArrowRight') {
        const target = e.target as HTMLElement;
        if (target.getAttribute('data-has-children') === 'true') {
          if (target.getAttribute('data-in-trail') !== 'true') target.click(); // open it first
          to = buttons(next(k + 1))[0];
        }
      } else if (k > 0) to = buttons(next(k - 1)).find((b) => b.getAttribute('data-in-trail') === 'true');
      if (to) {
        e.preventDefault();
        to.focus();
      }
      return;
    }
    // the layout handles its own keys inside its pane; the rest of the shell gets the same three
    if (host.contains(e.target as Node) || isTextTarget(e.target)) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z' && enabled('revert')) {
      e.preventDefault();
      model.dispatch('revert');
    } else if (mod && e.key.toLowerCase() === 'a' && enabled('select-all')) {
      e.preventDefault();
      model.dispatch('select-all');
    } else if (e.key === 'Escape' && enabled('clear-selection')) model.dispatch('clear-selection');
  };

  // the layout first; then everything, undone together if the first draw throws
  const layout: LayoutHandle = renderLayout(host, model, options.layout);
  try {
    el.replaceChildren(root);
    draw();
  } catch (error) {
    custom?.destroy();
    layout.destroy();
    el.replaceChildren();
    throw error;
  }
  el.addEventListener('click', onClick);
  el.addEventListener('input', onInput);
  el.addEventListener('compositionstart', onCompositionStart);
  el.addEventListener('compositionend', onCompositionEnd);
  el.addEventListener('keydown', onKeydown);
  // the roving stop follows the focus, so Shift+Tab and Tab come back to where the user was in the column
  const onFocusin = (e: Event): void => {
    const target = e.target as HTMLElement | null;
    const ul = target?.closest?.('[data-column]');
    if (!ul || !nav?.contains(ul) || !target?.matches('button[data-scope]')) return;
    for (const b of ul.querySelectorAll<HTMLElement>('button[data-scope]')) b.tabIndex = b === target ? 0 : -1;
  };
  el.addEventListener('focusin', onFocusin);
  const off = model.subscribe(draw);
  const handle: ShellHandle = {
    destroy() {
      if (!alive) return;
      alive = false;
      off();
      custom?.destroy();
      layout.destroy();
      el.removeEventListener('click', onClick);
      el.removeEventListener('input', onInput);
      el.removeEventListener('compositionstart', onCompositionStart);
      el.removeEventListener('compositionend', onCompositionEnd);
      el.removeEventListener('keydown', onKeydown);
      el.removeEventListener('focusin', onFocusin);
      el.replaceChildren();
      if (mountedShells.get(el) === handle) mountedShells.delete(el);
    },
  };
  mountedShells.set(el, handle);
  return handle;
}
