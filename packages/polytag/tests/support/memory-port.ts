import type { Chip, CollectionPort, GroupInfo, PortFailure, WriteResult } from '../../src/views/index.js';

export interface Item {
  id: string;
  title: string;
  groups: string[];
}

/** A test-only in-memory port: items with static memberships, families with one tag per item, snapshot inverses. */
export function memoryPort(
  items: Item[],
  groups: GroupInfo[],
  { exclusiveFamilies = ['status'], smartMembers = {} as Record<string, string[]> } = {},
): CollectionPort<Item> & { snapshot(): unknown } {
  let state = { items: structuredClone(items), groups: structuredClone(groups) };
  let counter = 0;
  const snapshot = () => structuredClone(state);
  const fail = (id: string, code: string, message: string, fix?: string): PortFailure => ({ id, code, message, ...(fix ? { fix } : {}) });
  const result = (before: unknown, done: string[], failed: PortFailure[], created?: string): WriteResult => ({
    ok: failed.length === 0,
    succeeded: done,
    failed,
    ...(created !== undefined ? { created } : {}),
    inverse: done.length || created !== undefined ? before : undefined,
  });
  const labelOfGroup = (id: string) => state.groups.find((g) => g.id === id)?.label ?? id;
  const familyOf = (id: string) => state.groups.find((g) => g.id === id)?.family;

  return {
    snapshot,
    list: () => state.items,
    idOf: (r) => r.id,
    labelOf: (r) => r.title,
    memberships(id): Chip[] {
      const item = state.items.find((i) => i.id === id);
      const own = (item?.groups ?? []).map((g): Chip => ({ group: g, label: labelOfGroup(g), kind: 'static', removable: true }));
      const smart = Object.entries(smartMembers)
        .filter(([, members]) => members.includes(id))
        .map(([g]): Chip => ({ group: g, label: labelOfGroup(g), kind: 'smart', removable: false }));
      return [...own, ...smart];
    },
    groups: () => state.groups,
    tag(ids, group) {
      const before = snapshot();
      const done: string[] = [];
      const failed: PortFailure[] = [];
      const info = state.groups.find((g) => g.id === group);
      if (!info) return result(before, [], [fail(ids[0] ?? group, 'unknown-group', `there is no tag ${group}`)]);
      if (info.smart) return result(before, [], ids.map((id) => fail(id, 'violation', `${info.label ?? group} is computed; it cannot be assigned by hand`)));
      for (const id of ids) {
        const item = state.items.find((i) => i.id === id)!;
        if (item.groups.includes(group)) continue;
        const fam = info.family;
        const clash = fam && exclusiveFamilies.includes(fam) ? item.groups.find((g) => familyOf(g) === fam) : undefined;
        if (clash) {
          failed.push(fail(id, 'violation', `${item.title} already has ${labelOfGroup(clash)}; only one ${fam} tag is allowed`, `remove ${labelOfGroup(clash)} first`));
          continue;
        }
        item.groups.push(group);
        done.push(id);
      }
      return result(before, done, failed);
    },
    untag(ids, group) {
      const before = snapshot();
      const done: string[] = [];
      for (const id of ids) {
        const item = state.items.find((i) => i.id === id)!;
        if (item.groups.includes(group)) {
          item.groups = item.groups.filter((g) => g !== group);
          done.push(id);
        }
      }
      return result(before, done, []);
    },
    createGroup(name) {
      const before = snapshot();
      const id = name.trim().toLowerCase().replace(/\s+/g, '-');
      if (state.groups.some((g) => g.id === id)) return result(before, [], [], id); // already there: the same tag
      state.groups.push({ id, label: name.trim() });
      return result(before, [], [], id);
    },
    createItem(record, { groups: into }) {
      const before = snapshot();
      const id = `new-${++counter}`;
      state.items.push({ id, title: record.title ?? 'Untitled', groups: [...into] });
      return result(before, [], [], id);
    },
    deleteItems(ids) {
      const before = snapshot();
      state.items = state.items.filter((i) => !ids.includes(i.id));
      return result(before, [...ids], []);
    },
    revert(inverse) {
      const before = snapshot();
      state = structuredClone(inverse as typeof state);
      return { ok: true, succeeded: [], failed: [], inverse: before };
    },
  };
}

export const ITEMS: Item[] = [
  { id: 'a', title: 'Apple pie', groups: ['x', 'todo'] },
  { id: 'b', title: 'Banana bread', groups: ['y'] },
  { id: 'c', title: 'Carrot cake', groups: [] },
  { id: 'd', title: '<img src=x onerror="window.__pwned=1"> Date loaf', groups: ['x'] },
];
export const GROUPS: GroupInfo[] = [
  { id: 'x', label: 'Baking' },
  { id: 'y', label: 'Quick' },
  { id: 'todo', label: 'To do', family: 'status' },
  { id: 'done', label: 'Done', family: 'status' },
  { id: 'recent', label: 'Recent', smart: true },
];
