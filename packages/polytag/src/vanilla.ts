/**
 * `polytag/vanilla`: zodal-groups' own navigators in polytag's shell (i2mint/polytag#3, ADR 0006).
 * Tag-aware: it imports `@zodal/groups-core` and the optional peers `@zodal/groups-ui-vanilla` (and,
 * through it, `@zodal/groups-ui`).
 *
 * ```ts
 * import '@zodal/groups-ui-vanilla/styles.css'; // lays the columns out side by side, styles the tree
 * import { renderShell, createViewModel } from 'polytag/views';
 * import { groupsNavigator } from 'polytag/vanilla';
 * renderShell(el, model, { navigator: groupsNavigator() }); // the tree; { surface: 'columns' } for Miller columns
 * ```
 *
 * The navigator is built from what the view model already gives (its groups, with their `parents`,
 * and its scope), so it works over any port: the in-memory one `app.mount` builds, `taggedPort` over
 * a tagged collection, or yours. All items and Unfiled are above it; choosing a group goes to it;
 * a change of the data redraws it, keeping the path the user took; drag-and-drop is off (a write
 * goes through the model, never past it). The data may be looser than zodal-groups' profiles allow
 * (a cycle among the groups): an edge that would close a cycle is left out of the drawing, so the
 * group is listed where the cycle is entered, and a drawing that cannot be built keeps the last one.
 */
import { defineGroups, edgeId, nodeId, type Edge, type Groups, type Node, type ProfileName } from '@zodal/groups-core';
import { renderColumns, renderTree, type ColumnsRenderer, type TreeRenderer } from '@zodal/groups-ui-vanilla';
import { hierarchyOf, parentLookup } from './views/navigation.js';
import type { AsyncViewModel, GroupInfo, NavigatorHandle, NavigatorRenderer, Scope } from './views/index.js';

/** Options of {@link groupsNavigator}. */
export interface GroupsNavigatorOptions {
  /**
   * `tree` (the default) or `columns` (Miller columns: a column stack is a path, so a group under two
   * parents is never ambiguous). The columns of `@zodal/groups-ui-vanilla` 0.2 have no keyboard
   * support yet (i2mint/zodal-groups#74); the tree has it.
   */
  readonly surface?: 'columns' | 'tree';
  /** The profile the groups are read with. Default `polyhierarchy` (a group may be in several groups). */
  readonly profile?: ProfileName;
  /** Where a drawing that cannot be built goes (the last one stays). Default: `console.error`. */
  readonly onError?: (error: unknown) => void;
}

/** What changes the drawing: the groups, their labels and their parents. */
const signatureOf = (groups: readonly GroupInfo[]): string => groups.map((g) => `${g.id}\u0000${g.label ?? ''}\u0000${(g.parents ?? []).join('\u0001')}`).join('\u0002');

/**
 * The groups as a zodal-groups space: one node per group, one `contains` edge per parent, less the
 * edges that would close a cycle (walked from the top groups, in order: the edge back up is dropped).
 */
function groupsOf(groups: readonly GroupInfo[], profile: ProfileName): Groups {
  const ids = groups.map((g) => g.id);
  const h = hierarchyOf(ids, parentLookup(ids, groups));
  const kept: Edge[] = [];
  const keptIds = new Set<string>(); // a group listed twice under one parent is one edge
  const done = new Set<string>();
  const onPath = new Set<string>();
  for (const root of h.roots) {
    if (done.has(root)) continue;
    // iterative depth-first walk: an edge to a group on the current path closes a cycle
    const stack: { id: string; next: number }[] = [{ id: root, next: 0 }];
    onPath.add(root);
    while (stack.length) {
      const top = stack[stack.length - 1]!;
      const kids = h.kids.get(top.id) ?? [];
      if (top.next >= kids.length) {
        stack.pop();
        onPath.delete(top.id);
        done.add(top.id);
        continue;
      }
      const child = kids[top.next++]!;
      if (onPath.has(child)) continue; // the edge back up a cycle
      const id = `contains:${top.id}/${child}`;
      if (!keptIds.has(id)) {
        keptIds.add(id);
        kept.push({ id: edgeId(id), parent: nodeId(top.id), child: nodeId(child), kind: 'contains' } as Edge);
      }
      if (!done.has(child)) {
        onPath.add(child);
        stack.push({ id: child, next: 0 });
      }
    }
  }
  const nodes = groups.map((g) => ({ id: nodeId(g.id), ...(g.label !== undefined ? { label: g.label } : {}) }) as Node);
  return defineGroups({ profile, nodes, edges: kept });
}

/**
 * A navigator for `renderShell`'s `navigator` option, drawn by `@zodal/groups-ui-vanilla`
 * (`renderTree` or `renderColumns`) over the model's groups, with All items and Unfiled above it.
 */
export function groupsNavigator<R extends object = Record<string, unknown>>(options: GroupsNavigatorOptions = {}): NavigatorRenderer<R> {
  const surface = options.surface ?? 'tree';
  const profile = options.profile ?? 'polyhierarchy';
  const onError = options.onError ?? ((error: unknown) => console.error('polytag: the groups navigator could not be drawn', error));
  return (pane: HTMLElement, model: AsyncViewModel<R>): NavigatorHandle => {
    const doc = pane.ownerDocument;
    const make = (tag: string, attrs: Record<string, string>, text?: string): HTMLElement => {
      const n = doc.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
      if (text !== undefined) n.textContent = text;
      return n;
    };
    // All items and Unfiled: the scopes that are not groups, always one press away
    const fixed = make('div', { 'data-groups-navigator-scopes': '', role: 'group', 'aria-label': 'All or unfiled' });
    const all = make('button', { type: 'button', 'data-scope-kind': 'all' }, 'All items');
    const unfiled = make('button', { type: 'button', 'data-scope-kind': 'unfiled' }, 'Unfiled');
    fixed.append(all, unfiled);
    const host = make('div', { 'data-groups-navigator': surface });
    pane.replaceChildren(fixed, host);
    const go = (scope: Scope): void => {
      model.dispatch('set-scope', { scope }); // a scope object: a group named `(all)` stays a group
    };
    const onFixed = (event: Event): void => {
      const kind = (event.target as Element | null)?.closest?.('[data-scope-kind]')?.getAttribute('data-scope-kind');
      if (kind === 'all' || kind === 'unfiled') go({ kind });
    };
    fixed.addEventListener('click', onFixed);

    let signature = '';
    let groups: Groups | undefined;
    let renderer: ColumnsRenderer | TreeRenderer | undefined;
    /** The path the user took to the current group (columns), or the group the tree last selected. */
    let trail: string[] = [];
    let broken = false; // the groups as they are could not be drawn: no retry until they change
    let shown = ''; // the scope the drawing shows: `group:<id>`, `all`, `unfiled`
    const scopeKey = (s: Scope): string => (s.kind === 'group' ? `group:${s.group}` : s.kind);
    const choose = (id: string, path: readonly string[]): void => {
      trail = [...path];
      shown = `group:${id}`; // the drawing already shows the path it was chosen on
      const s = model.state().scope;
      if (!(s.kind === 'group' && s.group === id)) go({ kind: 'group', group: id });
    };
    const isPath = (path: readonly string[]): boolean => !!groups && path.every((id, i) => (i === 0 ? groups!.roots().includes(id as never) : groups!.children(path[i - 1]!).includes(id as never)));
    const build = (): void => {
      let next: Groups;
      try {
        next = groupsOf(model.groups(), profile);
      } catch (error) {
        broken = true;
        onError(error); // the last drawing stays
        return;
      }
      broken = false;
      const hadFocus = host.contains(doc.activeElement);
      // a tree keeps what the user opened (and its highlight) across a rebuild of the groups
      const kept = surface === 'tree' && renderer ? { expanded: (renderer as TreeRenderer).expanded(), selected: (renderer as TreeRenderer).selected() } : undefined;
      renderer?.destroy();
      host.replaceChildren();
      groups = next;
      renderer =
        surface === 'tree'
          ? renderTree(host, groups, {
              draggable: false,
              groupActivate: 'select',
              onSelect: (id) => choose(String(id), [String(id)]),
              label: 'Groups',
              ...(kept ? { initialExpanded: kept.expanded, ...(kept.selected !== undefined ? { initialSelected: kept.selected } : {}) } : {}),
            })
          : renderColumns(host, groups, { draggable: false, onSelect: (id, path) => choose(String(id), path.map(String)) });
      // the path the user took, kept across a redraw when it still holds
      if (surface === 'columns' && trail.length && isPath(trail)) (renderer as ColumnsRenderer).reveal(trail as never);
      shown = '';
      // focus stays in the navigator when it was there (the redrawn rows are new elements)
      if (hadFocus) (host.querySelector('[tabindex="0"]') as HTMLElement | null)?.focus();
    };
    const sync = (): void => {
      const s = model.state().scope;
      const key = scopeKey(s);
      all.setAttribute('aria-current', String(s.kind === 'all'));
      unfiled.setAttribute('aria-current', String(s.kind === 'unfiled'));
      if (key === shown) return;
      shown = key;
      if (surface === 'columns') {
        const target = s.kind === 'group' ? (trail[trail.length - 1] === s.group && isPath(trail) ? trail : (groups?.path(s.group)?.path.map(String) ?? [])) : [];
        trail = [...target];
        (renderer as ColumnsRenderer | undefined)?.reveal(target as never);
      } else if (!broken && renderer) {
        // a scope set from elsewhere: open the path to it and highlight it; one the tree cannot show clears the highlight
        const tree = renderer as TreeRenderer;
        trail = s.kind === 'group' ? [s.group] : [];
        if (s.kind !== 'group') tree.select(undefined);
        else if (tree.selected() !== s.group) {
          const path = groups?.path(s.group)?.path;
          if (!path || !tree.reveal(path)) tree.select(undefined);
        }
      }
    };
    const update = (): void => {
      const next = signatureOf(model.groups());
      if (next !== signature) {
        signature = next;
        build();
      }
      sync();
    };
    update();
    return {
      update,
      destroy() {
        fixed.removeEventListener('click', onFixed);
        renderer?.destroy();
        fixed.remove();
        host.remove();
      },
    };
  };
}
