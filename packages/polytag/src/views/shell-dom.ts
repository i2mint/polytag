/**
 * `renderShell`: the panes of a view (i2mint/polytag#3, slice S4), dependency-free and
 * tag-agnostic: a filter box, a **navigator** (the scopes of the model: All, Unfiled, each
 * group, with counts), the **layout** (`renderLayout`) and an **inspector** with tag controls,
 * composed as the lens's `shell` says (`single`: layout; `two-pane`: navigator + layout;
 * `three-pane`: + inspector, unless `inspector: false`).
 *
 * The navigator has the surfaces of `NavigatorSurfaceSchema`: `tree` (group ids with `/`
 * nest), `columns` (drawn as the tree: a second column per level is for a later slice),
 * `facets` (a flat list with counts) and `groupChips` (a row of toggle chips); `auto` picks by
 * the `profile` option (filesystem and nested tags: tree; polyhierarchy, thesaurus and
 * taxonomy: columns; anything else: facets).
 *
 * The inspector shows the selected items (their fields and their chips), one tag button per
 * assignable tag (`aria-pressed` true / false / `mixed` for some of the selection, with what a
 * press does as its title), and a box to make a new tag and file the selection under it. A
 * computed (smart) group is shown on a chip but has no button.
 *
 * Everything the data supplies goes in as text. Focus survives a redraw. One shell per element.
 *
 * Tag-agnostic: no `@zodal/groups-*` import (it draws what `ViewModel` gives).
 */

import { renderLayout, type LayoutHandle } from './layout-dom.js';
import type { Chip, ItemRow, ScopeEntry, ViewModel } from './model.js';

export interface RenderShellOptions<R extends object = Record<string, unknown>> {
  /** The profile of the group space (`filesystem`, `polyhierarchy`, `flatTags`...): what `navigator: auto` follows. */
  readonly profile?: string;
  /** Passed to `renderLayout`. */
  readonly layout?: Parameters<typeof renderLayout<R>>[2];
}

export interface ShellHandle {
  destroy(): void;
}

type Surface = 'tree' | 'columns' | 'facets' | 'groupChips';
const mountedShells = new WeakMap<Element, ShellHandle>();

const surfaceFor = (requested: string | undefined, profile: string | undefined): Surface => {
  if (requested === 'tree' || requested === 'columns' || requested === 'facets' || requested === 'groupChips') return requested;
  if (profile === 'filesystem' || profile === 'nestedTags') return 'tree';
  if (profile === 'polyhierarchy' || profile === 'thesaurus' || profile === 'taxonomy') return 'columns';
  return 'facets';
};

/** Draw the shell of `model` into `el`. */
export function renderShell<R extends object>(el: Element, model: ViewModel<R>, options: RenderShellOptions<R> = {}): ShellHandle {
  mountedShells.get(el)?.destroy();
  const doc = el.ownerDocument;
  let alive = true;
  let typedTag = '';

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
  root.append(top, ...(nav ? [nav] : []), host, ...(inspector ? [inspector] : []));

  // ---- the navigator ----
  const scopeButton = (s: ScopeEntry, current: string): HTMLElement => {
    const b = make('button', { type: 'button', 'data-scope': s.id }, `${s.label} (${s.count})`);
    if (s.id === current) b.setAttribute('aria-current', 'true');
    return b;
  };
  const currentScopeId = (): string => {
    const sc = model.state().scope;
    return sc.kind === 'group' ? sc.group : sc.kind === 'unfiled' ? '(unfiled)' : '(all)';
  };
  const drawNavigator = (): void => {
    if (!nav) return;
    const surface = surfaceFor(model.view.navigator?.surface, options.profile);
    nav.setAttribute('data-surface', surface);
    const scopes = model.scopes();
    const current = currentScopeId();
    const fixed = scopes.slice(0, 2);
    const groups = scopes.slice(2);
    const holder = make('div');
    if (surface === 'groupChips') {
      const row = make('div', { role: 'group', 'aria-label': 'Groups' });
      for (const s of scopes) row.append(scopeButton(s, current));
      holder.append(row);
    } else if (surface === 'tree' || surface === 'columns') {
      const ids = new Set(groups.map((g) => g.id));
      const parentOf = (id: string): string | undefined => {
        for (let at = id.lastIndexOf('/'); at > 0; at = id.lastIndexOf('/', at - 1)) if (ids.has(id.slice(0, at))) return id.slice(0, at);
        return undefined;
      };
      const kids = new Map<string | undefined, ScopeEntry[]>();
      for (const g of groups) kids.set(parentOf(g.id), [...(kids.get(parentOf(g.id)) ?? []), g]);
      const build = (parent: string | undefined, depth: number): HTMLElement => {
        const ul = make('ul', depth === 0 ? {} : { role: 'group' });
        for (const g of kids.get(parent) ?? []) {
          const li = make('li');
          li.append(scopeButton(g, current));
          if (kids.has(g.id) && depth < 32) li.append(build(g.id, depth + 1));
          ul.append(li);
        }
        return ul;
      };
      const top2 = make('ul');
      for (const s of fixed) {
        const li = make('li');
        li.append(scopeButton(s, current));
        top2.append(li);
      }
      holder.append(top2, build(undefined, 0));
    } else {
      const ul = make('ul');
      for (const s of scopes) {
        const li = make('li');
        li.append(scopeButton(s, current));
        ul.append(li);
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
  const fieldsOf = (row: ItemRow<R>): HTMLElement => {
    const dl = make('dl');
    for (const [k, v] of Object.entries(row.record as Record<string, unknown>)) {
      if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') continue;
      dl.append(make('dt', {}, k), make('dd', {}, String(v)));
    }
    return dl;
  };
  const drawInspector = (): void => {
    if (!inspector) return;
    const sections = model.view.inspector === false || model.view.inspector === undefined ? ['fields', 'memberships'] : model.view.inspector.sections;
    typedTag = inspector.querySelector<HTMLInputElement>('input[data-new-tag]')?.value ?? typedTag;
    const active = doc.activeElement;
    const focusTag = active && inspector.contains(active) ? (active.getAttribute('data-tag') ?? (active.hasAttribute('data-add-tag') ? '\u0000add' : active.hasAttribute('data-new-tag') ? '\u0000new' : null)) : null;
    const inspected = model.inspected();
    const parts: Node[] = [make('h2', {}, 'Inspector')];
    if (inspected.length === 0) parts.push(make('p', { 'data-empty': '' }, 'Select an item to see it and tag it.'));
    else {
      const list = make('ul', { 'data-inspected-list': '' });
      for (const row of inspected) {
        const li = make('li', { 'data-inspected': row.id });
        li.append(make('strong', { 'data-title': '' }, row.label));
        if (sections.includes('memberships')) li.append(chipsOf(row.chips));
        if (sections.includes('fields')) li.append(fieldsOf(row));
        list.append(li);
      }
      parts.push(list);
    }
    if (sections.includes('memberships')) {
      const tags = make('div', { role: 'group', 'aria-label': 'Tags' });
      for (const t of model.tagging().filter((x) => !x.smart)) {
        const b = make('button', { type: 'button', 'data-tag': t.group, 'aria-pressed': t.state === 'all' ? 'true' : t.state === 'some' ? 'mixed' : 'false', 'data-delta': t.delta, title: t.delta }, t.label);
        b.disabled = inspected.length === 0;
        tags.append(b);
      }
      parts.push(tags);
      const add = make('div', { 'data-add': '' });
      const input = make('input', { type: 'text', 'data-new-tag': '', 'aria-label': 'New tag', placeholder: 'New tag' });
      input.value = typedTag;
      add.append(input, make('button', { type: 'button', 'data-add-tag': '' }, 'Add tag'));
      parts.push(add);
    }
    inspector.replaceChildren(...parts);
    if (focusTag !== null) {
      const again = focusTag === '\u0000add' ? inspector.querySelector<HTMLElement>('[data-add-tag]') : focusTag === '\u0000new' ? inspector.querySelector<HTMLElement>('[data-new-tag]') : [...inspector.querySelectorAll<HTMLElement>('[data-tag]')].find((n) => n.getAttribute('data-tag') === focusTag);
      if (again && !(again as HTMLButtonElement).disabled) again.focus();
    }
  };

  const draw = (): void => {
    if (!alive) return;
    const state = model.state();
    if (filter.value !== state.filterText && doc.activeElement !== filter) filter.value = state.filterText;
    // the focused scope button is replaced with the list: find it again
    const active = doc.activeElement;
    const focusScope = active && nav?.contains(active) ? active.getAttribute('data-scope') : null;
    drawNavigator();
    if (focusScope !== null) [...(nav?.querySelectorAll<HTMLElement>('[data-scope]') ?? [])].find((n) => n.getAttribute('data-scope') === focusScope)?.focus();
    drawInspector();
  };

  const addTag = (): void => {
    const input = inspector?.querySelector<HTMLInputElement>('input[data-new-tag]');
    const name = (input?.value ?? '').trim();
    if (!name) return;
    const result = model.dispatch('tag-new', { name });
    if (result.ok) {
      typedTag = '';
      const fresh = inspector?.querySelector<HTMLInputElement>('input[data-new-tag]');
      if (fresh) fresh.value = '';
    }
  };

  const onClick = (event: Event): void => {
    const target = event.target as Element | null;
    if (!alive || !target || typeof target.closest !== 'function') return;
    const scope = target.closest('button[data-scope]');
    if (scope && nav?.contains(scope)) {
      model.dispatch('set-scope', { group: scope.getAttribute('data-scope') });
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
    if (event.target === filter) model.dispatch('set-filter', { text: filter.value });
  };
  const onKeydown = (event: Event): void => {
    const e = event as KeyboardEvent;
    if (e.key === 'Enter' && !e.isComposing && inspector && (e.target as Element | null)?.hasAttribute?.('data-new-tag')) {
      e.preventDefault();
      addTag();
    }
  };

  // the layout first: if it throws, nothing is left attached
  const layout: LayoutHandle = renderLayout(host, model, options.layout);
  el.replaceChildren(root);
  draw();
  el.addEventListener('click', onClick);
  el.addEventListener('input', onInput);
  el.addEventListener('keydown', onKeydown);
  const off = model.subscribe(draw);
  const handle: ShellHandle = {
    destroy() {
      if (!alive) return;
      alive = false;
      off();
      layout.destroy();
      el.removeEventListener('click', onClick);
      el.removeEventListener('input', onInput);
      el.removeEventListener('keydown', onKeydown);
      el.replaceChildren();
      if (mountedShells.get(el) === handle) mountedShells.delete(el);
    },
  };
  mountedShells.set(el, handle);
  return handle;
}
