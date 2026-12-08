/**
 * `polytag/backends` — the backend menu: where item records (and their content) live.
 *
 * Tag-agnostic: this subpath must never import `@zodal/groups-*` (ADR 0001
 * §Consequences; enforced in CI by `scripts/check-boundaries.mjs`). Membership modes
 * (embedded ids vs a `GroupStore`) depend on zodal-groups, so they belong to the root
 * entry, not here.
 *
 * extraction candidate: zodal (the first consumer without tags)
 *
 * Two catalogs: document backends (`defaultBackends()`: where a collection's one JSON document lives)
 * and content backends (`defaultContentBackends()`: where an item's content lives, by record id and
 * field). zodal's `ProviderDescriptor`s join either through `polytag/providers` (ADR 0003).
 */

import { createRegistry, type Registry } from '../internal/registry.js';

export type { Registry, RegistryOptions } from '../internal/registry.js';

/** Create an empty backend catalog; `keyOf` gives each descriptor's unique key. */
export function createBackendCatalog<D>(keyOf: (descriptor: D) => string): Registry<D> {
  return createRegistry(keyOf, { kind: 'backend' });
}

export * from './documents.js';
export * from './content.js';
export type { DirEntryLike, FolderFsLike } from './folder.js';
