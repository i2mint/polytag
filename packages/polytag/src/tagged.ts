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
 * One state behind all of them needs the view model's port to take asynchronous writes (i2mint/polytag#47).
 *
 * An embedded space holds `contains` memberships only (the group ids on the record field, in
 * rank order); group labels, family rules and group-to-group edges become its `vocabulary`.
 * A record edge of another kind (`related`, `alias_of`...) is refused: use a store space.
 * `ordered` spaces must be store spaces (a record field cannot hold a rank).
 */
import { createMemoryGroupStore, type Edge, type Node } from '@zodal/groups-core';
import { defineTaggedCollection, type TaggedCollection } from '@zodal/groups-collection';
import { createInMemoryProvider } from '@zodal/store';
import type { CollectionSeed } from './collection-seed.js';
import type { SpaceProfile } from './facade.js';
import { compareOrder, type SpaceSnapshot } from './model/snapshot.js';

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
        ? { profile, ...overrides, edges: { embedded: embedded[name]! }, vocabulary: vocabularyOf(snapshot, isRecord) }
        : { profile, edges: createMemoryGroupStore({ profile, ...overrides, snapshot: { nodes: snapshot.nodes as unknown as Node[], edges: snapshot.edges as unknown as Edge[] } as never }) },
      ];
    }),
  );
  return defineTaggedCollection({
    provider: provider as never,
    spaces,
    ...(options.commandNamespace ? { commandNamespace: options.commandNamespace } : {}),
  }) as unknown as TaggedCollection<Record<string, unknown>>;
}
