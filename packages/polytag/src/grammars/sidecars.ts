/**
 * `sidecars` (k): one small record per item, kept in files beside the things it describes
 * (formats-and-grammars §3(k), §5.6). A multi-file layout arrives as one value, a map from
 * each file's relative path to its parsed content:
 *
 * ```json
 * { "docs/d1/meta.json": { "tags": ["review"] }, "docs/d2/meta.json": { "tags": [] } }
 * ```
 *
 * The `path` param says where the item id sits in a path (`docs/{id}/meta.json`, or `{id}.json`
 * for a file beside `paper.pdf`). Everything about a record (its tags, further `spaces`, label and
 * payload, and what a write loses) is `tags-array`'s: this grammar only turns paths into ids and
 * back. Keys that do not match `path`, and entries that are not records, are `residue`; a write
 * produces only the sidecar entries.
 *
 * Some layouts also keep one file per group, listing its members in order (`groups/{id}.json`:
 * `{ "title": "Morning", "members": ["d2", "d1"] }`). The `members` param reads those as a further
 * space, with the file's other fields as the group's content.
 *
 * The keys are file paths a program may write to, so one rule (`internal/paths.ts`) holds on both
 * sides: relative, no `..`, `.` or empty segment, no backslash or NUL. A template that breaks it is
 * refused, an entry that does is not read, and an item whose path would is not written; nor are two
 * items whose files could not both exist (one path a folder of the other, or equal but for case).
 * Names a particular system reserves (Windows' `nul`, `:`) are for whatever writes the files.
 */

import { z } from 'zod';
import { isPlainObject } from '../formats/index.js';
import { safePath } from '../internal/paths.js';
import { type Diagnostic, type Detection, defineGrammar, noDetection, type ParseResult, type SerialiseContext } from '../grammar.js';
import { type GrammarCapabilities, type Reduction, loss, reduce } from '../loss.js';
import type { MembershipTest } from '../model/features.js';
import { type SpaceSnapshot, compareOrder, positionalOrders } from '../model/snapshot.js';
import { createSpaceBuilder, locationOf, seg } from './shared/builder.js';
import { flatRecords } from './shared/flat.js';
import { membersMap } from './members.js';
import { type RecordLayout, coerceString, nodeEntries, own, readNodeData } from './shared/records.js';
import { LEXICON, inLexicon, listFields } from './shared/shape.js';
import { tagsArray, type TagsArrayParams } from './tags.js';

const ID = '{id}';

const template = z
  .string()
  .refine((p) => p.split(ID).length === 2, `path needs '${ID}' exactly once`)
  .refine((p) => safePath(p.split(ID).join('x')), 'path must be relative, with no "..", "." or empty segment and no backslash');

/** Params of `sidecars`. */
export const sidecarsParams = z
  .object({
    /** Where each item's file is, relative to the root, with `{id}` once. */
    path: template.default(`${ID}.json`),
    /** Field holding the item id inside a file; the id in the path wins. */
    idKey: z.string().min(1).default('id'),
    /** Write the id into each file too (kept when the files already carry it). */
    writeId: z.boolean().default(false),
    /** Field holding the list of groups. */
    tagsKey: z.string().min(1).default('tags'),
    /** Field holding the item label. */
    labelKey: z.string().min(1).default('label'),
    /** Further group spaces: space name → the field listing the record's groups there. */
    spaces: z.record(z.string(), z.string().min(1)).default({}),
    /** One file per group, listing its members in order: read as a space of its own. */
    members: z
      .strictObject({
        /** Where each group's file is, with `{id}` once. A path matching it is a group file. */
        path: template,
        /** Field listing the members. */
        key: z.string().min(1).default('members'),
        /** The name of the space. */
        space: z.string().min(1).default('groups'),
      })
      .optional(),
  })
  .superRefine((p, ctx) => {
    if (p.members && Object.hasOwn(p.spaces, p.members.space)) ctx.addIssue({ code: 'custom', path: ['members', 'space'], message: `'${p.members.space}' is already one of spaces` });
    if (p.members && [p.labelKey, 'family', 'payload'].includes(p.members.key)) ctx.addIssue({ code: 'custom', path: ['members', 'key'], message: `'${p.members.key}' is a field of the group itself` });
    const checked = tagsArray.params.safeParse(tagParams(p));
    if (!checked.success) for (const issue of checked.error.issues) ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
  });
export type SidecarsParams = z.infer<typeof sidecarsParams>;

/** The `tags-array` params a sidecar's content is read and written with. */
const tagParams = (p: { idKey: string; tagsKey: string; labelKey: string; spaces: Record<string, string> }): Partial<TagsArrayParams> => ({
  idKey: p.idKey,
  tagsKey: p.tagsKey,
  labelKey: p.labelKey,
  spaces: p.spaces,
});

/** The id a path holds under `template`, or `undefined` when it does not match. */
function idOf(path: string, template: string): string | undefined {
  const [head, tail] = template.split(ID) as [string, string];
  if (path.length <= head.length + tail.length || !path.startsWith(head) || !path.endsWith(tail)) return undefined;
  return path.slice(head.length, path.length - tail.length);
}

const pathOf = (id: string, template: string): string => template.split(ID).join(id);

/** The id a path holds under `template`, when the path is a safe one that matches it. */
const readableId = (path: string, template: string): string | undefined => {
  const id = idOf(path, template);
  return id !== undefined && safePath(path) && safePath(id) ? id : undefined;
};

/** The ids whose files cannot be written: an unsafe path, or one that clashes with an earlier file. */
function unwritable(ids: readonly string[], template: string, taken: (path: string) => boolean = () => false): Set<string> {
  const bad = new Set<string>();
  const files = new Set<string>();
  const folders = new Set<string>();
  for (const id of ids) {
    const path = pathOf(id, template);
    const key = path.toLowerCase(); // a case-insensitive disk holds one of `A` and `a`
    const parents = key.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/'));
    if (!safePath(id) || !safePath(path) || taken(path) || files.has(key) || folders.has(key) || parents.some((f) => files.has(f))) {
      bad.add(id);
      continue;
    }
    files.add(key);
    for (const f of parents) folders.add(f);
  }
  return bad;
}

const layoutOf = (p: { labelKey: string; members?: { key: string } | undefined }): RecordLayout => ({ idKey: 'id', labelKey: p.labelKey, structural: [p.members!.key] });

/** Is `path` one of the group files? */
const isGroupFile = (path: string, p: SidecarsParams): boolean => p.members !== undefined && idOf(path, p.members.path) !== undefined;

/** The group files as a space: each file a group (its other fields are the group's), its list the members in order. */
function readGroups(files: readonly [string, unknown][], p: SidecarsParams): ParseResult {
  const { key } = p.members!;
  const builder = createSpaceBuilder();
  for (const [path, value] of files) {
    const at = `/${seg(path)}`;
    const id = readableId(path, p.members!.path);
    const list = isPlainObject(value) ? (own(value, key) ?? []) : undefined;
    if (id === undefined || !Array.isArray(list)) {
      builder.diag({ severity: 'warning', code: 'shape', message: id === undefined ? 'is not a safe path; not read' : `is not a group with a list under '${key}'; not read`, path: at });
      builder.leftover(at, value);
      continue;
    }
    // `id` in the file is not the group's content: the path names the group.
    const rest = Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([k]) => k !== 'id'));
    builder.node(id, readNodeData(rest, layoutOf(p), at, builder), at);
    const edges: string[] = [];
    const seen = new Set<string>();
    list.forEach((member, i) => {
      const child = coerceString(member, 'member', `${at}/${seg(key)}/${i}`, builder);
      if (child === undefined || child === '' || seen.has(child)) {
        builder.diag({ severity: 'warning', code: 'ignored-field', message: 'a member that is empty, repeated or not an id; skipped', path: `${at}/${seg(key)}/${i}` });
        return;
      }
      seen.add(child);
      const edge = builder.edge(id, child, {}, at);
      if (edge !== undefined) edges.push(edge);
    });
    const orders = positionalOrders(edges.length);
    edges.forEach((edge, i) => builder.setOrder(edge, orders[i]!));
  }
  return builder.build();
}

/** One file per group of the planned space, members in rank order. */
function writeGroups(space: SpaceSnapshot | undefined, p: SidecarsParams): [string, unknown][] {
  if (!space) return [];
  const { path, key } = p.members!;
  const children = new Set(space.edges.map((e) => e.child));
  const parents = new Set(space.edges.map((e) => e.parent));
  return space.nodes
    .filter((n) => parents.has(n.id) || !children.has(n.id))
    .map((n) => {
      const members = space.edges.map((e, i) => ({ e, i })).filter(({ e }) => e.parent === n.id);
      members.sort((a, b) => compareOrder(a.e.order, b.e.order) || a.i - b.i);
      return [pathOf(n.id, path), Object.fromEntries([...nodeEntries(n, layoutOf(p)), [key, members.map(({ e }) => e.child)]])];
    });
}

/** What the group files can hold of a space: ordered members and each group's own fields. */
const GROUP_CAPS: GrammarCapabilities = { ...membersMap.capabilities, groupMeta: 'native', edgeLabel: 'no', edgeMeta: 'no' };

/** Plan the group files: items that are in no group are not groups, and a group needs a file of its own. */
function planGroups(space: SpaceSnapshot, p: SidecarsParams, items: ReadonlySet<string>, isMembership?: MembershipTest): Reduction {
  const reduced = reduce(space, GROUP_CAPS, { isMembership });
  const parents = new Set(reduced.space.edges.map((e) => e.parent));
  const children = new Set(reduced.space.edges.map((e) => e.child));
  const groups = reduced.space.nodes.filter((n) => parents.has(n.id) || (!children.has(n.id) && !items.has(n.id))).map((n) => n.id);
  const bad = unwritable(groups, p.members!.path);
  const edges = reduced.space.edges.filter((e) => !bad.has(e.parent));
  const named = new Set(edges.map((e) => e.child));
  const written = new Set(groups.filter((g) => !bad.has(g)));
  // A member's content is in its own file (or is a group's, in the group's).
  const nodes = reduced.space.nodes.filter((n) => written.has(n.id) || named.has(n.id)).map((n) => (written.has(n.id) ? n : { id: n.id }));
  return {
    space: { nodes, edges },
    losses: [
      ...reduced.losses,
      loss('identity-collision', 'drop', [...bad], `the group(s) ${[...bad].map((b) => JSON.stringify(b)).join(', ')} have no file of their own; they are not written`),
    ],
  };
}

/**
 * Where the id is: the one segment that varies (`docs/{id}/meta.json`), the file name when only it
 * does (`refs/{id}.json`), else the whole path (`{id}.json`).
 */
function inferTemplate(paths: readonly string[]): string {
  const split = paths.map((p) => p.split('/'));
  const [first] = split;
  if (paths.length > 1 && first && split.every((s) => s.length === first.length)) {
    const varying = first.map((_, i) => i).filter((i) => split.some((s) => s[i] !== first[i]));
    if (varying.length === 1) {
      const at = varying[0]!;
      return first.map((part, i) => (i !== at ? part : at === first.length - 1 ? `${ID}.json` : ID)).join('/');
    }
  }
  return `${ID}.json`;
}

function planItems(space: SpaceSnapshot, p: SidecarsParams, ctx: SerialiseContext): Reduction {
  const planned = tagsArray.plan(space, tagParams(p), ctx);
  const bad = unwritable(
    flatRecords(planned.space).records.map((r) => r.node.id),
    p.path,
    (path) => isGroupFile(path, p),
  );
  if (!bad.size) return planned;
  const edges = planned.space.edges.filter((e) => !bad.has(e.child));
  // A group whose members were all dropped must not come back as an item with a file of its own.
  const kept = new Set(edges.map((e) => e.parent));
  const emptied = [...new Set(planned.space.edges.map((e) => e.parent))].filter((g) => !kept.has(g));
  const gone = new Set([...bad, ...emptied]);
  // In a further space a dropped item may also name a group: only its own memberships go.
  const secondary = (s: SpaceSnapshot): SpaceSnapshot => {
    const left = s.edges.filter((e) => !bad.has(e.child));
    const named = new Set(left.map((e) => e.parent));
    return { nodes: s.nodes.filter((n) => named.has(n.id) || (!bad.has(n.id) && !s.edges.some((e) => e.parent === n.id))), edges: left };
  };
  return {
    space: { nodes: planned.space.nodes.filter((n) => !gone.has(n.id)), edges },
    losses: [
      ...planned.losses,
      loss('identity-collision', 'drop', [...bad], `the item(s) ${[...bad].map((b) => JSON.stringify(b)).join(', ')} have no file of their own (an unsafe path, or one that clashes with another item's); they are not written`),
      loss('isolated-node', 'drop', emptied, `${emptied.length} group(s) whose items are all unwritten are not written`),
    ],
    ...(planned.spaces ? { spaces: Object.fromEntries(Object.entries(planned.spaces).map(([name, s]) => [name, secondary(s)])) } : {}),
  };
}

/** `sidecars`: a map of file path → record, one file per item. */
export const sidecars = defineGrammar<SidecarsParams>({
  id: 'sidecars',
  label: 'A file per item (sidecars)',
  description: 'A map of file path → record, one small file per item. Flat like a tags array: group → group edges, group metadata and group order are not written.',
  inputs: ['value'],
  formats: ['json', 'jsonc', 'yaml'],
  params: sidecarsParams,
  capabilities: tagsArray.capabilities,

  detect(input): Detection<SidecarsParams> {
    if (!isPlainObject(input)) return noDetection();
    const entries = Object.entries(input);
    if (!entries.length || !entries.every(([path, v]) => path.endsWith('.json') && safePath(path) && isPlainObject(v))) return noDetection();
    const records = entries.map(([, v]) => v as Record<string, unknown>);
    const fields = listFields(records);
    const tags = fields.find((f) => inLexicon(f.key, LEXICON.tags)) ?? fields[0];
    const template = inferTemplate(entries.map(([path]) => path));
    const writeId = entries.every(([path, v]) => own(v as Record<string, unknown>, 'id') === idOf(path, template));
    const suggestedParams = { path: template, ...(tags ? { tagsKey: tags.key } : {}), ...(writeId ? { writeId } : {}) };
    if (!sidecarsParams.safeParse(suggestedParams).success) return noDetection();
    const tagLike = tags !== undefined && inLexicon(tags.key, LEXICON.tags) && tags.coverage > 0.5;
    const ambiguity = [
      ...(entries.length === 1 ? ['one file: which part of its path is the item id (params.path)?'] : []),
      ...(tagLike ? [] : ['no tag-like list in most of the files: are these records of items?']),
    ];
    return {
      score: tagLike ? 0.95 : 0.4,
      evidence: [`${entries.length} entries keyed by .json paths, each an object (${template})`, ...(tags ? [`'${tags.key}' is a list field`] : [])],
      suggestedParams,
      ambiguity,
    };
  },

  parse(input, p): ParseResult {
    if (!isPlainObject(input)) {
      return {
        space: { nodes: [], edges: [] },
        residue: [{ path: '', value: input }],
        diagnostics: [{ severity: 'error', code: 'shape', message: `expected a map of file path → record (${p.path})`, path: '', at: { pointer: '' } }],
      };
    }
    const matched: { path: string; record: Record<string, unknown> }[] = [];
    const residue: { path: string; value: unknown }[] = [];
    const diagnostics: Diagnostic[] = [];
    const note = (path: string, message: string, id?: string): void => {
      const pointer = `/${seg(path)}`;
      diagnostics.push({ severity: 'warning', code: 'shape', message, path: pointer, at: { pointer }, ...(id === undefined ? {} : { ids: [id] }) });
    };
    const groupFiles = Object.entries(input).filter(([path]) => isGroupFile(path, p));
    const itemFiles = Object.entries(input).filter(([path]) => !isGroupFile(path, p));
    for (const [path, value] of itemFiles) {
      const id = readableId(path, p.path);
      if (id === undefined || !isPlainObject(value)) {
        residue.push({ path: `/${seg(path)}`, value });
        note(path, id === undefined ? `is not a safe path matching '${p.path}'; not read` : 'is not a record; not read', id);
        continue;
      }
      const inside = own(value, p.idKey);
      if (inside !== undefined && String(inside) !== id) note(path, `its '${p.idKey}' (${String(inside)}) differs from the path's id; the path's is used`, id);
      matched.push({ path, record: Object.fromEntries([[p.idKey, id], ...Object.entries(value).filter(([k]) => k !== p.idKey)]) });
    }
    const carrying = itemFiles.filter(([path, v]) => readableId(path, p.path) !== undefined && isPlainObject(v) && own(v, p.idKey) !== undefined);
    if (!p.writeId && carrying.length && carrying.length < matched.length) {
      note(carrying[0]![0], `only some files carry '${p.idKey}': writing would remove it from them (set writeId to add it to all)`);
    }
    const read = tagsArray.parse(
      matched.map((m) => m.record),
      tagParams(p),
    );
    // `tags-array` points into the list we made: point back at the files.
    const fromList = (path: string): string => path.replace(/^\/(\d+)(?=\/|$)/, (whole, i: string) => (matched[Number(i)] ? `/${seg(matched[Number(i)]!.path)}` : whole));
    const groups = p.members ? readGroups(groupFiles, p) : undefined;
    return {
      ...read,
      ...(groups ? { spaces: { ...read.spaces, [p.members!.space]: groups.space } } : {}),
      residue: [...residue, ...read.residue.map((r) => ({ ...r, path: fromList(r.path) })), ...(groups?.residue ?? [])],
      diagnostics: [
        ...diagnostics,
        ...(groups?.diagnostics ?? []),
        ...read.diagnostics.map((d) => {
          if (d.path === undefined) return d;
          const path = fromList(d.path);
          const at = locationOf(path);
          return { ...d, path, ...(at ? { at } : {}) };
        }),
      ],
    };
  },

  plan(space, p, ctx): Reduction {
    const planned = planItems(space, p, ctx);
    const grouped = p.members && ctx.spaces?.[p.members.space];
    if (!grouped) return planned;
    const items = new Set(flatRecords(planned.space).records.map((r) => r.node.id));
    const groups = planGroups(grouped, p, items, ctx.isMembership);
    return {
      space: planned.space,
      losses: [...planned.losses, ...groups.losses.map((l) => ({ ...l, space: p.members!.space }))],
      spaces: { ...planned.spaces, [p.members!.space]: groups.space },
    };
  },

  write(space, p, ctx) {
    const list = tagsArray.serialise(space, tagParams(p), { ...ctx, rootArray: true }).output as Record<string, unknown>[];
    const items = list.map((record) => [pathOf(String(record[p.idKey]), p.path), p.writeId ? record : Object.fromEntries(Object.entries(record).filter(([k]) => k !== p.idKey))] as const);
    return { output: Object.fromEntries([...items, ...(p.members ? writeGroups(ctx.spaces?.[p.members.space], p) : [])]) };
  },
});
