/**
 * `capabilitiesOf`: what a collection offers the view menu (i2mint/polytag#3, S3), derived from
 * its group spaces and profile, in the shape `availableViews` takes. The tag-aware side of the
 * menu: the menu itself (`polytag/views`) knows only the plain `CollectionCapabilities` record.
 */

import { resolveProfile } from '@zodal/groups-core';
import type { SpaceSnapshot } from './model/snapshot.js';
import type { CollectionCapabilities } from './views/index.js';
import type { SpaceProfile } from './facade.js';

export interface CapabilitiesOptions {
  /** The profile of the primary space (its cap on groups per item). */
  readonly profile?: SpaceProfile;
  /** Field roles the caller knows (`date`, `start`, `cover`...): carried through. */
  readonly roles?: CollectionCapabilities['roles'];
}

/**
 * Families come from the nodes of every space that carry a family rule; a family is exclusive
 * (one tag per item) only when every space that declares it says so. `maxGroupsPerItem` is the
 * profile's.
 */
export function capabilitiesOf(spaces: Readonly<Record<string, SpaceSnapshot>>, options: CapabilitiesOptions = {}): CollectionCapabilities {
  const families = new Map<string, boolean>();
  for (const space of Object.values(spaces)) {
    for (const node of space.nodes) {
      if (node.family === undefined) continue;
      const exclusive = node.family.maxPerItem === 1;
      families.set(node.id, (families.get(node.id) ?? true) && exclusive);
    }
  }
  return {
    ...(options.roles ? { roles: options.roles } : {}),
    ...(families.size ? { families: [...families].map(([name, exclusive]) => ({ name, exclusive })) } : {}),
    maxGroupsPerItem: options.profile ? resolveProfile(options.profile).maxGroupsPerItem : null,
  };
}
