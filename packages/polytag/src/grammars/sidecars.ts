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
 * The keys are file paths a program may write to, so one rule (`internal/paths.ts`) holds on both
 * sides: relative, no `..`, `.` or empty segment, no backslash or NUL. A template that breaks it is
 * refused, an entry that does is not read, and an item whose path would is not written; nor are two
 * items whose files could not both exist (one path a folder of the other, or equal but for case).
 * Names a particular system reserves (Windows' `nul`, `:`) are for whatever writes the files.
 */

import { z } from 'zod';
import { isPlainObject } from '../formats/index.js';
import { safePath } from '../internal/paths.js';
import { type Diagnostic, type Detection, defineGrammar, noDetection, type ParseResult } from '../grammar.js';
import { type Reduction, loss } from '../loss.js';
import type { SpaceSnapshot } from '../model/snapshot.js';
import { locationOf, seg } from './shared/builder.js';
import { flatRecords } from './shared/flat.js';
import { own } from './shared/records.js';
import { LEXICON, inLexicon, listFields } from './shared/shape.js';
import { tagsArray, type TagsArrayParams } from './tags.js';

const ID = '{id}';

/** Params of `sidecars`. */
export const sidecarsParams = z
  .object({
    /** Where each item's file is, relative to the root, with `{id}` once. */
    path: z
      .string()
      .default(`${ID}.json`)
      .refine((p) => p.split(ID).length === 2, `path needs '${ID}' exactly once`)
      .refine((p) => safePath(p.split(ID).join('x')), 'path must be relative, with no "..", "." or empty segment and no backslash'),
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
  })
  .superRefine((p, ctx) => {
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
function unwritable(ids: readonly string[], template: string): Set<string> {
  const bad = new Set<string>();
  const files = new Set<string>();
  const folders = new Set<string>();
  for (const id of ids) {
    const path = pathOf(id, template);
    const key = path.toLowerCase(); // a case-insensitive disk holds one of `A` and `a`
    const parents = key.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/'));
    if (!safePath(id) || !safePath(path) || files.has(key) || folders.has(key) || parents.some((f) => files.has(f))) {
      bad.add(id);
      continue;
    }
    files.add(key);
    for (const f of parents) folders.add(f);
  }
  return bad;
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
    for (const [path, value] of Object.entries(input)) {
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
    const carrying = Object.entries(input).filter(([path, v]) => readableId(path, p.path) !== undefined && isPlainObject(v) && own(v, p.idKey) !== undefined);
    if (!p.writeId && carrying.length && carrying.length < matched.length) {
      note(carrying[0]![0], `only some files carry '${p.idKey}': writing would remove it from them (set writeId to add it to all)`);
    }
    const read = tagsArray.parse(
      matched.map((m) => m.record),
      tagParams(p),
    );
    // `tags-array` points into the list we made: point back at the files.
    const fromList = (path: string): string => path.replace(/^\/(\d+)(?=\/|$)/, (whole, i: string) => (matched[Number(i)] ? `/${seg(matched[Number(i)]!.path)}` : whole));
    return {
      ...read,
      residue: [...residue, ...read.residue.map((r) => ({ ...r, path: fromList(r.path) }))],
      diagnostics: [
        ...diagnostics,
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
    const planned = tagsArray.plan(space, tagParams(p), ctx);
    const bad = unwritable(
      flatRecords(planned.space).records.map((r) => r.node.id),
      p.path,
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
  },

  write(space, p, ctx) {
    const list = tagsArray.serialise(space, tagParams(p), { ...ctx, rootArray: true }).output as Record<string, unknown>[];
    return {
      output: Object.fromEntries(
        list.map((record) => [pathOf(String(record[p.idKey]), p.path), p.writeId ? record : Object.fromEntries(Object.entries(record).filter(([k]) => k !== p.idKey))]),
      ),
    };
  },
});
