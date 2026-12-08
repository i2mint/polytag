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
 * command returned (the model keeps no stack). A command that combines two writes (`tag-new`)
 * returns an inverse the model made itself, which only `revert` of this model understands.
 *
 * What the model reads from the port is cached until a command changes something, the port
 * says it changed (`subscribe`), or the caller says so (`refresh()`): a port with no
 * `subscribe` that changes behind the model's back needs `refresh()`.
 *
 * The text filter searches the item's label and the port's `searchText`, and goes into a
 * share link (`toSavedView`): do not put anything in it you would not put in a URL.
 *
 * Tag-agnostic: nothing here knows what a group space is beyond ids, labels and families.
 */

import { type TimelineEntry, type UndatedReason, timelineModel } from './timeline.js';
import { type SavedView, type SavedViewRecord, type TriageSource, type ViewConfig, SavedViewSchema, inlineSavedViews, resolveTriageSource } from './config.js';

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
  /**
   * The groups this group is in (a group inside a group, a tag under its family), when the port
   * knows them: the shell's tree and Miller columns nest by them (the tree under the first parent).
   * When no group has any, they nest by `/` in ids.
   */
  readonly parents?: readonly string[];
}

/** Why one item of a write was not done, worded for a person. */
export interface PortFailure {
  readonly id: string;
  readonly code: string;
  readonly message: string;
  readonly fix?: string;
}

/**
 * What a write did. `ok` is true exactly when nothing failed. `succeeded` holds the ids of the
 * items the write was applied to; a new group or item is `created`. `inverse` is opaque: only
 * `revert` reads it.
 */
export interface WriteResult {
  readonly ok: boolean;
  readonly succeeded: readonly string[];
  readonly failed: readonly PortFailure[];
  /** The id of the group or item the write made. */
  readonly created?: string;
  readonly inverse?: unknown;
}

/** A value now, or later. */
export type MaybePromise<T> = T | Promise<T>;

/**
 * The model's whole view of the data, when its writes may answer later (ADR 0004): reads are served
 * from what the port holds now, and an asynchronous port refreshes that and tells `subscribe`.
 * {@link CollectionPort} is the same with every write synchronous.
 */
export interface AsyncCollectionPort<R extends object = Record<string, unknown>> {
  list(): readonly R[];
  idOf(record: R): string;
  /** The text the item is known by. Default: the id. */
  labelOf?(record: R): string;
  /** Extra text the filter may match (never fields the user cannot see). Default: none. */
  searchText?(record: R): string;
  /** The value of a record's field a layout reads (a timeline's date). Default: `record[field]`. */
  fieldOf?(record: R, field: string): unknown;
  /** Every group the item is in, as chips. */
  memberships(id: string): readonly Chip[];
  groups(): readonly GroupInfo[];
  tag(ids: readonly string[], group: string): MaybePromise<WriteResult>;
  untag(ids: readonly string[], group: string): MaybePromise<WriteResult>;
  /** A new group (tag) with this name; `created` has its id. */
  createGroup(name: string): MaybePromise<WriteResult>;
  /** A new item, in these groups; `created` has its id. */
  createItem(record: Partial<R>, options: { readonly groups: readonly string[] }): MaybePromise<WriteResult>;
  /** Delete items everywhere (not the same as taking them out of a group). */
  deleteItems(ids: readonly string[]): MaybePromise<WriteResult>;
  /** Undo a write; its own inverse (a redo) is in the result. */
  revert(inverse: unknown): MaybePromise<WriteResult>;
  /**
   * Take `remove` groups off and put `add` on, for these ids, in ONE write with one inverse (a move
   * between columns). Optional: without it the model untags and then tags, and puts back what it
   * took off from an item the tag was refused for.
   */
  retag?(ids: readonly string[], change: { readonly remove: readonly string[]; readonly add: string }): MaybePromise<WriteResult>;
  /** See {@link CollectionPort.renameGroup}. */
  renameGroup?(group: string, name: string, options: { readonly by: 'id' | 'label' }): MaybePromise<WriteResult>;
  /** See {@link CollectionPort.mergeGroups}. */
  mergeGroups?(from: string, into: string): MaybePromise<WriteResult>;
  /**
   * The group spaces an item can be narrowed by, one facet each, read-only (ADR 0005): the space the
   * port writes and the others the data carries (a source, a kind). Optional: without it the view
   * has no facets.
   */
  facets?(): readonly PortFacet[];
  /** Vouch for an inverse this port made (the model otherwise takes back only inverses it handed out itself, so an app restoring its history after a reload says so here). */
  isInverse?(inverse: unknown): boolean;
  /**
   * Tell the model the data changed. Returns how to stop listening. Any notice drops the model's undo,
   * except one naming as `origin` a result this model already got back from its own write. A port
   * shared by several views tells all of them about each of its writes, best before that write
   * answers (in write order: the view that made it then sets its new undo from the result); a port
   * that can only tell afterwards names the result as `origin`.
   */
  subscribe?(listener: (change?: PortChange) => void): () => void;
}

/** One group space as a facet: its values (its groups) and, for an item, the values it has (the groups that contain it). */
export interface PortFacet {
  readonly space: string;
  readonly label?: string;
  readonly values: readonly { readonly id: string; readonly label?: string }[];
  /** The values item `id` has in this space. */
  of(id: string): readonly string[];
}

/** A facet as the view shows it: its values with counts, and which are chosen. */
export interface FacetPanel {
  readonly space: string;
  readonly label: string;
  /** Every value with the number of items it would show, given the scope, the text filter and the other facets' choices. */
  readonly values: readonly { readonly id: string; readonly label: string; readonly count: number; readonly selected: boolean }[];
  /** Some value of this facet is chosen. */
  readonly active: boolean;
}

/** The facets' choices: for each space, the values chosen. Items match ANY value of a space and EVERY space with a choice. */
export type FacetTerms = Readonly<Record<string, readonly string[]>>;

/** What a port says about a change: the result of the write of this port that made it, if one did. */
export interface PortChange {
  readonly origin?: WriteResult;
}

/** The model's whole view of the data, every write answering in the same tick. */
export interface CollectionPort<R extends object = Record<string, unknown>> extends AsyncCollectionPort<R> {
  tag(ids: readonly string[], group: string): WriteResult;
  untag(ids: readonly string[], group: string): WriteResult;
  createGroup(name: string): WriteResult;
  createItem(record: Partial<R>, options: { readonly groups: readonly string[] }): WriteResult;
  deleteItems(ids: readonly string[]): WriteResult;
  revert(inverse: unknown): WriteResult;
  retag?(ids: readonly string[], change: { readonly remove: readonly string[]; readonly add: string }): WriteResult;
  /**
   * Rename a group. `by: 'id'` (default) changes what the group is called everywhere it is written (a
   * tag in each item's file); `by: 'label'` changes only the shown name. `created` is the group's id after.
   */
  renameGroup?(group: string, name: string, options: { readonly by: 'id' | 'label' }): WriteResult;
  /** Put everything in `from` into `into`, and remove `from`. */
  mergeGroups?(from: string, into: string): WriteResult;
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
  /** The header checkbox, over every item in scope that matches the filter (a layout may draw only a page of them). */
  readonly header: TriState;
  /** Selected items the text filter hides (`keep-visible` keeps them selected). */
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
  /**
   * Set when the command reaches items the person cannot see (selected, then hidden by a filter): the question to put
   * first, naming the count ("Delete 3 items? 1 is not shown."). The DOM renderers ask before dispatching; a
   * headless caller passes `{ confirmed: true }`, and a dispatch without it is refused with this text.
   * A renderer passes `{ confirmed: <the confirm text it asked> }` instead: the answer then holds only while the
   * question is still the current one (the selection changing under an open question refuses the stale yes).
   */
  readonly confirm?: string;
  /** The label of the button that answers `confirm` yes ("Delete 3 items"). */
  readonly confirmLabel?: string;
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

export interface TimelineView<R extends object = Record<string, unknown>> {
  readonly entries: readonly (TimelineEntry<{ id: string }> & { readonly row: ItemRow<R> })[];
  readonly undated: readonly { readonly id: string; readonly reason: UndatedReason; readonly row: ItemRow<R> }[];
}

export interface TriageState<R extends object = Record<string, unknown>> {
  /** The unfiled items that match the text filter: the unskipped first, then the skipped, in the order they were skipped. */
  readonly queue: readonly ItemRow<R>[];
  readonly current?: ItemRow<R>;
  readonly remaining: number;
  /** Why the queue is empty when it is the source's fault (a saved view that is not found, or that loops back on itself). */
  readonly problem?: string;
  /** Items filed from the queue in this session (undo takes one back). */
  readonly done: number;
}

export interface ViewState {
  readonly scope: Scope;
  /** The facets' choices, AND-ed with the scope (ADR 0005): empty when nothing is chosen. */
  readonly facets: FacetTerms;
  readonly filterText: string;
  readonly messages: readonly Message[];
}

/** A view model whose `dispatch` answers `D`: see {@link ViewModel} and {@link AsyncViewModel}. */
export interface ViewModelOf<R extends object, D> {
  readonly view: ViewConfig;
  state(): ViewState;
  /** The items in scope that match the filter. */
  items(): readonly ItemRow<R>[];
  /** Everything, Unfiled, and every group; Unfiled is always there. */
  scopes(): readonly ScopeEntry[];
  /**
   * A key that changes whenever `items()` would answer differently, apart from which items are
   * selected: a renderer compares it to decide whether to redraw its rows, without walking them.
   */
  itemsKey(): string;
  /** One panel per facet the port offers (only the lens's `navigator.spaces`, in that order, when it names them). */
  facets(): readonly FacetPanel[];
  selection(): SelectionState;
  /** The selected rows the inspector shows (only those in view). */
  inspected(): readonly ItemRow<R>[];
  tagging(): readonly TagState[];
  /** The groups the collection has (a board's columns, a tag menu's choices). */
  groups(): readonly GroupInfo[];
  /** The timeline (and calendar) layout's placement: relations (`after x`) are resolved over the whole collection, then cut to the rows shown. Empty outside a timeline or calendar lens. */
  timeline(): TimelineView<R>;
  /** The triage queue (what is in no group, one at a time): empty and without a current item outside a triage lens. */
  triage(): TriageState<R>;
  commands(): readonly CommandInfo[];
  /** Run a command. Over an asynchronous port a write answers with a Promise, and waits for the write before it. */
  dispatch(id: string, args?: Readonly<Record<string, unknown>>): D;
  /** Resolves when no write is in flight or waiting (at once over a synchronous port). */
  settled(): Promise<void>;
  /** A write is in flight or waiting (never over a synchronous port). Subscribers are told when it changes. */
  busy(): boolean;
  subscribe(listener: () => void): () => void;
  /** Read the port again (it changed without saying so). */
  refresh(): void;
  /** Stop listening to the port. */
  dispose(): void;
  /** The state a link or a saved view carries (the lens, the scope and the text filter). Never an id of a local record. */
  toSavedView(name: string): SavedView;
  /** `toSavedView` for a share link: a saved-view reference is replaced by the text filter it stands for (throws if it cannot be resolved), so no local id leaves. */
  toShareableView(name: string): SavedView;
  /** Take the scope and the text filter of a saved view; says in `state().messages` what it did not take. */
  applySavedView(saved: SavedView): void;
}

/** The model over a {@link CollectionPort}: every command answers in the same tick. */
export interface ViewModel<R extends object = Record<string, unknown>> extends ViewModelOf<R, CommandResult> {}

/** The model over an {@link AsyncCollectionPort}: a write answers with a Promise. Renderers take this, the wider type. */
export interface AsyncViewModel<R extends object = Record<string, unknown>> extends ViewModelOf<R, MaybePromise<CommandResult>> {}

export interface ViewModelOptions {
  readonly scope?: Scope;
  readonly filterText?: string;
  /** The saved views of this app, by their local id (a triage view can work through one). */
  readonly savedViews?: (id: string) => SavedViewRecord | undefined;
  /**
   * Why nothing may be written now, or `undefined`: while it answers a reason, every command that
   * writes is disabled with it (and `dispatch` refuses). Asked each time; call `refresh()` when the
   * answer changes by itself.
   */
  readonly locked?: () => string | undefined;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
/** The ids of the two scopes that are not groups, in a saved view's `scope.group` and in `scopes()`; a command may also pass a `Scope` value, which cannot clash with a group. */
const UNFILED = '(unfiled)';
/** The commands that write through the port. */
const WRITES = new Set(['tag', 'untag', 'toggle-tag', 'tag-new', 'create-item', 'triage-assign', 'move-to-column', 'remove-from-scope', 'delete', 'rename-group', 'merge-groups', 'revert']);
const ALL = '(all)';

/** An inverse the model composed from several the port made. What a partial undo did not take back stays in `parts`, so undoing again retries only that (as the port's own `Inverses` does). */
class Composite {
  constructor(public parts: readonly unknown[]) {}
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const own = (args: Record<string, unknown>, key: string): unknown => (Object.hasOwn(args, key) ? args[key] : undefined);

const isThenable = (v: unknown): v is PromiseLike<unknown> => typeof (v as { then?: unknown } | null)?.then === 'function';

/** What a write acts on, fixed when it is dispatched (ADR 0004 §3). */
interface WriteContext {
  readonly ids: readonly string[];
  readonly scope: Scope;
  /** The groups a new item goes in: the scope's group when it is a static one. */
  readonly into: readonly string[];
  /** `triage-assign`: the item shown when it was dispatched. */
  readonly triageItem?: string;
}

/** A write command: yields each port write, receives its result, returns what the command answers. */
type WriteSteps<T> = Generator<MaybePromise<WriteResult>, T, WriteResult>;

/**
 * Run a write command's steps: synchronously while the port answers synchronously, awaiting from the
 * first Promise on (ADR 0004 §2). A synchronous port therefore runs exactly as if there were no runner.
 */
function drive<T>(steps: WriteSteps<T>): MaybePromise<T> {
  let next = steps.next();
  while (!next.done) {
    const value = next.value;
    if (isThenable(value)) {
      return (async () => {
        let step = steps.next(await value);
        while (!step.done) step = steps.next(await step.value);
        return step.value;
      })();
    }
    next = steps.next(value);
  }
  return next.value;
}

/** Build the model of one view over a port. Over a synchronous port every command answers in the same tick. */
export function createViewModel<R extends object = Record<string, unknown>>(port: CollectionPort<R>, view: ViewConfig, options?: ViewModelOptions): ViewModel<R>;
/** Build the model of one view over a port whose writes may answer later: a write command answers with a Promise. */
export function createViewModel<R extends object = Record<string, unknown>>(port: AsyncCollectionPort<R>, view: ViewConfig, options?: ViewModelOptions): AsyncViewModel<R>;
export function createViewModel<R extends object = Record<string, unknown>>(
  port: AsyncCollectionPort<R>,
  view: ViewConfig,
  options: ViewModelOptions = {},
): AsyncViewModel<R> {
  let scope: Scope = options.scope ?? { kind: 'all' };
  let filterText = options.filterText ?? '';
  let mode: 'ids' | 'query' = 'ids';
  let selectedIds = new Set<string>();
  let messages: readonly Message[] = [];
  let lastInverse: unknown;
  let skipOrder: string[] = [];
  let doneIds: string[] = [];
  /** The inverse each triage filing returned, so an undo (ours or the app's history) takes the right one off the count. */
  const triageInverses = new Map<unknown, string>();
  /** The group ids each rename or merge moved the view between, so an undo moves it back. */
  const scopeMoves = new Map<unknown, readonly [string, string]>();
  const listeners = new Set<() => void>();
  // one listener that throws must not stop the others, nor lose the result of the write that caused the call
  const changed = (): void =>
    listeners.forEach((l) => {
      try {
        l();
      } catch (error) {
        console.error('polytag: a view listener threw', error);
      }
    });
  /** Every inverse this model handed out: `revert` takes only these (or what the port vouches for). */
  const issued = new WeakSet<object>();
  const issue = (inverse: unknown): unknown => {
    if (typeof inverse === 'object' && inverse !== null) issued.add(inverse);
    return inverse;
  };

  // ---- what is read from the port, once per change of the data ----
  let epoch = 0;
  interface Snapshot {
    readonly records: readonly R[];
    readonly ids: readonly string[];
    readonly chips: ReadonlyMap<string, readonly Chip[]>;
    readonly groups: readonly GroupInfo[];
  }
  let snap: (Snapshot & { epoch: number }) | undefined;
  const snapshot = (): Snapshot => {
    if (snap && snap.epoch === epoch) return snap;
    const records = port.list();
    const ids = records.map((r) => port.idOf(r));
    const chips = new Map(ids.map((id) => [id, port.memberships(id)] as const));
    snap = { epoch, records, ids, chips, groups: port.groups() };
    return snap;
  };
  /** The facets' choices: space → the values chosen (ADR 0005). */
  let terms = new Map<string, Set<string>>();
  let facetMemo: { epoch: number; facets: readonly PortFacet[]; byId: Map<string, PortFacet> } | undefined;
  /** The facets the port offers and the lens shows, read once per data change. */
  const portFacets = (): { facets: readonly PortFacet[]; byId: Map<string, PortFacet> } => {
    if (facetMemo?.epoch === epoch) return facetMemo;
    // only a lens that asks for facets has them: elsewhere nothing would show what narrows the list
    const all = view.navigator?.surface === 'facets' ? (port.facets?.() ?? []) : [];
    const wanted = view.navigator?.spaces;
    const facets = wanted ? wanted.flatMap((n) => all.filter((f) => f.space === n)) : all;
    const byId = new Map(facets.map((f) => [f.space, f]));
    facetMemo = { epoch, facets, byId };
    // a choice the data no longer has (a value undone, a space gone) is dropped, and said: kept, it would empty the list with nothing to press
    const gone: string[] = [];
    for (const [space, chosen] of terms) {
      const f = byId.get(space);
      const known = new Set(f?.values.map((v) => v.id) ?? []);
      for (const v of chosen) if (!known.has(v)) gone.push(f ? `${JSON.stringify(v)} of ${f.label ?? space}` : `the facet ${JSON.stringify(space)}`);
    }
    if (gone.length) {
      terms = new Map([...terms].map(([k, v]) => [k, new Set([...v].filter((x) => byId.get(k)?.values.some((y) => y.id === x)))] as const).filter(([, v]) => v.size > 0));
      messages = [...messages, { kind: 'info', text: `no longer in the data, so no longer narrowing: ${gone.join(', ')}` }];
    }
    return facetMemo;
  };
  /** Item `id` matches every facet with a choice (one of its chosen values), leaving out `except`. */
  const matchesFacets = (id: string, except?: string): boolean => {
    const { byId } = portFacets();
    for (const [space, chosen] of terms) {
      if (space === except || chosen.size === 0) continue;
      const f = byId.get(space);
      if (!f || !f.of(id).some((v) => chosen.has(v))) return false;
    }
    return true;
  };
  /** The choices in a stable order (the panels', then the values'), so a view toggled off and on again reads the same. */
  const termsObject = (): FacetTerms => {
    const out: Record<string, string[]> = {};
    for (const f of facetMemo?.facets ?? []) {
      const chosen = terms.get(f.space);
      if (chosen?.size) out[f.space] = f.values.map((v) => v.id).filter((v) => chosen.has(v));
    }
    for (const [k, v] of terms) if (v.size && !(k in out)) out[k] = [...v].sort();
    return out;
  };

  const dataChanged = (): void => {
    epoch++;
    rowsMemo = undefined;
    if (view.layout.kind === 'triage') {
      // an item filed by anyone leaves the skipped now, so unfiled again it is at the front
      const s = snapshot();
      const unfiled = new Set(s.ids.filter((id) => !(s.chips.get(id) ?? []).some((c) => c.kind === 'static')));
      skipOrder = skipOrder.filter((i) => unfiled.has(i));
    }
    portFacets(); // now, so a choice the data no longer has is dropped (and said) within the change being announced
  };
  /** The results this model's own writes got back: a port notice naming one of them is not someone else's change. */
  const mine = new WeakSet<object>();
  const stop = port.subscribe?.((change) => {
    dataChanged();
    if (!(change?.origin && mine.has(change.origin))) lastInverse = undefined; // someone else wrote: a snapshot inverse would wipe their change
    changed();
  });

  const labelOf = (r: R): string => port.labelOf?.(r) ?? port.idOf(r);
  const groupLabel = (id: string): string => snapshot().groups.find((g) => g.id === id)?.label ?? id;
  const groupInfo = (id: string): GroupInfo | undefined => snapshot().groups.find((g) => g.id === id);
  const isStaticChip = (c: Chip): boolean => c.kind === 'static';

  const inScope = (id: string): boolean => {
    if (scope.kind === 'all') return true;
    const chips = snapshot().chips.get(id) ?? [];
    if (scope.kind === 'unfiled') return !chips.some(isStaticChip);
    const wanted = scope.group;
    return chips.some((c) => c.group === wanted);
  };

  let rowsMemo: { key: string; scoped: ItemRow<R>[]; shown: ItemRow<R>[] } | undefined;
  const base = (): { scoped: ItemRow<R>[]; shown: ItemRow<R>[] } => {
    if (view.layout.kind === 'triage') {
      // one item at a time: the rows (and so the selection, select-all, delete...) are the queue, whatever the scope
      const queue = triage().queue.map((r) => ({ ...r }));
      return { scoped: queue, shown: queue };
    }
    const s = snapshot();
    portFacets(); // first: a choice the data no longer has is dropped before the key is taken
    const key = `${epoch}|${JSON.stringify(scope)}|${JSON.stringify(termsObject())}|${filterText}`;
    if (rowsMemo?.key === key) return rowsMemo;
    const needle = filterText.trim().toLowerCase();
    const scoped = s.records
      .filter((r) => inScope(port.idOf(r)))
      .map((r): ItemRow<R> => ({ id: port.idOf(r), label: labelOf(r), record: r, chips: s.chips.get(port.idOf(r)) ?? [], selected: false }));
    // the facets narrow like the text filter (ADR 0005): a selected item they hide is counted as hidden, not dropped
    const faceted = terms.size ? scoped.filter((row) => matchesFacets(row.id)) : scoped;
    const shown = needle ? faceted.filter((row) => `${row.label}\n${port.searchText?.(row.record) ?? ''}`.toLowerCase().includes(needle)) : faceted;
    rowsMemo = { key, scoped, shown };
    return rowsMemo;
  };
  /** The selected ids that are still in the scope (a scope change or a write that moved an item out drops it). */
  const selectedAll = (): string[] => {
    const { scoped, shown } = base();
    if (mode === 'query') return shown.map((r) => r.id);
    const inView = new Set(scoped.map((r) => r.id));
    return [...selectedIds].filter((id) => inView.has(id));
  };
  const rows = (): ItemRow<R>[] => {
    const { shown } = base();
    return shown.map((r) => ({ ...r, selected: mode === 'query' || selectedIds.has(r.id) }));
  };

  const selection = (): SelectionState => {
    const shown = rows();
    const ids = selectedAll();
    const visible = shown.filter((r) => r.selected).length;
    const header: TriState = visible === 0 ? 'none' : visible === shown.length ? 'all' : 'some';
    const hidden = mode === 'query' ? 0 : Math.max(0, ids.length - visible);
    const liveText =
      mode === 'query'
        ? `All ${plural(ids.length, 'matching item')} selected`
        : `${plural(ids.length, 'item')} selected${hidden ? `, ${hidden} hidden by the filter` : ''}`;
    return { mode, ids, count: ids.length, header, hiddenSelectedCount: hidden, liveText };
  };

  const scopeGroupIsStatic = (): boolean => {
    const s = scope;
    if (s.kind !== 'group') return false;
    const g = groupInfo(s.group);
    return g !== undefined && !g.smart;
  };

  const tagging = (): TagState[] => {
    const ids = selectedAll();
    const { chips, groups } = snapshot();
    const has = new Map<string, number>();
    for (const id of ids) for (const c of new Set((chips.get(id) ?? []).filter(isStaticChip).map((c) => c.group))) has.set(c, (has.get(c) ?? 0) + 1);
    return groups.map((g): TagState => {
      const n = has.get(g.id) ?? 0;
      const state: TriState = ids.length === 0 || n === 0 ? 'none' : n === ids.length ? 'all' : 'some';
      const label = g.label ?? g.id;
      const delta = ids.length === 0 ? `select items to tag them ${label}` : state === 'all' ? `remove ${label} from ${plural(ids.length, 'item')}` : `add ${label} to ${plural(ids.length - n, 'item')}`;
      return { group: g.id, label, state, delta, smart: g.smart ?? false };
    });
  };

  const commands = (): CommandInfo[] => {
    const why = options.locked?.();
    const all = unlockedCommands();
    return why === undefined ? all : all.map((c) => (WRITES.has(c.id) ? { ...c, enabled: false, reason: why, confirm: undefined, confirmLabel: undefined } : c));
  };
  const unlockedCommands = (): CommandInfo[] => {
    const n = selectedAll().length;
    const shownCount = rows().length;
    const needs = (what: string): { enabled: boolean; reason?: string } => (n > 0 ? { enabled: true } : { enabled: false, reason: `select items to ${what}` });
    const hidden = selection().hiddenSelectedCount;
    let remove: CommandInfo;
    if (!scopeGroupIsStatic()) remove = { id: 'remove-from-scope', label: 'Remove from this group', enabled: false, reason: 'only inside a group you can edit' };
    else {
      const g = (scope as { group: string }).group;
      const ids = new Set(selectedAll());
      const byHand = base().scoped.some((r) => ids.has(r.id) && r.chips.some((c) => c.group === g && isStaticChip(c)));
      remove = { id: 'remove-from-scope', label: `Remove from ${groupLabel(g)}`, ...(n === 0 ? needs('remove them') : byHand ? { enabled: true } : { enabled: false, reason: `none of the selected items is in ${groupLabel(g)} by hand (it is computed, or comes from a parent group)` }) };
    }
    return [
      { id: 'select-all', label: 'Select all matching', enabled: shownCount > 0 && view.layout.kind !== 'triage', ...(view.layout.kind === 'triage' ? { reason: 'triage takes one item at a time' } : shownCount ? {} : { reason: 'nothing to select' }), shortcut: 'Mod+A' },
      { id: 'select', label: 'Select items', enabled: true },
      { id: 'clear-selection', label: 'Clear selection', enabled: n > 0, ...(n > 0 ? {} : { reason: 'nothing is selected' }), shortcut: 'Escape' },
      { id: 'set-scope', label: 'Go to a group', enabled: true },
      { id: 'set-filter', label: 'Filter by text', enabled: true },
      ...(portFacets().facets.length
        ? view.layout.kind === 'triage'
          ? [
              { id: 'toggle-facet', label: 'Choose a facet value', enabled: false, reason: 'triage takes its own queue' },
              { id: 'clear-facets', label: 'Clear the facets', enabled: false, reason: 'triage takes its own queue' },
            ]
          : [
              { id: 'toggle-facet', label: 'Choose a facet value', enabled: true },
              { id: 'clear-facets', label: 'Clear the facets', enabled: terms.size > 0, ...(terms.size > 0 ? {} : { reason: 'no facet value is chosen' }) },
            ]
        : []),
      { id: 'tag', label: 'Add a tag', ...needs('tag them') },
      { id: 'untag', label: 'Remove a tag', ...needs('untag them') },
      { id: 'toggle-tag', label: 'Toggle a tag on the selection', ...needs('tag them') },
      { id: 'tag-new', label: 'Add a new tag', enabled: true },
      ...(view.layout.kind === 'triage'
        ? (() => {
            const t = triage();
            return [
              { id: 'triage-assign', label: 'File the current item under a tag', enabled: t.current !== undefined, ...(t.current ? {} : { reason: t.problem ?? 'nothing to triage' }) },
              { id: 'triage-skip', label: 'Skip the current item', enabled: t.remaining > 1, ...(t.remaining > 1 ? {} : { reason: t.current ? 'it is the only one left' : 'nothing to triage' }), shortcut: 's' },
            ] as CommandInfo[];
          })()
        : [
            { id: 'triage-assign', label: 'File the current item under a tag', enabled: false, reason: 'only in a triage view' },
            { id: 'triage-skip', label: 'Skip the current item', enabled: false, reason: 'only in a triage view' },
          ] as CommandInfo[]),
      view.layout.kind === 'board'
        ? { id: 'move-to-column', label: `Move ${n > 0 ? plural(n, 'item') : 'items'}${hidden ? ` (${hidden} hidden)` : ''} to a ${view.layout.groupBy.family} column`, ...needs('move them') }
        : { id: 'move-to-column', label: 'Move to a column', enabled: false, reason: 'only on a board' },
      { id: 'create-item', label: scope.kind === 'group' ? `New item in ${groupLabel(scope.group)}` : 'New item', enabled: true },
      remove,
      { id: 'rename-group', label: 'Rename a group', ...(port.renameGroup ? { enabled: true } : { enabled: false, reason: 'this collection cannot rename groups' }) },
      { id: 'merge-groups', label: 'Merge two groups', destructive: true, ...(port.mergeGroups ? { enabled: true } : { enabled: false, reason: 'this collection cannot merge groups' }) },
      { id: 'delete', label: n > 0 ? `Delete ${plural(n, 'item')}${hidden ? ` (${hidden} hidden)` : ''}` : 'Delete items', destructive: true, ...(hidden > 0 ? { confirmLabel: `Delete ${plural(n, 'item')}`, confirm: `Delete ${plural(n, 'item')}? ${hidden} ${hidden === 1 ? 'is' : 'are'} not shown.` } : {}), ...needs('delete them') },
      { id: 'revert', label: 'Undo', enabled: lastInverse !== undefined, ...(lastInverse === undefined ? { reason: 'nothing to undo' } : {}), shortcut: 'Mod+Z' },
    ];
  };

  // ---- writes ----
  const messagesOf = (r: WriteResult, verb: string): Message[] => {
    const out: Message[] = r.failed.map((f): Message => ({ kind: f.code === 'violation' ? 'violation' : 'error', text: f.message, fix: f.fix, ids: [f.id] }));
    if (!r.ok && out.length === 0) out.push({ kind: 'error', text: `${verb} did not work, and nothing says why` });
    if (r.failed.length > 0 && r.succeeded.length > 0) out.push({ kind: 'info', text: `${verb}: ${plural(r.succeeded.length, 'item')} done, ${r.failed.length} not` });
    return out;
  };
  const wrote = (r: WriteResult): boolean => r.succeeded.length > 0 || r.created !== undefined;
  /** A write that throws, or answers with a Promise that rejects, is a failed write. */
  const safe = (verb: string, run: () => MaybePromise<WriteResult>): MaybePromise<WriteResult> => {
    const failed = (error: unknown): WriteResult => ({ ok: false, succeeded: [], failed: [{ id: '', code: 'error', message: `${verb} failed: ${error instanceof Error ? error.message : String(error)}` }] });
    const kept = (x: WriteResult): WriteResult => {
      if (x !== null && typeof x === 'object') mine.add(x);
      return x;
    };
    try {
      const r = run();
      return isThenable(r) ? Promise.resolve(r).then(kept, failed) : kept(r);
    } catch (error) {
      return failed(error);
    }
  };
  // ---- one write at a time (ADR 0004 §3): the last write in flight or waiting, if any ----
  let tail: Promise<void> | undefined;
  /** Ids a delete waiting or in flight is acting on. */
  const deleting = new Set<string>();
  const enqueue = (make: () => WriteSteps<CommandResult>): MaybePromise<CommandResult> => {
    const wasBusy = tail !== undefined;
    const result = tail ? tail.then(() => drive(make())) : drive(make());
    if (!isThenable(result)) return result;
    // registered before the caller's own callbacks, so busy() is already false when the last result reaches them
    const idle = (): void => {
      if (tail === done) {
        tail = undefined;
        changed(); // busy() turned false
      }
    };
    const done: Promise<void> = Promise.resolve(result).then(idle, (error: unknown) => {
      console.error('polytag: a command failed', error); // a bug, not a refused write (those are results)
      idle();
    });
    tail = done;
    if (!wasBusy) changed(); // busy() turned true
    return result;
  };
  const finish = (r: WriteResult, verb: string, extra: Message[] = []): CommandResult => {
    messages = [...messagesOf(r, verb), ...extra];
    dataChanged(); // after: what it says about the facets goes after the write's own messages
    const inverse = wrote(r) ? issue(r.inverse) : undefined;
    // the one thing `revert` takes back without being handed an inverse (the app's own history may keep more);
    // a failed Undo leaves it to try again
    lastInverse = verb === 'Undo' ? (r.ok ? undefined : lastInverse) : (inverse ?? lastInverse);

    changed();
    return { ok: r.ok, messages, inverse };
  };
  const refuse = (text: string): CommandResult => {
    messages = [{ kind: 'error', text }];
    changed();
    return { ok: false, messages };
  };
  const done = (info: Message[] = []): CommandResult => {
    messages = info;
    changed();
    return { ok: true, messages };
  };
  const groupArg = (args: Record<string, unknown>): string | undefined => {
    const g = own(args, 'group');
    return typeof g === 'string' && g !== '' ? g : undefined;
  };
  const knownGroup = (id: string): boolean => groupInfo(id) !== undefined;

  /** Revert an inverse the port made, or one the model composed (parts undone in reverse order). */
  function* revert(inverse: unknown): WriteSteps<WriteResult> {
    if (inverse instanceof Composite) {
      const redo: unknown[] = [];
      const left: unknown[] = [];
      const failed: PortFailure[] = [];
      const reverted: string[] = [];
      for (const part of [...inverse.parts].reverse()) {
        const r = yield safe('Undo', () => port.revert(part));
        failed.push(...r.failed);
        if (r.ok) reverted.push(...r.succeeded);
        else left.unshift(part);
        if (r.inverse !== undefined) redo.push(r.inverse);
      }
      inverse.parts = left; // undoing again takes back only what this did not
      const ok = left.length === 0;
      return { ok, succeeded: ok ? ['undo'] : reverted, failed, inverse: issue(new Composite(redo)) };
    }
    return yield safe('Undo', () => port.revert(inverse));
  }

  const parseScope = (args: Record<string, unknown>): Scope | string => {
    const s = own(args, 'scope');
    if (isRecord(s)) {
      if (s.kind === 'all') return { kind: 'all' };
      if (s.kind === 'unfiled') return { kind: 'unfiled' };
      if (s.kind === 'group' && typeof s.group === 'string') return knownGroup(s.group) ? { kind: 'group', group: s.group } : `there is no group ${JSON.stringify(s.group)}`;
      return 'a scope is { kind: "all" | "unfiled" | "group", group? }';
    }
    const g = groupArg(args);
    if (g === ALL) return { kind: 'all' };
    if (g === UNFILED) return { kind: 'unfiled' };
    if (g === undefined) return 'say which group (group, or scope: { kind })';
    return knownGroup(g) ? { kind: 'group', group: g } : `there is no group ${JSON.stringify(g)}`;
  };

  /** After the shown items narrowed: a lens that drops what a filter hides drops it from the selection. */
  const dropHidden = (): void => {
    if (mode === 'ids' && view.interaction.selectionAcrossFilter === 'drop') {
      const shown = new Set(base().shown.map((r) => r.id));
      selectedIds = new Set([...selectedIds].filter((i) => shown.has(i)));
    }
  };

  const dispatch = (id: string, rawArgs?: Readonly<Record<string, unknown>>): MaybePromise<CommandResult> => {
    const args: Record<string, unknown> = isRecord(rawArgs) ? { ...rawArgs } : {};
    // Object.hasOwn on the copy: a prototype's `group` does not count (a spread copies own keys only)
    if (isRecord(rawArgs) && Object.getPrototypeOf(rawArgs) !== Object.prototype && Object.getPrototypeOf(rawArgs) !== null) for (const k of Object.keys(args)) if (!Object.hasOwn(rawArgs, k)) delete args[k];
    const cmd = commands().find((c) => c.id === id);
    if (!cmd) return refuse(`there is no command ${JSON.stringify(id)}`);
    // an app that keeps its own history hands `revert` the inverse itself
    if (!cmd.enabled && !(id === 'revert' && own(args, 'inverse') !== undefined && options.locked?.() === undefined)) return refuse(cmd.reason ?? `${cmd.label} is not available now`);
    const ids = selectedAll();
    // an action that reaches items the person cannot see is asked about first (i2mint/polytag#77)
    if (cmd.confirm) {
      const said = own(args, 'confirmed');
      if (said !== true && said !== cmd.confirm) return refuse(said === undefined || said === false ? `${cmd.confirm} Pass { confirmed: true } to go ahead.` : `${cmd.confirm} (the question changed: ask again)`);
    }
    switch (id) {
      case 'select-all':
        mode = 'query';
        selectedIds = new Set();
        return done();
      case 'clear-selection':
        mode = 'ids';
        selectedIds = new Set();
        return done();
      case 'set-scope': {
        const next = parseScope(args);
        if (typeof next === 'string') return refuse(next);
        scope = next;
        mode = 'ids';
        selectedIds = new Set(); // a new scope is a new list: nothing carries over
        return done();
      }
      case 'toggle-facet': {
        const space = own(args, 'space');
        const value = own(args, 'value');
        const f = typeof space === 'string' ? portFacets().byId.get(space) : undefined;
        if (!f) return refuse(typeof space === 'string' ? `there is no facet ${JSON.stringify(space)}` : 'say which facet (space) and value');
        if (typeof value !== 'string' || !f.values.some((v) => v.id === value)) return refuse(`${JSON.stringify(value)} is not a value of ${f.label ?? f.space}`);
        const next = new Map([...terms].map(([k, v]) => [k, new Set(v)]));
        const chosen = next.get(f.space) ?? new Set<string>();
        if (chosen.has(value)) chosen.delete(value);
        else chosen.add(value);
        if (chosen.size) next.set(f.space, chosen);
        else next.delete(f.space);
        terms = next;
        dropHidden();
        return done();
      }
      case 'clear-facets': {
        const space = own(args, 'space');
        if (typeof space === 'string') {
          terms = new Map([...terms].filter(([k]) => k !== space));
        } else terms = new Map();
        dropHidden();
        return done();
      }
      case 'set-filter': {
        const text = own(args, 'text');
        filterText = typeof text === 'string' ? text : '';
        dropHidden();
        return done();
      }
      case 'select': {
        const wanted = own(args, 'ids');
        if (!Array.isArray(wanted) || !wanted.every((i) => typeof i === 'string')) return refuse('select needs ids: an array of item ids');
        const how = own(args, 'how') === 'add' || own(args, 'how') === 'toggle' ? (own(args, 'how') as 'add' | 'toggle') : 'replace';
        const shown = new Set(base().shown.map((r) => r.id));
        const next = how === 'replace' ? new Set<string>() : new Set(selectedAll());
        const dropped: string[] = [];
        for (const i of wanted as string[]) {
          if (!shown.has(i)) {
            dropped.push(i);
            continue;
          }
          if (how === 'toggle' && next.has(i)) next.delete(i);
          else next.add(i);
        }
        mode = 'ids';
        selectedIds = next;
        return done(dropped.length ? [{ kind: 'info', text: `${plural(dropped.length, 'item')} not in view, not selected`, ids: dropped.slice(0, 20) }] : []);
      }
      case 'triage-skip': {
        const t = triage();
        skipOrder = [...skipOrder.filter((i) => i !== t.current!.id), t.current!.id];
        return done();
      }
      default:
        if (!WRITES.has(id)) return refuse(`${cmd.label} is not implemented`);
        {
          // what the person acted on is fixed now, not when the write gets its turn (ADR 0004 §3)
          // a delete pressed again while the first is waiting or in flight does not delete the same items twice
          const acting = id === 'delete' ? ids.filter((i) => !deleting.has(i)) : ids;
          if (id === 'delete' && acting.length === 0) return refuse('already being deleted');
          const ctx: WriteContext = { ids: acting, scope, into: scope.kind === 'group' && scopeGroupIsStatic() ? [scope.group] : [], ...(id === 'triage-assign' ? { triageItem: triage().current?.id } : {}) };
          if (id !== 'delete') return enqueue(() => write(id, args, ctx));
          for (const i of acting) deleting.add(i);
          const release = (): void => acting.forEach((i) => deleting.delete(i));
          const answer = enqueue(() => write(id, args, ctx));
          if (isThenable(answer)) void Promise.resolve(answer).then(release, release);
          else release();
          return answer;
        }
    }
  };

  /** The view stays in a group that changed its id. */
  const follow = (was: string, now: string | undefined): boolean => {
    if (now === undefined || now === was || scope.kind !== 'group' || scope.group !== was) return false;
    scope = { kind: 'group', group: now };
    return true;
  };

  /** The commands that write through the port, one at a time (ADR 0004 §3). */
  function* write(id: string, args: Record<string, unknown>, ctx: WriteContext): WriteSteps<CommandResult> {
    const why = options.locked?.(); // a write that waited its turn may find the model locked meanwhile
    if (why !== undefined) return refuse(why) as CommandResult;
    const ids = ctx.ids;
    /** Take the ids a write acted on out of the selection (what was selected meanwhile stays; a select-all made meanwhile stays one). */
    const deselect = (): void => {
      if (mode === 'ids') selectedIds = new Set([...selectedIds].filter((i) => !ids.includes(i)));
    };
    switch (id) {
      case 'tag':
      case 'untag': {
        const g = groupArg(args);
        if (!g) return refuse('say which tag');
        return finish(yield safe(id, () => (id === 'tag' ? port.tag(ids, g) : port.untag(ids, g))), id === 'tag' ? 'Tag' : 'Untag');
      }
      case 'toggle-tag': {
        const g = groupArg(args);
        if (!g || !knownGroup(g)) return refuse('say which tag');
        // tag or untag: decided over the items it was dispatched for, from the data as the writes before it left it
        const { chips } = snapshot();
        const all = ids.length > 0 && ids.every((i) => (chips.get(i) ?? []).some((c) => isStaticChip(c) && c.group === g));
        return finish(yield safe('Tag', () => (all ? port.untag(ids, g) : port.tag(ids, g))), 'Tag');
      }
      case 'tag-new': {
        const raw = own(args, 'name');
        const name = typeof raw === 'string' ? raw.trim() : '';
        if (!name) return refuse('a tag needs a name');
        const existing = snapshot().groups.find((g) => (g.label ?? g.id).toLowerCase() === name.toLowerCase());
        const made = existing ? undefined : yield safe('New tag', () => port.createGroup(name));
        if (made && (!made.ok || made.created === undefined)) return finish(made, 'New tag');
        const group = existing?.id ?? made!.created!;
        if (ids.length === 0) return finish(made ?? { ok: true, succeeded: [], failed: [] }, 'New tag');
        const tagged = yield safe('Tag', () => port.tag(ids, group));
        const parts = [made?.inverse, tagged.succeeded.length ? tagged.inverse : undefined].filter((p) => p !== undefined);
        return finish({ ...tagged, created: made?.created, inverse: parts.length ? new Composite(parts) : undefined }, 'Tag');
      }
      case 'create-item': {
        const given = own(args, 'record');
        const { id: _id, groups: _groups, ...record } = (isRecord(given) ? given : {}) as Record<string, unknown>;
        const into = ctx.into;
        const outside: Message[] = ctx.scope.kind === 'group' && into.length === 0 ? [{ kind: 'info', text: `the new item is outside ${groupLabel(ctx.scope.group)}: that group is computed` }] : [];
        return finish(yield safe('New item', () => port.createItem(record as Partial<R>, { groups: into })), 'New item', outside);
      }
      case 'triage-assign': {
        const item = ctx.triageItem; // the item the person saw when they filed it
        const g = groupArg(args);
        const info = g ? groupInfo(g) : undefined;
        if (item === undefined) return refuse('there is nothing to file');
        if (!g || !info || info.smart) return refuse(g ? `${JSON.stringify(g)} is not a tag you can file under` : 'say which tag');
        const r = yield safe('Triage', () => port.tag([item], g));
        if (r.ok && r.succeeded.length) {
          doneIds.push(item);
          if (r.inverse !== undefined) triageInverses.set(r.inverse, item);
        }
        return finish(r, 'Triage');
      }
      case 'move-to-column': {
        // the menu twin of dragging a card: the selection takes the column's tag and leaves the family's others
        if (view.layout.kind !== 'board') return refuse('only on a board');
        const family = view.layout.groupBy.family;
        const target = groupArg(args);
        const familyGroups = snapshot().groups.filter((g) => g.family === family && !g.smart);
        if (!target || !familyGroups.some((g) => g.id === target)) return refuse(`${JSON.stringify(target ?? '')} is not a ${family} column`);
        const chips = snapshot().chips;
        const heldIn = (id: string): string[] => [...new Set((chips.get(id) ?? []).filter((c) => c.kind === 'static' && familyGroups.some((g) => g.id === c.group)).map((c) => c.group))];
        // an item that already holds several of the family's tags is fixed by moving it to one: say what went
        const dropped = ids.flatMap((i) => heldIn(i).filter((g) => g !== target).map((g) => `${i}:${g}`));
        const note: Message[] = dropped.length && ids.some((i) => heldIn(i).length > 1) ? [{ kind: 'info', text: `removed ${[...new Set(ids.filter((i) => heldIn(i).length > 1).flatMap((i) => heldIn(i).filter((g) => g !== target).map((g) => groupLabel(g))))].join(', ')} from items that held several ${family} tags` }] : [];
        const others = familyGroups.map((g) => g.id).filter((g) => g !== target);
        if (port.retag) {
          const r = yield safe('Move', () => port.retag!(ids, { remove: others, add: target }));
          return finish(r, 'Move', note);
        }
        const parts: unknown[] = [];
        const failed: PortFailure[] = [];
        const was = new Map(ids.map((i) => [i, heldIn(i)] as const)); // what each item held, to put back
        const untagged: string[] = [];
        for (const gid of others) {
          const holders = ids.filter((i) => was.get(i)!.includes(gid));
          if (!holders.length) continue;
          const r = yield safe('Move', () => port.untag(holders, gid));
          failed.push(...r.failed);
          if (r.succeeded.length) {
            untagged.push(...r.succeeded);
            if (r.inverse !== undefined) parts.push(r.inverse);
          }
        }
        const tagged = yield safe('Move', () => port.tag(ids, target));
        failed.push(...tagged.failed);
        if (tagged.succeeded.length && tagged.inverse !== undefined) parts.push(tagged.inverse);
        const now = new Set([...tagged.succeeded, ...ids.filter((i) => was.get(i)!.includes(target))]);
        // refused for the target, yet already stripped of its other tags: put those back, so nobody loses a status
        const stranded = [...new Set(untagged)].filter((i) => !now.has(i));
        const messagesExtra: Message[] = [...note];
        for (const gid of others) {
          const back = stranded.filter((i) => was.get(i)!.includes(gid));
          if (!back.length) continue;
          const r = yield safe('Move', () => port.tag(back, gid));
          if (r.succeeded.length && r.inverse !== undefined) parts.push(r.inverse);
          if (r.failed.length || !r.ok) failed.push({ id: back[0]!, code: 'violation', message: `${back.join(', ')} lost ${groupLabel(gid)} and could not get it back` });
          else messagesExtra.push({ kind: 'info', text: `${back.join(', ')} stayed in ${groupLabel(gid)}: it could not move`, ids: back });
        }
        const succeeded = [...new Set([...untagged, ...tagged.succeeded])];
        return finish({ ok: failed.length === 0, succeeded, failed, inverse: parts.length ? new Composite(parts) : undefined }, 'Move', messagesExtra);
      }
      case 'remove-from-scope': {
        if (ctx.scope.kind !== 'group') return refuse('only inside a group');
        const g = ctx.scope.group; // the group the person was in when they asked
        const r = yield safe('Remove', () => port.untag(ids, g));
        deselect();
        return finish(r, 'Remove');
      }
      case 'rename-group': {
        const group = own(args, 'group');
        const raw = own(args, 'name');
        const name = typeof raw === 'string' ? raw.trim() : '';
        const by = own(args, 'by') ?? 'id';
        if (typeof group !== 'string' || !knownGroup(group)) return refuse('say which group to rename');
        if (!name) return refuse('a group needs a name');
        if (by !== 'id' && by !== 'label') return refuse("rename by 'id' or by 'label'");
        const r = yield safe('Rename', () => port.renameGroup!(group, name, { by }));
        const moved = follow(group, r.ok ? r.created : undefined);
        const out = finish(r, 'Rename');
        if (moved && out.inverse !== undefined) scopeMoves.set(out.inverse, [group, r.created!]);
        return out;
      }
      case 'merge-groups': {
        const from = own(args, 'from');
        const into = own(args, 'into');
        if (typeof from !== 'string' || typeof into !== 'string' || !knownGroup(from) || !knownGroup(into)) return refuse('say which group to merge (from) into which (into)');
        if (from === into) return refuse('a group cannot be merged into itself');
        const r = yield safe('Merge', () => port.mergeGroups!(from, into));
        const moved = follow(from, r.ok ? into : undefined);
        const out = finish(r, 'Merge');
        if (moved && out.inverse !== undefined) scopeMoves.set(out.inverse, [from, into]);
        return out;
      }
      case 'delete': {
        const r = yield safe('Delete', () => port.deleteItems(ids));
        deselect();
        return finish(r, 'Delete');
      }
      case 'revert': {
        const given = Object.hasOwn(args, 'inverse');
        const inverse = given ? args.inverse : lastInverse;
        if (inverse === undefined || inverse === null) return refuse('nothing to undo');
        // an inverse is a capability: only one this model handed out, or one the port vouches for
        const vouched = typeof inverse === 'object' && (issued.has(inverse) || port.isInverse?.(inverse) === true);
        if (!vouched) return refuse('that is not something this view can undo');
        const out = finish(yield* revert(inverse), 'Undo');
        const move = scopeMoves.get(inverse);
        if (out.ok && move && follow(move[1], move[0])) {
          scopeMoves.delete(inverse);
          changed();
        }
        const filed = triageInverses.get(inverse);
        if (out.ok && filed !== undefined) {
          const at = doneIds.lastIndexOf(filed);
          if (at >= 0) doneIds.splice(at, 1);
          triageInverses.delete(inverse);
          changed();
        }
        return out;
      }
      default:
        return refuse(`${id} is not a write`);
    }
  }

  const textMatches = (row: ItemRow<R>): boolean => {
    const needle = filterText.trim().toLowerCase();
    return !needle || `${row.label}\n${port.searchText?.(row.record) ?? ''}`.toLowerCase().includes(needle);
  };
  const sourceText = (source: TriageSource): { text?: string; problem?: string } => resolveTriageSource(source, (id) => options.savedViews?.(id) as SavedViewRecord | undefined);
  const triage = (): TriageState<R> => {
    const source: TriageSource = view.layout.kind === 'triage' ? view.layout.source : 'untagged';
    const wanted = sourceText(source);
    if (wanted.problem) return { queue: [], current: undefined, remaining: 0, done: doneIds.length, problem: wanted.problem };
    const sourceNeedle = (wanted.text ?? '').trim().toLowerCase();
    const s = snapshot();
    const unfiled = s.records
      .filter((r) => !(s.chips.get(port.idOf(r)) ?? []).some(isStaticChip))
      .map((r): ItemRow<R> => ({ id: port.idOf(r), label: labelOf(r), record: r, chips: s.chips.get(port.idOf(r)) ?? [], selected: false }))
      .filter(textMatches)
      .filter((r) => !sourceNeedle || `${r.label}\n${port.searchText?.(r.record) ?? ''}`.toLowerCase().includes(sourceNeedle));
    const stillUnfiled = new Set(unfiled.map((r) => r.id));
    skipOrder = skipOrder.filter((i) => stillUnfiled.has(i)); // an item filed (by anyone) leaves the skipped; unfiled again it is at the front
    const skipped = new Set(skipOrder);
    const front = unfiled.filter((r) => !skipped.has(r.id));
    const byId = new Map(unfiled.map((r) => [r.id, r] as const));
    const queue = [...front, ...skipOrder.map((i) => byId.get(i)).filter((r): r is ItemRow<R> => r !== undefined)];
    return { queue, current: queue[0], remaining: queue.length, done: doneIds.length };
  };

  const timelineView = (): TimelineView<R> => {
    if (view.layout.kind !== 'timeline' && view.layout.kind !== 'calendar') return { entries: [], undated: [] };
    // a calendar places its items by one date field, as a timeline without spans
    const cfg = view.layout.kind === 'timeline' ? view.layout : { startField: view.layout.dateField, endField: undefined };
    const shown = rows();
    const byId = new Map<string, ItemRow<R>>();
    for (const r of shown) if (!byId.has(r.id)) byId.set(r.id, r);
    // a record with no id, or an id seen before, cannot be placed: it is undated, and the rest are still drawn
    const rowOf = new Map(shown.map((x) => [x.record, x] as const));
    const seen = new Set<string>();
    const bad: { id: string; reason: UndatedReason; row: ItemRow<R> }[] = [];
    const wrapped: Record<string, unknown>[] = [];
    for (const r of snapshot().records) {
      const id = port.idOf(r);
      const rec = r as Record<string, unknown>;
      const row = rowOf.get(r);
      if (id === '' || seen.has(id)) {
        if (row) bad.push({ id, reason: id === '' ? 'no-id' : 'same-id', row });
        continue;
      }
      seen.add(id);
      const val = (f: string): unknown => port.fieldOf?.(r, f) ?? rec[f];
      wrapped.push({ id, [cfg.startField]: val(cfg.startField), ...(cfg.endField ? { [cfg.endField]: val(cfg.endField) } : {}) });
    }
    const m = timelineModel(wrapped as { id: string }[], { startField: cfg.startField, endField: cfg.endField });
    const inView = new Set(shown.map((r) => r.id));
    return {
      entries: m.entries.filter((e) => inView.has(e.id)).map((e) => ({ ...e, row: byId.get(e.id)! })),
      undated: [...m.undated.filter((u) => inView.has(u.id)).map((u) => ({ id: u.id, reason: u.reason, row: byId.get(u.id)! })), ...bad],
    };
  };

  const scopes = (): ScopeEntry[] => {
    const { ids, chips, groups } = snapshot();
    const inGroup = new Map<string, number>();
    let unfiled = 0;
    for (const id of ids) {
      const cs = chips.get(id) ?? [];
      if (!cs.some(isStaticChip)) unfiled++;
      for (const g of new Set(cs.map((c) => c.group))) inGroup.set(g, (inGroup.get(g) ?? 0) + 1);
    }
    return [
      { id: ALL, label: 'All items', scope: { kind: 'all' }, count: ids.length },
      { id: UNFILED, label: 'Unfiled', scope: { kind: 'unfiled' }, count: unfiled },
      ...groups.map((g): ScopeEntry => ({ id: g.id, label: g.label ?? g.id, scope: { kind: 'group', group: g.id }, count: inGroup.get(g.id) ?? 0 })),
    ];
  };

  let panelsMemo: { key: string; panels: FacetPanel[] } | undefined;
  const facets = (): FacetPanel[] => {
    const { facets: list } = portFacets();
    if (list.length === 0 || view.layout.kind === 'triage') return [];
    const key = `${epoch}|${JSON.stringify(scope)}|${JSON.stringify(termsObject())}|${filterText}`;
    if (panelsMemo?.key === key) return panelsMemo.panels;
    panelsMemo = { key, panels: computePanels(list) };
    return panelsMemo.panels;
  };
  const computePanels = (list: readonly PortFacet[]): FacetPanel[] => {
    const s = snapshot();
    const needle = filterText.trim().toLowerCase();
    // the items the scope and the text filter keep; each panel's counts then leave out its own choice
    const kept = s.records.filter((r) => inScope(port.idOf(r)) && (!needle || `${labelOf(r)}\n${port.searchText?.(r) ?? ''}`.toLowerCase().includes(needle))).map((r) => port.idOf(r));
    return list.map((f): FacetPanel => {
      const chosen = terms.get(f.space) ?? new Set<string>();
      const counts = new Map<string, number>();
      for (const id of kept) if (matchesFacets(id, f.space)) for (const v of new Set(f.of(id))) counts.set(v, (counts.get(v) ?? 0) + 1);
      return {
        space: f.space,
        label: f.label ?? f.space,
        values: f.values.map((v) => ({ id: v.id, label: v.label ?? v.id, count: counts.get(v.id) ?? 0, selected: chosen.has(v.id) })),
        active: chosen.size > 0,
      };
    });
  };

  return {
    view,
    state: () => ({ scope, facets: termsObject(), filterText, messages }),
    facets,
    itemsKey: () =>
      view.layout.kind === 'triage'
        ? (() => {
            const t = triage(); // its queue is what items() shows: whatever decides it (a saved view's text too) is in it
            return `${epoch}|triage|${t.problem ?? ''}|${t.queue.map((r) => r.id).join('\u0000')}`;
          })()
        : (base(), rowsMemo!.key),
    items: rows,
    scopes,
    selection,
    inspected: () => rows().filter((r) => r.selected),
    tagging,
    groups: () => snapshot().groups,
    triage,
    timeline: timelineView,
    commands,
    dispatch,
    async settled() {
      while (tail) await tail;
    },
    busy: () => tail !== undefined,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh() {
      dataChanged();
      lastInverse = undefined;
      changed();
    },
    dispose() {
      stop?.();
      listeners.clear();
    },
    toSavedView(name) {
      // a group scope shows smart and inherited members too, so the flags say so
      const scopePart = scope.kind === 'group' ? { group: scope.group, descendants: true, includeSmart: true } : scope.kind === 'unfiled' ? { group: UNFILED, descendants: false, includeSmart: false } : undefined;
      return SavedViewSchema.parse({
        name: name.trim() === '' ? 'View' : name,
        viewConfig: view,
        ...(filterText ? { filter: { text: filterText } } : {}),
        ...(scopePart ? { scope: scopePart } : {}),
        ...(terms.size ? { facets: termsObject() } : {}),
      });
    },
    toShareableView(name) {
      const saved = (this as unknown as ViewModel<R>).toSavedView(name);
      return { ...saved, viewConfig: inlineSavedViews(saved.viewConfig, (id) => options.savedViews?.(id)) };
    },
    applySavedView(saved) {
      const g = saved.scope?.group;
      const info: Message[] = [];
      if (g === undefined || g === ALL) scope = { kind: 'all' };
      else if (g === UNFILED) scope = { kind: 'unfiled' };
      else if (knownGroup(g)) scope = { kind: 'group', group: g };
      else {
        scope = { kind: 'all' };
        info.push({ kind: 'info', text: `the group ${JSON.stringify(g)} of this view no longer exists: showing everything` });
      }
      // the facets' choices: a space or a value this data no longer has is dropped, and said
      const { byId } = portFacets();
      const nextTerms = new Map<string, Set<string>>();
      const gone: string[] = [];
      const omitted: string[] = [];
      for (const [space, values] of Object.entries(isRecord(saved.facets) ? saved.facets : {})) {
        const fc = byId.get(space);
        if (!fc) {
          if (port.facets?.().some((x) => x.space === space)) omitted.push(JSON.stringify(space));
          else gone.push(`the facet ${JSON.stringify(space)}`);
          continue;
        }
        if (!Array.isArray(values)) continue;
        const known = new Set(fc.values.map((v) => v.id));
        const keep = values.filter((v) => known.has(v));
        for (const v of values) if (!known.has(v)) gone.push(`${JSON.stringify(v)} of ${fc.label ?? space}`);
        if (keep.length) nextTerms.set(space, new Set(keep));
      }
      terms = nextTerms;
      if (gone.length) info.push({ kind: 'info', text: `no longer in the data, so not applied: ${gone.join(', ')}` });
      if (omitted.length) info.push({ kind: 'info', text: `not a facet of this lens, so not applied: ${omitted.join(', ')}` });
      const f = saved.filter;
      filterText = isRecord(f) && typeof f.text === 'string' ? f.text : '';
      const unapplied = [saved.sort ? 'sort' : '', saved.group ? 'group' : '', JSON.stringify(saved.viewConfig) !== JSON.stringify(view) ? 'the lens (viewConfig)' : ''].filter(Boolean);
      if (unapplied.length) info.push({ kind: 'info', text: `not applied by this model: ${unapplied.join(', ')} (build the model with that lens to change it)` });
      mode = 'ids';
      selectedIds = new Set();
      messages = info;
      changed();
    },
  };
}
