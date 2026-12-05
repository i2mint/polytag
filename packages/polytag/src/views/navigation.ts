/**
 * The group hierarchy a navigator draws, and the Miller-columns trail, as pure functions
 * (i2mint/polytag#3, ADR 0006): which groups are at the top, which are inside which, and the path
 * to the current group. Internal to the renderers. Tag-agnostic: it sees only ids and parents.
 */
import type { GroupInfo } from './model.js';

/** The groups at the top and, for each group, the groups inside it (in the order given). */
export interface Hierarchy {
  readonly roots: readonly string[];
  readonly kids: ReadonlyMap<string, readonly string[]>;
  readonly parentsOf: (id: string) => readonly string[];
}

/**
 * A group's parents among `ids`: the port's `parents` when it gives any group a parent, else by
 * `/` in ids (`food/fruit` is in `food`). A port that gives `parents` but no group has one (flat
 * groups) nests by `/` too.
 */
export function parentLookup(ids: readonly string[], groups: readonly GroupInfo[]): (id: string) => readonly string[] {
  const set = new Set(ids);
  const info = new Map(groups.map((g) => [g.id, g] as const));
  const byPort = groups.some((g) => (g.parents?.length ?? 0) > 0);
  return (id) => {
    if (byPort) return (info.get(id)?.parents ?? []).filter((p) => set.has(p) && p !== id);
    for (let at = id.lastIndexOf('/'); at > 0; at = id.lastIndexOf('/', at - 1)) if (set.has(id.slice(0, at))) return [id.slice(0, at)];
    return [];
  };
}

/** Roots and children over `ids`. Groups in a cycle with nothing above them are roots too, so every group is reachable. */
export function hierarchyOf(ids: readonly string[], parentsOf: (id: string) => readonly string[]): Hierarchy {
  const kids = new Map<string, string[]>();
  const roots: string[] = [];
  for (const id of ids) {
    const ps = parentsOf(id);
    if (ps.length === 0) roots.push(id);
    for (const p of ps) {
      const list = kids.get(p);
      if (list) list.push(id);
      else kids.set(p, [id]);
    }
  }
  const reachable = new Set<string>();
  const walk = (start: string): void => {
    const stack = [start]; // explicit: a deep hierarchy must not overflow the call stack
    while (stack.length) {
      const id = stack.pop()!;
      if (reachable.has(id)) continue;
      reachable.add(id);
      for (const k of kids.get(id) ?? []) if (!reachable.has(k)) stack.push(k);
    }
  };
  roots.forEach(walk);
  for (const id of ids) if (!reachable.has(id)) {
    roots.push(id);
    walk(id);
  }
  return { roots, kids, parentsOf };
}

/** `trail` is a path from a root, each step a child of the one before. */
export function isTrail(trail: readonly string[], h: Hierarchy): boolean {
  return trail.every((id, i) => (i === 0 ? h.roots.includes(id) : (h.kids.get(trail[i - 1]!) ?? []).includes(id)));
}

/**
 * The trail to show for the current group: the previous one when it still ends there, else the
 * shortest path from a root to it (breadth-first, roots and children in order), else none.
 */
export function trailTo(group: string | undefined, previous: readonly string[], h: Hierarchy): string[] {
  if (group === undefined) return [];
  if (previous[previous.length - 1] === group && isTrail(previous, h)) return [...previous];
  const from = new Map<string, string | null>();
  const queue: string[] = [];
  for (const r of h.roots) if (!from.has(r)) {
    from.set(r, null);
    queue.push(r);
  }
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]!;
    if (id === group) {
      const path: string[] = [];
      for (let at: string | null | undefined = id; at != null; at = from.get(at)) path.unshift(at);
      return path;
    }
    for (const k of h.kids.get(id) ?? []) if (!from.has(k)) {
      from.set(k, id);
      queue.push(k);
    }
  }
  return [];
}
