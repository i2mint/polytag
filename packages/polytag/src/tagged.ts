/**
 * `app.tagged()`: the app's data as `@zodal/groups-collection`'s tagged collection, so the
 * operations of i2mint/polytag#4 and #7 (tag, untag, rename and merge a group, reorder in a
 * group, remove from a group, delete an item, every one with an inverse, and its `commands`)
 * are zodal-groups' own, not re-implemented here.
 *
 * Each space keeps its memberships where the caller says: `embedded: { tags: 'tags' }` puts
 * the `tags` space on each record's `tags` field (annals' `meta.json`); every other space is a
 * `GroupStore` (in memory, over the space's snapshot). The records go to `provider` (default:
 * an in-memory provider over the app's records). `@zodal/groups-collection` and
 * `@zodal/store` are optional peers, loaded here and nowhere else.
 */
import { createMemoryGroupStore, type Edge, type Node } from '@zodal/groups-core';
import type { TaggedCollection } from '@zodal/groups-collection';
import type { CollectionSeed } from './collection-seed.js';
import type { SpaceProfile } from './facade.js';
import type { SpaceSnapshot } from './model/snapshot.js';

/** Options of `app.tagged()`. */
export interface TaggedOptions {
  /** Spaces whose memberships live on a record field: `{ spaceName: 'fieldName' }`. The others are group stores. */
  readonly embedded?: Readonly<Record<string, string>>;
  /** Where the records live. Default: an in-memory provider over the app's records. */
  readonly provider?: unknown;
  /** The command id prefix (`<namespace>.tag`, ...). Default `groups`. */
  readonly commandNamespace?: string;
}

interface AppLike {
  readonly collection: CollectionSeed;
  readonly spaces: Readonly<Record<string, { readonly snapshot: SpaceSnapshot; readonly profile: SpaceProfile; readonly ordered?: boolean }>>;
}

async function load<T>(name: string, why: string, importer: () => Promise<T>): Promise<T> {
  try {
    return await importer();
  } catch (error) {
    throw new Error(`app.tagged() needs the optional peer '${name}' (${why}); install it. (${error instanceof Error ? error.message : String(error)})`);
  }
}

/** The tagged collection over an app's data. See the module docstring. */
export async function taggedOf(app: AppLike, options: TaggedOptions = {}): Promise<TaggedCollection<Record<string, unknown>>> {
  const embedded = options.embedded ?? {};
  for (const name of Object.keys(embedded)) {
    if (!(name in app.spaces)) throw new Error(`tagged: space '${name}' is not in the data; the data has: ${Object.keys(app.spaces).join(', ') || '(none)'}`);
  }
  const { defineTaggedCollection } = await load('@zodal/groups-collection', 'the operations', () => import('@zodal/groups-collection'));
  let provider = options.provider;
  if (!provider) {
    const { createInMemoryProvider } = await load('@zodal/store', 'the default record provider', () => import('@zodal/store'));
    const parentsOf = (space: string, id: string): string[] => app.spaces[space]!.snapshot.edges.filter((e) => e.child === id).map((e) => e.parent);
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
        ? { profile, ...overrides, edges: { embedded: embedded[name]! } }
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
