/**
 * `collectionPortOf(seed)`: a collection seed (records and named group spaces) as a
 * `CollectionPort`, in memory (i2mint/polytag#4): what `app.mount(el)` draws over, and a plain
 * way to run a view model over data read from text. The data is copied; `toSeed()` gives the
 * current state back.
 *
 * Memberships are the `contains` edges of one space (the primary, `groups`, unless `space`
 * says): a record's chips are its parents. A node is a *group* when it is in the space but is
 * not a record. A group whose parent node carries a family rule (`family: { maxPerItem }`, at
 * least 1) belongs to that family (a group may belong to several), and a tag that would give
 * an item more than `maxPerItem` of a family is refused with what to do; the family node
 * itself is not a tag. Families do not nest. A `profile` adds its `maxParentsPerItem` (the
 * other constraints of a profile are not enforced here). Only records are tagged and deleted.
 *
 * Every write returns an inverse: an opaque token this port issued for a snapshot of the whole
 * state, so undoing it also undoes what was written after it (one level of undo; an app that
 * keeps more levels should know that). `revert` refuses anything else; `isInverse` vouches
 * for the tokens issued here. Reads are indexed (rebuilt after each write), so a view of
 * thousands of records is not quadratic.
 *
 * Values for a layout's fields (a timeline's date) come from `fieldOf`: the record's
 * `payload` first (where a CSV column lands), then the record itself.
 */

import { PROFILES, resolveProfile } from '@zodal/groups-core';
import type { CollectionSeed } from './collection-seed.js';
import { CONTAINS, defaultEdgeId, type SnapshotEdge, type SnapshotNode } from './model/snapshot.js';
import type { Chip, CollectionPort, GroupInfo, PortFacet, PortFailure, WriteResult } from './views/index.js';

export interface SeedPortOptions {
  /** The space whose edges are the memberships. Default `groups`, else the first. */
  readonly space?: string;
  /** A zodal-groups profile whose `maxParentsPerItem` is enforced as well. */
  readonly profile?: keyof typeof PROFILES;
}

/** The port, plus the current state as a seed. */
export interface SeedPort extends CollectionPort<SnapshotNode> {
  /** Every space of the data as a facet (ADR 0005). */
  facets(): PortFacet[];
  toSeed(): CollectionSeed;
}

interface State {
  records: SnapshotNode[];
  spaces: Record<string, { nodes: SnapshotNode[]; edges: SnapshotEdge[] }>;
}
interface Family {
  readonly name: string;
  readonly max: number;
}

const copy = <T>(v: T, what: string): T => {
  try {
    return structuredClone(v);
  } catch (error) {
    throw new Error(`${what} cannot be copied: ${error instanceof Error ? error.message : String(error)}`);
  }
};

/** The port over a copy of `seed`. */
export function collectionPortOf(seed: CollectionSeed, options: SeedPortOptions = {}): SeedPort {
  const names = Object.keys(seed.spaces);
  const space = options.space ?? (names.includes('groups') ? 'groups' : names[0]);
  if (space === undefined || !names.includes(space)) {
    throw new Error(`space ${JSON.stringify(options.space ?? '')} is not in the data; the data has: ${names.join(', ') || '(none)'}`);
  }
  if (options.profile !== undefined && !Object.hasOwn(PROFILES, options.profile)) {
    throw new Error(`unknown profile '${String(options.profile)}'; the profiles are: ${Object.keys(PROFILES).join(', ')}`);
  }
  const limits = options.profile ? resolveProfile(options.profile) : undefined;
  const cloneState = (s: { records: unknown; spaces: unknown }): State => {
    const records = (s.records as SnapshotNode[]).map((r) => copy(r, `record ${JSON.stringify(r.id)}`));
    return { records, spaces: copy(s.spaces as State['spaces'], 'the group spaces') };
  };
  let state: State = cloneState(seed);
  for (const n of state.spaces[space]!.nodes) {
    if (n.family && !(typeof n.family.maxPerItem === 'number' && n.family.maxPerItem >= 1)) throw new Error(`family ${JSON.stringify(n.id)}: maxPerItem must be at least 1`);
  }
  const tokens = new WeakMap<object, State>();
  let counter = 0;

  // ---- indexes, rebuilt after each write ----
  interface Index {
    records: Set<string>;
    nodes: Map<string, SnapshotNode>;
    parents: Map<string, string[]>;
    families: Map<string, Family[]>;
    groupIds: string[];
    familyRoots: Set<string>;
  }
  let index: Index | undefined;
  const ix = (): Index => {
    if (index) return index;
    const sp = state.spaces[space]!;
    const records = new Set(state.records.map((r) => r.id));
    const nodes = new Map(sp.nodes.map((n) => [n.id, n] as const));
    const parents = new Map<string, string[]>();
    const families = new Map<string, Family[]>();
    const groups = new Set<string>();
    for (const n of sp.nodes) if (!records.has(n.id)) groups.add(n.id);
    for (const e of sp.edges) {
      if (e.kind !== CONTAINS) continue;
      const list = parents.get(e.child);
      if (list) list.push(e.parent);
      else parents.set(e.child, [e.parent]);
      if (!records.has(e.parent)) groups.add(e.parent);
      const rule = nodes.get(e.parent)?.family;
      if (rule) {
        const f = families.get(e.child);
        const fam = { name: e.parent, max: rule.maxPerItem };
        if (f) f.push(fam);
        else families.set(e.child, [fam]);
      }
    }
    index = { records, nodes, parents, families, groupIds: [...groups], familyRoots: new Set(sp.nodes.filter((n) => n.family).map((n) => n.id)) };
    return index;
  };
  /** The facets as last read (see `facetsOf`). */
  let facetCache: { state: State; facets: PortFacet[] } | undefined;
  const touched = (): void => {
    index = undefined;
    facetCache = undefined;
  };
  const sp = (): State['spaces'][string] => state.spaces[space]!;
  const labelOfNode = (id: string): string => ix().nodes.get(id)?.label ?? id;
  const labelOfRecord = (id: string): string => state.records.find((r) => r.id === id)?.label ?? id;
  const isGroup = (id: string): boolean => ix().groupIds.includes(id);

  const snapshot = (): State => cloneState(state);
  const issue = (before: State): object => {
    const token = Object.freeze({});
    tokens.set(token, before);
    return token;
  };
  const result = (before: State, done: string[], failed: PortFailure[], created?: string): WriteResult => ({
    ok: failed.length === 0,
    succeeded: done,
    failed,
    ...(created !== undefined ? { created } : {}),
    inverse: done.length || created !== undefined ? issue(before) : undefined,
  });
  const fail = (id: string, message: string, fix?: string, code = 'violation'): PortFailure => ({ id, code, message, ...(fix ? { fix } : {}) });
  const addEdge = (parent: string, child: string): void => {
    const occurrence = sp().edges.filter((e) => e.parent === parent && e.child === child && e.kind === CONTAINS).length;
    sp().edges.push({ id: defaultEdgeId(parent, child, CONTAINS, occurrence), parent, child, kind: CONTAINS });
  };
  /**
   * `e` between other ends. An id the caller chose is kept; a default one is made again for the new
   * ends (counting parallel edges in `seen`), so that a later edge cannot be given the same.
   */
  const repoint = (e: SnapshotEdge, parent: string, child: string, seen: Map<string, number>): SnapshotEdge => {
    const parallel = sp().edges.filter((x) => x.parent === e.parent && x.child === e.child && x.kind === e.kind).length;
    const isDefault = Array.from({ length: parallel + 1 }, (_, n) => defaultEdgeId(e.parent, e.child, e.kind, n)).includes(e.id);
    if (!isDefault) return { ...e, parent, child };
    const key = JSON.stringify([parent, child, e.kind]);
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return { ...e, id: defaultEdgeId(parent, child, e.kind, n), parent, child };
  };
  /** Why `id` cannot be put in `group`, or nothing. */
  const refusal = (id: string, group: string): PortFailure | undefined => {
    const i = ix();
    if (!isGroup(group)) return fail(id, `there is no tag ${JSON.stringify(group)}`, undefined, 'unknown-group');
    if (!i.records.has(id)) return fail(id, `${JSON.stringify(id)} is not an item`, undefined, 'unknown-item');
    if (i.familyRoots.has(group)) {
      const choices = state.spaces[space]!.edges.filter((e) => e.parent === group).map((e) => labelOfNode(e.child)).join(', ');
      return fail(id, `${labelOfNode(group)} is a family of tags, not a tag`, choices ? `pick one of ${choices}` : undefined);
    }
    const held = i.parents.get(id) ?? [];
    if (held.includes(group)) return undefined;
    for (const fam of i.families.get(group) ?? []) {
      const same = held.filter((g) => (i.families.get(g) ?? []).some((f) => f.name === fam.name));
      if (same.length >= fam.max) return fail(id, `${labelOfRecord(id)} already has ${labelOfNode(same[0]!)}; only ${fam.max} ${labelOfNode(fam.name)} tag${fam.max === 1 ? ' is' : 's are'} allowed`, `remove ${labelOfNode(same[0]!)} first`);
    }
    if (limits?.maxParentsPerItem != null && held.length >= limits.maxParentsPerItem) {
      return fail(id, `${labelOfRecord(id)} can be in at most ${limits.maxParentsPerItem} group${limits.maxParentsPerItem === 1 ? '' : 's'} (${limits.name})`, `remove it from ${labelOfNode(held[0]!)} first`);
    }
    return undefined;
  };

  /** Every space as a facet (ADR 0005): its group nodes as values, an item's containing groups as what it has. Read once per change (`touched`). */
  const facetsOf = (st: State): PortFacet[] => {
    if (facetCache?.state === st) return facetCache.facets;
    const records = new Set(st.records.map((r) => r.id));
    const facets = Object.entries(st.spaces).map(([name, sp]): PortFacet => {
      // the same groups the port's own space has (non-record nodes and edge parents), less family roots (a family is not a value)
      const parents = new Map<string, string[]>();
      const groups = new Set<string>();
      for (const n of sp.nodes) if (!records.has(n.id)) groups.add(n.id);
      for (const e of sp.edges) {
        if (e.kind !== CONTAINS || records.has(e.parent)) continue;
        groups.add(e.parent);
        const list = parents.get(e.child);
        if (list) {
          if (!list.includes(e.parent)) list.push(e.parent);
        } else parents.set(e.child, [e.parent]);
      }
      const nodes = new Map(sp.nodes.map((n) => [n.id, n] as const));
      for (const n of sp.nodes) if (n.family) groups.delete(n.id);
      const values = [...groups].map((id) => {
        const label = nodes.get(id)?.label;
        return { id, ...(typeof label === 'string' ? { label } : {}) };
      });
      return { space: name, values, of: (id) => parents.get(id) ?? [] };
    });
    facetCache = { state: st, facets };
    return facets;
  };

  return {
    list: () => state.records.slice(),
    idOf: (r) => r.id,
    labelOf: (r) => r.label ?? r.id,
    fieldOf: (r, field) => {
      const payload = (r as { payload?: unknown }).payload;
      if (typeof payload === 'object' && payload !== null && Object.hasOwn(payload, field)) return (payload as Record<string, unknown>)[field];
      return Object.hasOwn(r, field) ? (r as unknown as Record<string, unknown>)[field] : undefined;
    },
    facets(): PortFacet[] {
      return facetsOf(state);
    },
    memberships(id): Chip[] {
      return (ix().parents.get(id) ?? []).map((g) => ({ group: g, label: labelOfNode(g), kind: 'static', removable: true }));
    },
    groups(): GroupInfo[] {
      const i = ix();
      return i.groupIds.map((id) => {
        const fam = i.families.get(id)?.[0];
        const node = i.nodes.get(id);
        const parents = (i.parents.get(id) ?? []).filter((p) => !i.records.has(p));
        return { id, ...(node?.label !== undefined ? { label: node.label } : {}), ...(fam ? { family: fam.name } : {}), parents };
      });
    },
    tag(ids, group) {
      const before = snapshot();
      const done: string[] = [];
      const failed: PortFailure[] = [];
      if (!isGroup(group)) return result(before, [], [fail(ids[0] ?? group, `there is no tag ${JSON.stringify(group)}`, undefined, 'unknown-group')]);
      for (const id of ids) {
        if ((ix().parents.get(id) ?? []).includes(group)) continue;
        const why = refusal(id, group);
        if (why) {
          failed.push(why);
          continue;
        }
        addEdge(group, id);
        touched();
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
      touched();
      return result(before, done, []);
    },
    createGroup(name) {
      const before = snapshot();
      const clean = name.trim();
      const slug = clean.toLowerCase().replace(/\s+/g, '-');
      if (!slug) return result(before, [], [fail('', 'a tag needs a name', undefined, 'invalid')]);
      if (isGroup(slug)) return result(before, [], [], slug);
      let id = slug;
      for (let n = 2; ix().records.has(id) || ix().nodes.has(id); n++) id = `${slug}-${n}`;
      sp().nodes.push({ id, label: clean });
      touched();
      return result(before, [], [], id);
    },
    createItem(record, { groups }) {
      const before = snapshot();
      let id = `item-${++counter}`;
      const taken = (x: string): boolean => ix().records.has(x) || Object.values(state.spaces).some((s) => s.nodes.some((n) => n.id === x));
      while (taken(id)) id = `item-${++counter}`;
      const raw = record as Record<string, unknown>;
      const label = typeof raw.label === 'string' ? raw.label : typeof raw.title === 'string' ? raw.title : 'Untitled';
      state.records.push({ id, label });
      sp().nodes.push({ id });
      touched();
      const failed: PortFailure[] = [];
      for (const g of groups) {
        const why = refusal(id, g);
        if (why) failed.push(why);
        else {
          addEdge(g, id);
          touched();
        }
      }
      return result(before, [], failed, id);
    },
    deleteItems(ids) {
      const before = snapshot();
      const records = ix().records;
      const gone = new Set(ids.filter((i) => records.has(i)));
      if (!gone.size) return result(before, [], []);
      state.records = state.records.filter((r) => !gone.has(r.id));
      for (const s of Object.values(state.spaces)) {
        s.nodes = s.nodes.filter((n) => !gone.has(n.id));
        s.edges = s.edges.filter((e) => !gone.has(e.child) && !gone.has(e.parent));
      }
      touched();
      return result(before, [...gone], []);
    },
    renameGroup(group, name, { by }) {
      const before = snapshot();
      const refuse = (message: string, code = 'violation'): WriteResult => result(before, [], [fail(group, message, undefined, code)]);
      if (!isGroup(group)) return refuse(`there is no tag ${JSON.stringify(group)}`, 'unknown-group');
      const clean = name.trim();
      const id = by === 'label' ? group : clean.toLowerCase().replace(/\s+/g, '-');
      if (!clean) return refuse('a tag needs a name', 'invalid');
      if (id !== group && (ix().records.has(id) || ix().nodes.has(id) || isGroup(id))) {
        return refuse(`${JSON.stringify(id)} is already ${isGroup(id) ? 'a tag: merge into it instead' : 'taken'}`);
      }
      const s = sp();
      if (!s.nodes.some((n) => n.id === group)) s.nodes.push({ id: group });
      s.nodes = s.nodes.map((n) => (n.id === group ? { ...n, id, label: clean } : n));
      const to = (x: string): string => (x === group ? id : x);
      const seen = new Map<string, number>();
      s.edges = s.edges.map((e) => (e.parent === group || e.child === group ? repoint(e, to(e.parent), to(e.child), seen) : e));
      touched();
      return result(before, [group], [], id);
    },
    mergeGroups(from, into) {
      const before = snapshot();
      const refuse = (message: string, code = 'violation'): WriteResult => result(before, [], [fail(from, message, undefined, code)]);
      if (!isGroup(from) || !isGroup(into) || from === into) return refuse('merging needs two different tags', 'unknown-group');
      const i = ix();
      if (i.familyRoots.has(from) || i.familyRoots.has(into)) return refuse('a family of tags is not merged');
      const under = (child: string, ancestor: string, seen = new Set<string>()): boolean =>
        (i.parents.get(child) ?? []).some((p) => p === ancestor || (!seen.has(p) && seen.add(p) !== undefined && under(p, ancestor, seen)));
      if (under(into, from) || under(from, into)) return refuse(`${labelOfNode(from)} and ${labelOfNode(into)} are nested one in the other`);
      const s = sp();
      const key = (e: SnapshotEdge): string => JSON.stringify([e.parent, e.child, e.kind]);
      const kept = s.edges.filter((e) => e.parent !== from && e.child !== from);
      const have = new Set(kept.map(key));
      for (const e of s.edges.filter((e) => e.parent === from || e.child === from)) {
        // a moved membership has no rank in its new group
        const { order: _order, ...rest } = e;
        const parent = e.parent === from ? into : e.parent;
        const child = e.child === from ? into : e.child;
        const moved = repoint(rest as SnapshotEdge, parent, child, new Map());
        if (!have.has(key(moved))) {
          have.add(key(moved));
          kept.push(moved);
        }
      }
      // a family limit that the merged tags would break refuses the whole merge
      const old = s.edges;
      const nodes = s.nodes;
      s.edges = kept;
      s.nodes = nodes.filter((n) => n.id !== from);
      touched();
      for (const fam of ix().families.get(into) ?? []) {
        for (const [child, parents] of ix().parents) {
          const held = parents.filter((g) => (ix().families.get(g) ?? []).some((f) => f.name === fam.name));
          if (held.includes(into) && held.length > fam.max) {
            s.edges = old;
            s.nodes = nodes;
            touched();
            return refuse(`${labelOfRecord(child)} would have more than ${fam.max} ${labelOfNode(fam.name)} tag${fam.max === 1 ? '' : 's'}`);
          }
        }
      }
      return result(before, [from], []);
    },
    revert(inverse) {
      if (typeof inverse !== 'object' || inverse === null || !tokens.has(inverse)) {
        return { ok: false, succeeded: [], failed: [fail('', 'that is not an undo this collection issued', undefined, 'not-an-inverse')] };
      }
      const before = snapshot();
      state = cloneState(tokens.get(inverse)!);
      touched();
      return { ok: true, succeeded: ['undo'], failed: [], inverse: issue(before) };
    },
    isInverse: (x) => typeof x === 'object' && x !== null && tokens.has(x),
    toSeed: () => cloneState(state) as unknown as CollectionSeed,
  };
}
