/**
 * `tagged(app)` from `polytag/tagged`: the app's data as `@zodal/groups-collection`'s tagged collection, so the
 * operations of i2mint/polytag#4 and #7 (tag, untag, rename and merge a group, reorder in a
 * group, remove from a group, delete an item, every one with an inverse, and its `commands`)
 * are zodal-groups' own, not re-implemented here.
 *
 * Each space keeps its memberships where the caller says: `embedded: { tags: 'tags' }` puts
 * the `tags` space on each record's `tags` field (annals' `meta.json`); every other space is a
 * `GroupStore` (in memory, over the space's snapshot). The records go to `provider` (default:
 * an in-memory provider over the app's records). `@zodal/groups-collection` and
 * `@zodal/store` are optional peers of the package, imported by this subpath and nowhere else,
 * so the root entry carries neither import nor their types. Importing this subpath without them
 * fails at load with the runtime's own module-not-found error naming the package; both are needed
 * even when a `provider` is given.
 *
 * **A detached copy.** Each call builds its own collection from the app's data as it was at
 * `polytag()`; what is done through it is not seen by `app.collection`, `mount` or `open`
 * (which run on polytag's own in-memory port), nor by another `tagged()` call. Read the state
 * back from the returned collection (`space()`, `provider`) or persist it with the provider.
 * `taggedPort(collection)` (below) is the view model's port over it (ADR 0004): a view built on that
 * port and the collection share one state.
 *
 * An embedded space holds `contains` memberships only (the group ids on the record field, in
 * rank order); group labels, family rules and group-to-group edges become its `vocabulary`.
 * A record edge of another kind (`related`, `alias_of`...) is refused: use a store space.
 * `ordered` spaces must be store spaces (a record field cannot hold a rank).
 */
import { createMemoryGroupStore, toSnapshot, type Edge, type Node } from '@zodal/groups-core';
import { defineTaggedCollection, isEmptyInverse, type CollectionInverse, type Failure, type OperationResult, type TaggedCollection } from '@zodal/groups-collection';
import { createInMemoryProvider } from '@zodal/store';
import type { CollectionSeed } from './collection-seed.js';
import type { MountedPortApp, PolytagApp, SpaceProfile } from './facade.js';
import { compareOrder, edgeIdMinter, type SnapshotEdge, type SnapshotNode, type SpaceSnapshot } from './model/snapshot.js';
import { collectionPortOf, type SeedPort } from './seed-port.js';
import type { AsyncCollectionPort, PortChange, PortFailure, WriteResult } from './views/model.js';

/** Options of `tagged(app)`. */
export interface TaggedOptions {
  /** Spaces whose memberships live on a record field: `{ spaceName: 'fieldName' }`. The others are group stores. */
  readonly embedded?: Readonly<Record<string, string>>;
  /** Where the records live. Default: an in-memory provider over the app's records. */
  readonly provider?: unknown;
  /** The command id prefix (`<namespace>.tag`, ...). Default `groups`. */
  readonly commandNamespace?: string;
}

/** What `tagged` reads of a `polytag()` app. */
export interface AppLike {
  readonly collection: CollectionSeed;
  readonly spaces: Readonly<Record<string, { readonly snapshot: SpaceSnapshot; readonly profile: SpaceProfile; readonly ordered?: boolean }>>;
}

/** Group nodes (labels, family rules) and group-to-group edges: what a record field cannot carry. */
function vocabularyOf(snapshot: SpaceSnapshot, isRecord: ReadonlySet<string>): { nodes: Node[]; edges: Edge[] } {
  const edges = snapshot.edges.filter((e) => !isRecord.has(e.child));
  const inEdge = new Set(edges.flatMap((e) => [e.parent, e.child]));
  // A bare group is derived from the records; declaring it would make it unrenamable.
  const nodes = snapshot.nodes.filter((n) => !isRecord.has(n.id) && (n.label !== undefined || n.family !== undefined || inEdge.has(n.id)));
  return { nodes: nodes as unknown as Node[], edges: edges as unknown as Edge[] };
}

/** Every edge with an id (a group store keys its edges by id: edges given without one, as a seed may give them, would collapse into one). */
function withIds(edges: readonly SnapshotEdge[]): SnapshotEdge[] {
  const mint = edgeIdMinter();
  return edges.map((e) => (typeof e.id === 'string' && e.id !== '' ? e : { ...e, id: mint(e.parent, e.child, e.kind) }));
}

/** The tagged collection over an app's data (`polytag()`'s result). See the module docstring. */
export async function tagged(app: AppLike, options: TaggedOptions = {}): Promise<TaggedCollection<Record<string, unknown>>> {
  const embedded = options.embedded ?? {};
  for (const name of Object.keys(embedded)) {
    if (!(name in app.spaces)) throw new Error(`tagged: space '${name}' is not in the data; the data has: ${Object.keys(app.spaces).join(', ') || '(none)'}`);
  }
  const isRecord = new Set(app.collection.records.map((r) => r.id));
  for (const name of Object.keys(embedded)) {
    const space = app.spaces[name]!;
    if (space.ordered) throw new Error(`tagged: space '${name}' is ordered, so it cannot be embedded in a record field (a field holds no rank); make it a store space`);
    const other = space.snapshot.edges.find((e) => isRecord.has(e.child) && e.kind !== 'contains');
    if (other) throw new Error(`tagged: embedded space '${name}' has a '${other.kind}' edge on record '${other.child}'; an embedded space holds 'contains' memberships only: make it a store space`);
  }
  let provider = options.provider;
  if (!provider) {
    const parentsOf = (space: string, id: string): string[] => {
      const edges = app.spaces[space]!.snapshot.edges.filter((e) => e.child === id);
      const ranked = [...edges].sort((a, b) => compareOrder(a.order, b.order));
      return [...new Set(ranked.map((e) => e.parent))];
    };
    const rows = app.collection.records.map((r) => {
      const row: Record<string, unknown> = { ...(typeof r.payload === 'object' && r.payload !== null ? r.payload : {}), id: r.id };
      if (r.label !== undefined) row.label = r.label;
      for (const [space, field] of Object.entries(embedded)) row[field] = parentsOf(space, r.id);
      return row;
    });
    provider = createInMemoryProvider(rows as { id: string }[]);
  }
  const spaces = Object.fromEntries(
    Object.entries(app.spaces).map(([name, { snapshot, profile, ordered }]) => {
      const overrides = ordered ? { overrides: { ordered: true } } : {};
      return [
      name,
      name in embedded
        ? { profile, ...overrides, edges: { embedded: embedded[name]! }, vocabulary: vocabularyOf({ nodes: snapshot.nodes, edges: withIds(snapshot.edges) }, isRecord) }
        : { profile, edges: createMemoryGroupStore({ profile, ...overrides, snapshot: { nodes: snapshot.nodes as unknown as Node[], edges: withIds(snapshot.edges) as unknown as Edge[] } as never }) },
      ];
    }),
  );
  return defineTaggedCollection({
    provider: provider as never,
    spaces,
    ...(options.commandNamespace ? { commandNamespace: options.commandNamespace } : {}),
  }) as unknown as TaggedCollection<Record<string, unknown>>;
}

// ---- the view model's port over a tagged collection (i2mint/polytag#52, ADR 0004 §5) ----

/** Options of {@link taggedPort}. */
export interface TaggedPortOptions {
  /** The space whose memberships the view shows and writes. Default: the collection's `defaultSpace`. */
  readonly space?: string;
  /** Records are read in pages of this size. Default 1000. */
  readonly pageSize?: number;
  /** Where a failure to read the collection again goes (the write itself stands). Default: `console.error`. */
  readonly onReadError?: (error: unknown) => void;
}

/** The port over a tagged collection, plus the current state as a seed. */
export interface TaggedPort extends AsyncCollectionPort<SnapshotNode> {
  /** The space whose memberships the port shows and writes. */
  readonly space: string;
  /** The collection's records and spaces as last read (tags made in the view and not yet used are not in it). */
  toSeed(): CollectionSeed;
  /** Read the records and the spaces again. Overlapping calls share one read, and a call made during a read gets a read that starts after it. */
  reload(): Promise<void>;
  /** Stop listening to the collection, and stop telling listeners. */
  dispose(): void;
}

/** Several of the collection's inverses, undone last first. What a partial undo did not take back stays in `parts`, so undoing again retries only that. */
class Inverses {
  constructor(public parts: readonly unknown[]) {}
}

const slugOf = (name: string): string => name.trim().toLowerCase().replace(/\s+/g, '-');
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * The view model's port over a tagged collection: reads come from an in-memory seed port built from
 * the collection's records and spaces (so chips, groups, families and smart groups have one
 * implementation), writes go to the collection and answer when it has written and the reads are
 * fresh, the inverse is the collection's own, and a change made through the collection by anyone
 * else is read again and told to `subscribe`. Several views may share one port: each of its writes
 * is told to every listener, with the write's result as `origin`, so the view that made it keeps
 * its undo.
 *
 * A new tag made with nothing selected exists in the view until something is tagged with it: a
 * tagged collection keeps a group by its memberships (in a store space, by its node, which the first
 * tagging creates with the name as its label; an embedded space keeps no label, so the tag reads as
 * its id). A change someone else makes while one of this port's writes is in flight is read (every
 * write reads again) but cannot be told apart from that write, so it does not drop the view's undo.
 */
export async function taggedPort(collection: TaggedCollection<Record<string, unknown>>, options: TaggedPortOptions = {}): Promise<TaggedPort> {
  const space = options.space ?? collection.defaultSpace;
  if (!collection.spaceNames.includes(space)) throw new Error(`taggedPort: space '${space}' is not in the collection; it has: ${collection.spaceNames.join(', ')}`);
  const pageSize = options.pageSize ?? 1000;
  const onReadError = options.onReadError ?? ((error: unknown) => console.error('polytag: reading the tagged collection again failed', error));
  const idField = collection.idField;
  /** Groups made in the view and not yet tagged with (their label, by id). */
  const pending = new Map<string, string>();
  let seed: CollectionSeed = { records: [], spaces: {} };
  let inner: SeedPort;

  const readRecords = async (): Promise<SnapshotNode[]> => {
    const out = new Map<string, SnapshotNode>();
    for (let page = 1; ; page++) {
      const r = await collection.provider.getList({ pagination: { page, pageSize } });
      const before = out.size;
      for (const row of r.data as Record<string, unknown>[]) {
        const { [idField]: id, label, ...payload } = row;
        out.set(String(id), { id: String(id), ...(typeof label === 'string' ? { label } : {}), ...(Object.keys(payload).length ? { payload } : {}) } as SnapshotNode);
      }
      // a short page, the total reached, or a page with nothing new (a provider that ignores pagination) ends it
      if (r.data.length < pageSize || (typeof r.total === 'number' && out.size >= r.total) || out.size === before) return [...out.values()];
    }
  };
  const rebuild = (): void => {
    const spaces = seed.spaces as Record<string, SpaceSnapshot>;
    const shown = spaces[space]!;
    const present = new Set(shown.nodes.map((n) => n.id));
    const extra = [...pending].filter(([id]) => !present.has(id)).map(([id, label]) => ({ id, label }));
    inner = collectionPortOf(extra.length ? { records: seed.records, spaces: { ...spaces, [space]: { nodes: [...shown.nodes, ...extra], edges: shown.edges } } } : seed, { space });
  };
  const readOnce = async (): Promise<void> => {
    await collection.load();
    const records = await readRecords();
    const spaces: Record<string, SpaceSnapshot> = {};
    for (const name of collection.spaceNames) spaces[name] = toSnapshot(collection.space(name)) as unknown as SpaceSnapshot;
    for (const id of pending.keys()) if (spaces[space]!.nodes.some((n) => n.id === id)) pending.delete(id); // the collection has it now
    seed = { records, spaces };
    rebuild();
  };
  let reading: Promise<void> | undefined;
  let next: Promise<void> | undefined;
  const reload = (): Promise<void> => {
    if (next) return next;
    if (!reading) return start();
    next = reading.catch(() => {}).then(() => {
      next = undefined;
      return start();
    });
    return next;
    function start(): Promise<void> {
      const run = readOnce().finally(() => {
        if (reading === run) reading = undefined;
      });
      reading = run;
      return run;
    }
  };
  await reload();

  const listeners = new Set<(change?: PortChange) => void>();
  const notify = (change?: PortChange): void => listeners.forEach((l) => l(change));
  let disposed = false;
  let own = 0; // a write of ours is in flight: the collection's notice of it is not someone else's change
  const stop = collection.subscribe(() => {
    if (own > 0 || disposed) return;
    reload().then(() => !disposed && notify(), onReadError);
  });

  /** A refusal as the view words it: a family rule says what the item holds and what to remove (the collection's own reason otherwise). */
  const failuresOf = (r: OperationResult<Record<string, unknown>>): PortFailure[] => {
    let families: Map<string, number> | undefined; // read once per write, and only if a family refused
    const maxOf = (family: string): number => {
      families ??= new Map(toSnapshot(collection.space(space)).nodes.flatMap((n) => {
        const max = (n as { family?: { maxPerItem?: number } }).family?.maxPerItem;
        return max === undefined ? [] : [[String(n.id), max] as const];
      }));
      return families.get(family) ?? 1;
    };
    const groupLabel = (id: string): string => inner.groups().find((g) => g.id === id)?.label ?? id;
    const itemLabel = (id: string): string => {
      const rec = inner.list().find((x) => inner.idOf(x) === id);
      return rec ? inner.labelOf!(rec) : id;
    };
    return r.failed.map((f: Failure): PortFailure => {
      const family = f.violations?.find((v) => v.code === 'maxPerFamily') as { family?: string; values?: readonly string[] } | undefined;
      if (family?.family && family.values) {
        // what the item holds now (as last read): never the tag being added
        const has = new Set(inner.memberships(f.id).filter((m) => m.kind === 'static').map((m) => m.group));
        const held = family.values.filter((g) => has.has(g)).map(groupLabel);
        const max = maxOf(family.family);
        const allowed = max === 1 ? `only one ${groupLabel(family.family)} tag is allowed` : `only ${max} ${groupLabel(family.family)} tags are allowed`;
        return { id: f.id, code: 'violation', message: held.length ? `${itemLabel(f.id)} already has ${held.join(', ')}; ${allowed}` : `${itemLabel(f.id)}: ${allowed}`, ...(held.length ? { fix: `remove ${held.join(', ')} first` } : {}) };
      }
      return { id: f.id, code: f.code === 'violation' || (f.violations?.length ?? 0) > 0 ? 'violation' : f.code, message: f.reason };
    });
  };
  const toWrite = (r: OperationResult<Record<string, unknown>>, created?: string): WriteResult => ({
    ok: r.ok,
    succeeded: [...r.succeeded],
    failed: failuresOf(r),
    ...(created !== undefined ? { created } : {}),
    ...(isEmptyInverse(r.inverse) ? {} : { inverse: r.inverse }),
  });
  /**
   * Run one write of ours, read again before answering (so the model's next read is fresh), and
   * tell every listener, with the result as its origin, before answering. A failed read does not undo or hide the
   * write: its result (and its inverse) still comes back, and the error goes to `onReadError`.
   */
  const write = async (run: () => Promise<WriteResult>): Promise<WriteResult> => {
    own++;
    let result: WriteResult;
    try {
      result = await run();
      await reload().catch(onReadError);
    } finally {
      own--;
    }
    // before answering, in write order: every view drops an undo older than this write, and the view
    // that made it then sets its new undo from the result
    if (!disposed) notify({ origin: result });
    return result;
  };
  const tagInto = (ids: readonly string[], group: string): Promise<WriteResult> =>
    write(async () => {
      const label = pending.get(group);
      const r = label === undefined ? await collection.tag(ids, group, { space }) : await collection.bulkTag(ids, { space, add: [group], ...(collection.storesLabels(space) ? { labels: { [group]: label } } : {}) });
      return toWrite(r);
    });
  /** Each part on its own: a part that fails or throws does not lose what the others did. */
  const revertOne = async (inverse: unknown): Promise<WriteResult> => {
    if (!(inverse instanceof Inverses)) return toWrite(await collection.revert(inverse as CollectionInverse<Record<string, unknown>>));
    const redo: unknown[] = [];
    const left: unknown[] = [];
    const failed: PortFailure[] = [];
    const reverted: string[] = [];
    for (const part of [...inverse.parts].reverse()) {
      let r: WriteResult;
      try {
        r = await revertOne(part);
      } catch (error) {
        r = { ok: false, succeeded: [], failed: [{ id: '', code: 'error', message: messageOf(error) }] };
      }
      failed.push(...r.failed);
      if (r.ok) reverted.push(...r.succeeded);
      else left.unshift(part);
      if (r.inverse !== undefined) redo.unshift(r.inverse);
    }
    inverse.parts = left; // undoing again takes back only what this did not
    const ok = left.length === 0;
    // a partial undo reports what it took back, with its redo; what it did not stays in `inverse.parts`
    return { ok, succeeded: ok ? ['undo'] : reverted, failed, ...(redo.length ? { inverse: redo.length === 1 ? redo[0] : new Inverses(redo) } : {}) };
  };

  return {
    space,
    list: () => inner.list(),
    idOf: (r) => inner.idOf(r),
    labelOf: (r) => inner.labelOf!(r),
    searchText: (r) => inner.searchText?.(r) ?? '',
    fieldOf: (r, f) => inner.fieldOf?.(r, f),
    memberships: (id) => inner.memberships(id),
    groups: () => inner.groups(),
    facets: () => inner.facets(),
    tag: tagInto,
    untag: (ids, group) => write(async () => toWrite(await collection.untag(ids, group, { space }))),
    retag: (ids, { remove, add }) => write(async () => toWrite(await collection.bulkTag(ids, { space, add: [add], remove: [...remove] }))),
    renameGroup: (group, name, { by }) =>
      write(async () => {
        const id = by === 'label' ? group : slugOf(name);
        const label = inner.groups().find((g) => g.id === group)?.label;
        const r = toWrite(await collection.renameGroup(group, by === 'label' ? name.trim() : id, { space, by }));
        if (!r.ok) return r;
        // a space that stores labels would go on showing the old one
        if (by === 'label' || label === undefined || label === name.trim()) return { ...r, created: id };
        const shown = toWrite(await collection.renameGroup(id, name.trim(), { space, by: 'label' }));
        return { ...r, ok: shown.ok, failed: shown.failed, created: id, inverse: new Inverses([r.inverse, shown.inverse].filter((x) => x !== undefined)) };
      }),
    mergeGroups: (from, into) =>
      write(async () => {
        const parents = new Map(inner.groups().map((g) => [g.id, g.parents ?? []]));
        const under = (child: string, ancestor: string, seen = new Set<string>()): boolean =>
          (parents.get(child) ?? []).some((p) => p === ancestor || (!seen.has(p) && seen.add(p) !== undefined && under(p, ancestor, seen)));
        if (under(into, from) || under(from, into)) return { ok: false, succeeded: [], failed: [{ id: from, code: 'violation', message: `${from} and ${into} are nested one in the other` }] };
        return toWrite(await collection.mergeGroups(from, into, { space }));
      }),
    createGroup: async (name) => {
      const slug = slugOf(name);
      if (!slug) return { ok: false, succeeded: [], failed: [{ id: '', code: 'invalid', message: 'a tag needs a name' }] };
      const existing = inner.groups().find((g) => g.id === slug || (g.label ?? g.id).toLowerCase() === name.trim().toLowerCase());
      if (existing) return { ok: true, succeeded: [], failed: [], created: existing.id };
      let id = slug;
      const taken = (x: string): boolean => seed.records.some((r) => r.id === x) || inner.groups().some((g) => g.id === x);
      for (let n = 2; taken(id); n++) id = `${slug}-${n}`;
      pending.set(id, name.trim());
      rebuild();
      return { ok: true, succeeded: [], failed: [], created: id };
    },
    createItem: (record, { groups }) =>
      write(async () => {
        const raw = record as Record<string, unknown>;
        const label = typeof raw.label === 'string' ? raw.label : typeof raw.title === 'string' ? raw.title : 'Untitled';
        const r = await collection.create({ label }, { groups: { [space]: [...groups] } });
        const made = r.record?.[idField];
        return toWrite(r, made === undefined ? undefined : String(made));
      }),
    deleteItems: (ids) =>
      write(async () => {
        const parts: unknown[] = [];
        const succeeded: string[] = [];
        const failed: PortFailure[] = [];
        for (const id of ids) {
          try {
            const r = toWrite(await collection.deleteItem(id));
            succeeded.push(...r.succeeded);
            failed.push(...r.failed);
            if (r.inverse !== undefined) parts.push(r.inverse);
          } catch (error) {
            failed.push({ id, code: 'error', message: messageOf(error) }); // the items deleted before it keep their undo
          }
        }
        return { ok: failed.length === 0, succeeded, failed, ...(parts.length ? { inverse: parts.length === 1 ? parts[0] : new Inverses(parts) } : {}) };
      }),
    revert: (inverse) => write(() => revertOne(inverse)),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    toSeed: () => structuredClone(seed),
    reload,
    dispose() {
      disposed = true;
      stop();
      listeners.clear();
    },
  };
}

/** Options of {@link mountTagged}. */
export type MountTaggedOptions = TaggedPortOptions &
  (
    | (TaggedOptions & { readonly collection?: undefined })
    /** A tagged collection you already have (from `tagged(app)`): the view then shares its state with it (and `embedded`, `provider` and `commandNamespace` do not apply: they are the collection's). */
    | { readonly collection: TaggedCollection<Record<string, unknown>> }
  );

/** What {@link mountTagged} returns: the mounted view, and the collection and port it runs on. */
export interface MountedTagged extends MountedPortApp {
  readonly collection: TaggedCollection<Record<string, unknown>>;
  readonly port: TaggedPort;
}

/**
 * `app.mount` over a tagged collection, in one call: builds `tagged(app)` (or takes `options.collection`) and its
 * `taggedPort`, and mounts the view on that port, so the view, the collection and its `commands` share one state
 * (i2mint/polytag#68). Unlike `app.mount`, the data lives in the collection's provider: what is done in the view is
 * the collection's, not a copy. `destroy` stops the view; it also stops the port when this call built it, and leaves
 * a collection you passed in alone. Needs the optional peers, like the rest of this subpath; the root
 * entry's `mount` takes `{ port }` instead and imports neither.
 */
export async function mountTagged(app: PolytagApp, el: Element, options: MountTaggedOptions = {}): Promise<MountedTagged> {
  const collection = options.collection ?? (await tagged(app, options));
  const port = await taggedPort(collection, options);
  let mounted: MountedPortApp;
  try {
    mounted = app.mount(el, { port });
  } catch (error) {
    port.dispose();
    throw error;
  }
  return {
    ...mounted,
    collection,
    port,
    destroy() {
      mounted.destroy();
      port.dispose();
    },
  };
}
