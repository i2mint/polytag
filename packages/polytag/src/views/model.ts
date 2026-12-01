/**
 * The headless view model (i2mint/polytag#3, slice S1): everything a view of a tagged
 * collection does that is not drawing, behind one interface, so every layout and every
 * renderer is tested by the same contract (`tests/contract/view-contract.ts`).
 *
 * A **`CollectionPort`** is the model's whole view of the data: items, their memberships as
 * chips, the groups, and the writes (tag, untag, create, delete, revert), each returning
 * what succeeded, what failed and why (already worded for a person), and an inverse that
 * `revert` takes back. The port is tag-agnostic: a groups-collection adapter, an in-memory
 * one for tests, or anything else fills it. The model never imports `@zodal/groups-*`.
 *
 * A **`ViewModel`** is built from a port and a `ViewConfig` (the lens). It holds the state a
 * lens does not: scope (a group, `unfiled`, or everything), the text filter, the selection
 * (an id set, or "everything matching"), staged messages. Everything a user can do is a
 * **command** shaped like acture's `CommandRecord` (`{ id, label, enabled, reason?, destructive? }`),
 * run with `dispatch(id, args)`; undo is the app's history running `revert` on the inverse a
 * command returned (the model keeps no stack).
 *
 * Tag-agnostic: nothing here knows what a group space is beyond ids, labels and families.
 */

import { type SavedView, type ViewConfig, SavedViewSchema } from './config.js';

/** Where a membership comes from; only a static one can be removed from here. */
export type MembershipKind = 'static' | 'smart' | 'inherited';

/** One chip on an item: a group it is in. */
export interface Chip {
  readonly group: string;
  readonly label: string;
  readonly kind: MembershipKind;
  readonly removable: boolean;
}

/** A group the collection has. */
export interface GroupInfo {
  readonly id: string;
  readonly label?: string;
  /** The family the group is a tag of (`status`); an exclusive family allows one tag per item. */
  readonly family?: string;
  /** A smart (computed) group: shown, never assigned by hand. */
  readonly smart?: boolean;
}

/** Why one item of a write was not done, worded for a person. */
export interface PortFailure {
  readonly id: string;
  readonly code: string;
  readonly message: string;
  readonly fix?: string;
}

/** What a write did. `inverse` is opaque: only `revert` reads it. */
export interface WriteResult {
  readonly ok: boolean;
  /** The ids (items, or a new group) the write was applied to. */
  readonly succeeded: readonly string[];
  readonly failed: readonly PortFailure[];
  readonly inverse?: unknown;
}

/** The model's whole view of the data. */
export interface CollectionPort<R extends object = Record<string, unknown>> {
  list(): readonly R[];
  idOf(record: R): string;
  /** The text the item is known by. Default: the id. */
  labelOf?(record: R): string;
  /** Every group the item is in, as chips. */
  memberships(id: string): readonly Chip[];
  groups(): readonly GroupInfo[];
  tag(ids: readonly string[], group: string): WriteResult;
  untag(ids: readonly string[], group: string): WriteResult;
  /** A new group (tag) with this name; `succeeded` has its id. */
  createGroup(name: string): WriteResult;
  /** A new item, in these groups. `succeeded` has its id. */
  createItem(record: Partial<R>, options: { readonly groups: readonly string[] }): WriteResult;
  /** Delete items everywhere (not the same as taking them out of a group). */
  deleteItems(ids: readonly string[]): WriteResult;
  revert(inverse: unknown): WriteResult;
}

/** A scope: everything, what is in no group, or one group. */
export type Scope = { readonly kind: 'all' } | { readonly kind: 'unfiled' } | { readonly kind: 'group'; readonly group: string };

export interface ScopeEntry {
  readonly id: string;
  readonly label: string;
  readonly scope: Scope;
  readonly count: number;
}

/** One row: an item as the layouts draw it. */
export interface ItemRow<R extends object = Record<string, unknown>> {
  readonly id: string;
  readonly label: string;
  readonly record: R;
  readonly chips: readonly Chip[];
  readonly selected: boolean;
}

export type TriState = 'none' | 'some' | 'all';

export interface SelectionState {
  /** `ids`: these items. `query`: everything matching the scope and filter, now and as they change. */
  readonly mode: 'ids' | 'query';
  readonly ids: readonly string[];
  readonly count: number;
  /** The header checkbox, over the rows now shown. */
  readonly header: TriState;
  /** Selected items the filter hides (`keep-visible` keeps them selected). */
  readonly hiddenSelectedCount: number;
  /** What a screen reader hears. */
  readonly liveText: string;
}

export interface TagState {
  readonly group: string;
  readonly label: string;
  readonly state: TriState;
  /** What choosing it does: `add X to 3 items`, `remove X from 5 items`. */
  readonly delta: string;
  readonly smart: boolean;
}

/** Shaped like acture's `CommandRecord`. */
export interface CommandInfo {
  readonly id: string;
  readonly label: string;
  readonly enabled: boolean;
  /** Why it is not enabled. */
  readonly reason?: string;
  readonly destructive?: boolean;
  readonly shortcut?: string;
}

export interface Message {
  readonly kind: 'violation' | 'error' | 'info';
  readonly text: string;
  readonly fix?: string;
  readonly ids?: readonly string[];
}

export interface CommandResult {
  readonly ok: boolean;
  readonly messages: readonly Message[];
  /** What `revert` takes back; present when something changed. */
  readonly inverse?: unknown;
}

export interface ViewState {
  readonly scope: Scope;
  readonly filterText: string;
  readonly messages: readonly Message[];
}

export interface ViewModel<R extends object = Record<string, unknown>> {
  readonly view: ViewConfig;
  state(): ViewState;
  /** The items in scope that match the filter. */
  items(): readonly ItemRow<R>[];
  /** Everything, Unfiled, and every group; Unfiled is always there. */
  scopes(): readonly ScopeEntry[];
  selection(): SelectionState;
  /** The selected rows the inspector shows (only those in view). */
  inspected(): readonly ItemRow<R>[];
  tagging(): readonly TagState[];
  commands(): readonly CommandInfo[];
  dispatch(id: string, args?: Readonly<Record<string, unknown>>): CommandResult;
  subscribe(listener: () => void): () => void;
  /** The state a link or a saved view carries (the lens, the scope and the text filter). Never an id of a local record. */
  toSavedView(name: string): SavedView;
  /** Take the scope and the text filter of a saved view. */
  applySavedView(saved: SavedView): void;
}

export interface ViewModelOptions {
  readonly scope?: Scope;
  readonly filterText?: string;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
/** The ids of the two scopes that are not groups; written to be unlikely as a group name. */
const UNFILED = '(unfiled)';
const ALL = '(all)';

const scopeId = (s: Scope): string => (s.kind === 'group' ? s.group : s.kind === 'all' ? ALL : UNFILED);

/** Build the model of one view over a port. */
export function createViewModel<R extends object = Record<string, unknown>>(
  port: CollectionPort<R>,
  view: ViewConfig,
  options: ViewModelOptions = {},
): ViewModel<R> {
  let scope: Scope = options.scope ?? { kind: 'all' };
  let filterText = options.filterText ?? '';
  let mode: 'ids' | 'query' = 'ids';
  let selectedIds = new Set<string>();
  let messages: readonly Message[] = [];
  const listeners = new Set<() => void>();
  const changed = (): void => listeners.forEach((l) => l());

  const labelOf = (r: R): string => port.labelOf?.(r) ?? port.idOf(r);
  const groupLabel = (id: string): string => port.groups().find((g) => g.id === id)?.label ?? id;
  const isStaticChip = (c: Chip): boolean => c.kind === 'static';

  const inScope = (id: string): boolean => {
    if (scope.kind === 'all') return true;
    const chips = port.memberships(id);
    if (scope.kind === 'unfiled') return !chips.some(isStaticChip);
    const wanted = scope.group;
    return chips.some((c) => c.group === wanted);
  };
  const matches = (r: R): boolean => {
    const needle = filterText.trim().toLowerCase();
    if (!needle) return true;
    const hay = [labelOf(r), ...Object.values(r as Record<string, unknown>).filter((v): v is string => typeof v === 'string')];
    return hay.some((h) => h.toLowerCase().includes(needle));
  };
  const row = (r: R): ItemRow<R> => {
    const id = port.idOf(r);
    return { id, label: labelOf(r), record: r, chips: port.memberships(id), selected: false };
  };
  const rows = (): ItemRow<R>[] => {
    const shown = port.list().filter((r) => inScope(port.idOf(r)) && matches(r)).map(row);
    return shown.map((r) => ({ ...r, selected: mode === 'query' || selectedIds.has(r.id) }));
  };
  const selectedAll = (): string[] => {
    if (mode === 'query') return rows().map((r) => r.id);
    const existing = new Set(port.list().map((r) => port.idOf(r)));
    return [...selectedIds].filter((id) => existing.has(id));
  };

  const selection = (): SelectionState => {
    const shown = rows();
    const ids = selectedAll();
    const visible = shown.filter((r) => r.selected).length;
    const header: TriState = visible === 0 ? 'none' : visible === shown.length ? 'all' : 'some';
    const hidden = mode === 'query' ? 0 : ids.length - visible;
    const liveText =
      mode === 'query'
        ? `All ${plural(ids.length, 'matching item')} selected`
        : `${plural(ids.length, 'item')} selected${hidden ? `, ${hidden} hidden by the filter` : ''}`;
    return { mode, ids, count: ids.length, header, hiddenSelectedCount: hidden, liveText };
  };

  const scopeGroupIsStatic = (): boolean => {
    const s = scope;
    return s.kind === 'group' && !(port.groups().find((g) => g.id === s.group)?.smart ?? false);
  };

  const tagging = (): TagState[] => {
    const ids = selectedAll();
    return port
      .groups()
      .map((g): TagState => {
        const has = ids.filter((id) => port.memberships(id).some((c) => c.group === g.id && isStaticChip(c))).length;
        const state: TriState = ids.length === 0 || has === 0 ? 'none' : has === ids.length ? 'all' : 'some';
        const label = g.label ?? g.id;
        const delta = ids.length === 0 ? `select items to tag them ${label}` : state === 'all' ? `remove ${label} from ${plural(ids.length, 'item')}` : `add ${label} to ${plural(ids.length - has, 'item')}`;
        return { group: g.id, label, state, delta, smart: g.smart ?? false };
      });
  };

  const commands = (): CommandInfo[] => {
    const n = selectedAll().length;
    const needs = (what: string): { enabled: boolean; reason?: string } => (n > 0 ? { enabled: true } : { enabled: false, reason: `select items to ${what}` });
    return [
      { id: 'select-all', label: 'Select all matching', enabled: rows().length > 0, ...(rows().length ? {} : { reason: 'nothing to select' }), shortcut: 'Mod+A' },
      { id: 'clear-selection', label: 'Clear selection', enabled: n > 0, ...(n > 0 ? {} : { reason: 'nothing is selected' }), shortcut: 'Escape' },
      { id: 'select', label: 'Select items', enabled: true },
      { id: 'set-scope', label: 'Go to a group', enabled: true },
      { id: 'set-filter', label: 'Filter by text', enabled: true },
      { id: 'tag', label: 'Add a tag', ...needs('tag them') },
      { id: 'untag', label: 'Remove a tag', ...needs('untag them') },
      { id: 'toggle-tag', label: 'Toggle a tag on the selection', ...needs('tag them') },
      { id: 'tag-new', label: 'Add a new tag', ...needs('tag them') },
      { id: 'create-item', label: scope.kind === 'group' ? `New item in ${groupLabel(scope.group)}` : 'New item', enabled: true },
      scopeGroupIsStatic()
        ? { id: 'remove-from-scope', label: `Remove from ${groupLabel((scope as { group: string }).group)}`, ...needs('remove them') }
        : { id: 'remove-from-scope', label: 'Remove from this group', enabled: false, reason: 'only inside a group you can edit' },
      { id: 'delete', label: 'Delete items', destructive: true, ...needs('delete them') },
      { id: 'revert', label: 'Undo', enabled: true },
    ];
  };

  const messagesOf = (r: WriteResult, verb: string): Message[] => [
    ...r.failed.map((f): Message => ({ kind: f.code === 'violation' ? 'violation' : 'error', text: f.message, fix: f.fix, ids: [f.id] })),
    ...(r.ok && r.failed.length === 0 ? [] : r.succeeded.length ? [{ kind: 'info', text: `${verb}: ${plural(r.succeeded.length, 'item')} done, ${r.failed.length} not` } as Message] : []),
  ];

  const finish = (r: WriteResult, verb: string): CommandResult => {
    messages = messagesOf(r, verb);
    changed();
    return { ok: r.ok, messages, inverse: r.succeeded.length ? r.inverse : undefined };
  };
  const refuse = (text: string): CommandResult => {
    messages = [{ kind: 'error', text }];
    changed();
    return { ok: false, messages };
  };
  const groupArg = (args: Readonly<Record<string, unknown>>): string | undefined => (typeof args.group === 'string' ? args.group : undefined);

  const dispatch = (id: string, args: Readonly<Record<string, unknown>> = {}): CommandResult => {
    const cmd = commands().find((c) => c.id === id);
    if (!cmd) return refuse(`there is no command ${JSON.stringify(id)}`);
    if (!cmd.enabled) return refuse(cmd.reason ?? `${cmd.label} is not available now`);
    const ids = selectedAll();
    switch (id) {
      case 'select-all':
        mode = 'query';
        selectedIds = new Set();
        messages = [];
        changed();
        return { ok: true, messages };
      case 'clear-selection':
        mode = 'ids';
        selectedIds = new Set();
        messages = [];
        changed();
        return { ok: true, messages };
      case 'set-scope': {
        const g = groupArg(args);
        scope = g === ALL ? { kind: 'all' } : g === UNFILED ? { kind: 'unfiled' } : g ? { kind: 'group', group: g } : scope;
        mode = 'ids';
        selectedIds = new Set(); // a new scope is a new list: nothing carries over
        messages = [];
        changed();
        return { ok: true, messages };
      }
      case 'set-filter': {
        filterText = typeof args.text === 'string' ? args.text : '';
        if (mode === 'ids' && view.interaction.selectionAcrossFilter === 'drop') {
          const shown = new Set(rows().map((r) => r.id));
          selectedIds = new Set([...selectedIds].filter((i) => shown.has(i)));
        }
        messages = [];
        changed();
        return { ok: true, messages };
      }
      case 'select': {
        const wanted = Array.isArray(args.ids) ? args.ids.filter((i): i is string => typeof i === 'string') : [];
        const how = args.how === 'add' || args.how === 'toggle' ? args.how : 'replace';
        const shown = new Set(rows().map((r) => r.id));
        const base = mode === 'query' ? new Set(rows().map((r) => r.id)) : new Set(selectedIds);
        mode = 'ids';
        if (how === 'replace') selectedIds = new Set(wanted.filter((i) => shown.has(i)));
        else {
          selectedIds = base;
          for (const i of wanted.filter((x) => shown.has(x))) {
            if (how === 'toggle' && selectedIds.has(i)) selectedIds.delete(i);
            else selectedIds.add(i);
          }
        }
        messages = [];
        changed();
        return { ok: true, messages };
      }
      case 'tag':
      case 'untag': {
        const g = groupArg(args);
        if (!g) return refuse('say which tag');
        return finish(id === 'tag' ? port.tag(ids, g) : port.untag(ids, g), id === 'tag' ? 'Tag' : 'Untag');
      }
      case 'toggle-tag': {
        const g = groupArg(args);
        const t = tagging().find((x) => x.group === g);
        if (!g || !t) return refuse('say which tag');
        return finish(t.state === 'all' ? port.untag(ids, g) : port.tag(ids, g), 'Tag');
      }
      case 'tag-new': {
        const name = typeof args.name === 'string' ? args.name.trim() : '';
        if (!name) return refuse('a tag needs a name');
        const made = port.createGroup(name);
        if (!made.ok || made.succeeded.length === 0) return finish(made, 'New tag');
        const tagged = port.tag(ids, made.succeeded[0]!);
        return finish({ ...tagged, inverse: { createGroup: made.inverse, tag: tagged.inverse } }, 'Tag');
      }
      case 'create-item': {
        const record = (isRecord(args.record) ? args.record : {}) as Partial<R>;
        const groups = scope.kind === 'group' && scopeGroupIsStatic() ? [scope.group] : [];
        return finish(port.createItem(record, { groups }), 'New item');
      }
      case 'remove-from-scope': {
        const g = (scope as { group: string }).group;
        const r = port.untag(ids, g);
        mode = 'ids';
        selectedIds = new Set();
        return finish(r, 'Remove');
      }
      case 'delete': {
        const r = port.deleteItems(ids);
        mode = 'ids';
        selectedIds = new Set();
        return finish(r, 'Delete');
      }
      case 'revert': {
        if (args.inverse === undefined) return refuse('nothing to undo');
        return finish(port.revert(args.inverse), 'Undo');
      }
      default:
        return refuse(`${cmd.label} is not implemented`);
    }
  };

  const scopes = (): ScopeEntry[] => {
    const all = port.list().map((r) => port.idOf(r));
    const entry = (id: string, label: string, s: Scope, count: number): ScopeEntry => ({ id, label, scope: s, count });
    return [
      entry(ALL, 'All items', { kind: 'all' }, all.length),
      entry(UNFILED, 'Unfiled', { kind: 'unfiled' }, all.filter((id) => !port.memberships(id).some(isStaticChip)).length),
      ...port.groups().map((g) => entry(g.id, g.label ?? g.id, { kind: 'group', group: g.id }, all.filter((id) => port.memberships(id).some((c) => c.group === g.id)).length)),
    ];
  };

  return {
    view,
    state: () => ({ scope, filterText, messages }),
    items: rows,
    scopes,
    selection,
    inspected: () => rows().filter((r) => r.selected),
    tagging,
    commands,
    dispatch,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    toSavedView(name) {
      return SavedViewSchema.parse({
        name,
        viewConfig: view,
        ...(filterText ? { filter: { text: filterText } } : {}),
        scope: scope.kind === 'group' ? { group: scope.group, descendants: false, includeSmart: false } : scope.kind === 'unfiled' ? { group: UNFILED, descendants: false, includeSmart: false } : undefined,
      });
    },
    applySavedView(saved) {
      const g = saved.scope?.group;
      scope = g === undefined ? { kind: 'all' } : g === UNFILED ? { kind: 'unfiled' } : { kind: 'group', group: g };
      const f = saved.filter;
      filterText = isRecord(f) && typeof f.text === 'string' ? f.text : '';
      mode = 'ids';
      selectedIds = new Set();
      messages = [];
      changed();
    },
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
