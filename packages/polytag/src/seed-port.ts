/**
 * `collectionPortOf(seed)`: a collection seed (records and named group spaces) as a
 * `CollectionPort`, in memory (i2mint/polytag#4): what `app.mount(el)` draws over, and a plain
 * way to run a view model over data read from text. The data is copied; `toSeed()` gives the
 * current state back.
 *
 * Memberships are the `contains` edges of one space (the primary, `groups`, unless `space`
 * says): a record's chips are its parents. A node is a *group* when it is in the space but is
 * not a record. A group whose parent node carries a family rule (`family: { maxPerItem }`)
 * belongs to that family, and a tag that would give an item more than `maxPerItem` of the
 * family is refused with what to do. A `profile` adds the limits of that zodal-groups profile
 * (`maxParentsPerItem`). Every write returns an inverse (a snapshot) that `revert` takes back;
 * `isInverse` vouches for the ones this port issued.
 */

import { resolveProfile } from '@zodal/groups-core';
import type { CollectionSeed } from './collection-seed.js';
import { CONTAINS, defaultEdgeId, type SnapshotEdge, type SnapshotNode } from './model/snapshot.js';
import type { Chip, CollectionPort, GroupInfo, PortFailure, WriteResult } from './views/index.js';

export interface SeedPortOptions {
  /** The space whose edges are the memberships. Default `groups`, else the first. */
  readonly space?: string;
  /** A zodal-groups profile whose limits are enforced as well. */
  readonly profile?: Parameters<typeof resolveProfile>[0];
}

/** The port, plus the current state as a seed. */
export interface SeedPort extends CollectionPort<SnapshotNode> {
  toSeed(): CollectionSeed;
}

interface State {
  records: SnapshotNode[];
  spaces: Record<string, { nodes: SnapshotNode[]; edges: SnapshotEdge[] }>;
}

/** The port over a copy of `seed`. */
export function collectionPortOf(seed: CollectionSeed, options: SeedPortOptions = {}): SeedPort {
  const names = Object.keys(seed.spaces);
  const space = options.space ?? (names.includes('groups') ? 'groups' : names[0]);
  if (space === undefined || !names.includes(space)) {
    throw new Error(`space ${JSON.stringify(options.space ?? '')} is not in the data; the data has: ${names.join(', ') || '(none)'}`);
  }
  const limits = options.profile ? resolveProfile(options.profile) : undefined;
  let state: State = clone({ records: seed.records, spaces: seed.spaces } as State);
  const issued = new WeakSet<object>();
  let counter = 0;

  const recordIds = (): Set<string> => new Set(state.records.map((r) => r.id));
  const sp = (): State['spaces'][string] => state.spaces[space]!;
  const nodeOf = (id: string): SnapshotNode | undefined => sp().nodes.find((n) => n.id === id);
  const labelOfNode = (id: string): string => nodeOf(id)?.label ?? id;
  const parentsOf = (id: string): string[] => sp().edges.filter((e) => e.kind === CONTAINS && e.child === id).map((e) => e.parent);
  const familyOf = (group: string): { name: string; max: number } | undefined => {
    for (const e of sp().edges) {
      if (e.kind === CONTAINS && e.child === group) {
        const rule = nodeOf(e.parent)?.family;
        if (rule) return { name: e.parent, max: rule.maxPerItem };
      }
    }
    return undefined;
  };
  const groupIds = (): string[] => {
    const records = recordIds();
    const ids = new Set<string>();
    for (const n of sp().nodes) if (!records.has(n.id)) ids.add(n.id);
    for (const e of sp().edges) if (e.kind === CONTAINS && !records.has(e.parent)) ids.add(e.parent);
    return [...ids];
  };
  const snapshot = (): State => clone(state);
  const issue = (before: State): State => {
    issued.add(before);
    return before;
  };
  const result = (before: State, done: string[], failed: PortFailure[], created?: string): WriteResult => ({
    ok: failed.length === 0,
    succeeded: done,
    failed,
    ...(created !== undefined ? { created } : {}),
    inverse: done.length || created !== undefined ? issue(before) : undefined,
  });
  const fail = (id: string, message: string, fix?: string): PortFailure => ({ id, code: 'violation', message, ...(fix ? { fix } : {}) });
  const labelOfRecord = (id: string): string => state.records.find((r) => r.id === id)?.label ?? id;
  const addEdge = (parent: string, child: string): void => {
    const occurrence = sp().edges.filter((e) => e.parent === parent && e.child === child && e.kind === CONTAINS).length;
    sp().edges.push({ id: defaultEdgeId(parent, child, CONTAINS, occurrence), parent, child, kind: CONTAINS });
  };

  return {
    list: () => state.records,
    idOf: (r) => r.id,
    labelOf: (r) => r.label ?? r.id,
    memberships(id): Chip[] {
      return parentsOf(id).map((g) => ({ group: g, label: labelOfNode(g), kind: 'static', removable: true }));
    },
    groups(): GroupInfo[] {
      return groupIds().map((id) => {
        const fam = familyOf(id);
        const node = nodeOf(id);
        return { id, ...(node?.label !== undefined ? { label: node.label } : {}), ...(fam ? { family: fam.name } : {}) };
      });
    },
    tag(ids, group) {
      const before = snapshot();
      const done: string[] = [];
      const failed: PortFailure[] = [];
      if (!groupIds().includes(group)) return result(before, [], [fail(ids[0] ?? group, `there is no tag ${JSON.stringify(group)}`)]);
      const fam = familyOf(group);
      for (const id of ids) {
        const held = parentsOf(id);
        if (held.includes(group)) continue;
        const sameFamily = fam ? held.filter((g) => familyOf(g)?.name === fam.name) : [];
        if (fam && sameFamily.length >= fam.max) {
          failed.push(fail(id, `${labelOfRecord(id)} already has ${labelOfNode(sameFamily[0]!)}; only ${fam.max} ${labelOfNode(fam.name)} tag${fam.max === 1 ? ' is' : 's are'} allowed`, `remove ${labelOfNode(sameFamily[0]!)} first`));
          continue;
        }
        if (limits?.maxParentsPerItem != null && held.length >= limits.maxParentsPerItem) {
          failed.push(fail(id, `${labelOfRecord(id)} can be in at most ${limits.maxParentsPerItem} group${limits.maxParentsPerItem === 1 ? '' : 's'} (${limits.name})`, `remove it from ${labelOfNode(held[0]!)} first`));
          continue;
        }
        addEdge(group, id);
        done.push(id);
      }
      return result(before, done, failed);
    },
    untag(ids, group) {
      const before = snapshot();
      const done: string[] = [];
      for (const id of ids) {
        const n = sp().edges.length;
        sp().edges = sp().edges.filter((e) => !(e.kind === CONTAINS && e.parent === group && e.child === id));
        if (sp().edges.length < n) done.push(id);
      }
      return result(before, done, []);
    },
    createGroup(name) {
      const before = snapshot();
      const clean = name.trim();
      const id = clean.toLowerCase().replace(/\s+/g, '-');
      if (!groupIds().includes(id)) sp().nodes.push({ id, label: clean });
      return result(before, [], [], id);
    },
    createItem(record, { groups }) {
      const before = snapshot();
      let id = `item-${++counter}`;
      while (recordIds().has(id) || nodeOf(id)) id = `item-${++counter}`;
      const raw = record as Record<string, unknown>;
      const label = typeof raw.label === 'string' ? raw.label : typeof raw.title === 'string' ? raw.title : 'Untitled';
      state.records.push({ id, label });
      sp().nodes.push({ id });
      for (const g of groups) if (groupIds().includes(g)) addEdge(g, id);
      return result(before, [], [], id);
    },
    deleteItems(ids) {
      const before = snapshot();
      const gone = new Set(ids);
      state.records = state.records.filter((r) => !gone.has(r.id));
      for (const s of Object.values(state.spaces)) {
        s.nodes = s.nodes.filter((n) => !gone.has(n.id));
        s.edges = s.edges.filter((e) => !gone.has(e.child) && !gone.has(e.parent));
      }
      return result(before, [...ids], []);
    },
    revert(inverse) {
      const before = snapshot();
      state = clone(inverse as State);
      return { ok: true, succeeded: [], failed: [], inverse: issue(before) };
    },
    isInverse: (x) => typeof x === 'object' && x !== null && issued.has(x),
    toSeed: () => clone({ records: state.records, spaces: state.spaces } as CollectionSeed),
  };
}

const clone = <T>(v: T): T => structuredClone(v);
