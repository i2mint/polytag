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
 * produces only the sidecar entries. An id that would escape its folder (`..`, a leading `/`) is
 * never written, so a program that writes the entries to disk can trust the keys it is given.
 */

import { z } from 'zod';
import { isPlainObject } from '../formats/index.js';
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
    path: z.string().default(`${ID}.json`).refine((p) => p.split(ID).length === 2, `path needs '${ID}' exactly once`),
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

/** Can `id` be put in a path without leaving its folder or naming no file? */
const unsafeId = (id: string): boolean => /[\0\\]/.test(id) || id.split('/').some((part) => part === '' || part === '.' || part === '..');

/** `docs/{id}/meta.json` when exactly one segment varies and the file names agree, else `{id}.json`. */
function inferTemplate(paths: readonly string[]): string {
  const split = paths.map((p) => p.split('/'));
  const [first] = split;
  if (paths.length > 1 && first && first.length > 1 && split.every((s) => s.length === first.length)) {
    const varying = first.map((_, i) => i).filter((i) => split.some((s) => s[i] !== first[i]));
    if (varying.length === 1 && varying[0]! < first.length - 1) return first.map((part, i) => (i === varying[0] ? ID : part)).join('/');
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
    if (!entries.length || !entries.every(([path, v]) => path.endsWith('.json') && isPlainObject(v))) return noDetection();
    const records = entries.map(([, v]) => v as Record<string, unknown>);
    const fields = listFields(records);
    const tags = fields.find((f) => inLexicon(f.key, LEXICON.tags)) ?? fields[0];
    const template = inferTemplate(entries.map(([path]) => path));
    const writeId = entries.every(([path, v]) => own(v as Record<string, unknown>, 'id') === idOf(path, template));
    return {
      score: tags && inLexicon(tags.key, LEXICON.tags) ? 0.95 : 0.6,
      evidence: [`${entries.length} entries keyed by .json paths, each an object (${template})`, ...(tags ? [`'${tags.key}' is a list field`] : [])],
      suggestedParams: { path: template, ...(tags ? { tagsKey: tags.key } : {}), ...(writeId ? { writeId } : {}) },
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
      const id = idOf(path, p.path);
      if (id === undefined || !isPlainObject(value)) {
        residue.push({ path: `/${seg(path)}`, value });
        note(path, id === undefined ? `does not match '${p.path}'; not read` : 'is not a record; not read', id);
        continue;
      }
      const inside = own(value, p.idKey);
      if (inside !== undefined && String(inside) !== id) note(path, `its '${p.idKey}' (${String(inside)}) differs from the path's id; the path's is used`, id);
      matched.push({ path, record: Object.fromEntries([[p.idKey, id], ...Object.entries(value).filter(([k]) => k !== p.idKey)]) });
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
    const bad = new Set(flatRecords(planned.space).records.map((r) => r.node.id).filter(unsafeId));
    if (!bad.size) return planned;
    const without = (s: SpaceSnapshot): SpaceSnapshot => ({ nodes: s.nodes.filter((n) => !bad.has(n.id)), edges: s.edges.filter((e) => !bad.has(e.child)) });
    const space2 = without(planned.space);
    return {
      space: space2,
      losses: [
        ...planned.losses,
        loss('identity-collision', 'drop', [...bad], `the item id(s) ${[...bad].map((b) => JSON.stringify(b)).join(', ')} cannot be part of a file path; they are not written`),
      ],
      ...(planned.spaces ? { spaces: Object.fromEntries(Object.entries(planned.spaces).map(([name, s]) => [name, without(s)])) } : {}),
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
