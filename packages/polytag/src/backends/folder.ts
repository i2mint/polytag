/**
 * The `folder` backend (Node): a document kept as many small JSON files. The document is a map from
 * each file's path (relative to `root`) to its content, for the files matching `path`
 * (`docs/{id}/meta.json`, or `{id}.json` beside other files): what the `sidecars` grammar reads, so
 * `app.open(el, { codec: { grammar: 'sidecars' } })` works over files already on disk. `also` adds
 * further templates whose files are part of the same document (`groups/{id}.json`, one per group).
 * `ignore` leaves out files and folders that match a template but are no item: a half-done
 * replacement some other program keeps beside the live one (`docs/*.r*-*`), a backup. They are not
 * read, written, removed or counted (nor reported: keep a pattern narrow), and a save with an item
 * whose file would be one is refused. The clash check of `bifurcated` does not look at them: content
 * that only `ignore` keeps apart from these files is still refused. A pattern starts at the root, case counts, and only `*` is special.
 *
 * A save writes only the files whose content changed, key order aside (the others keep their bytes),
 * each beside itself and then renamed over. It checks every file it is about to change against what it last read
 * and refuses the whole save if any moved (`between-saves`: not atomic across files, and a writer
 * racing inside one save is not seen). A file the document no longer has is **not** deleted unless
 * `removed: 'delete'`: the save is refused. The exception is a file this store itself created since
 * it loaded, which may go again (an undo of "new item"). A stored folder the caller could not use is never
 * replaced (`replaceable: false`). Hidden folders, `node_modules` and symlinks are not walked, a save
 * with an item whose file would be in such a folder is refused (unless `path` or `also` starts there), and
 * nothing is written or deleted through a symlinked folder. Ids hold no `/` unless `nested: true`.
 * The root must exist, and is the caller's: pass only a trusted one.
 *
 * Tag-agnostic: nothing here may import `@zodal/groups-*`.
 */

import { z } from 'zod';
import { ID, foldersBelow, isHidden, placed, template } from '../internal/id-template.js';
import { safePath, foldPath } from '../internal/paths.js';
import { BackendConflictError, BackendRefusedError, type BackendDescriptor, type FsLike } from './documents.js';

/** An entry of a directory listing (`fs.Dirent`). */
export interface DirEntryLike {
  readonly name: string;
  isDirectory(): boolean;
  isFile(): boolean;
}

/** The part of `node:fs/promises` the `folder` backend uses (pass `fs.promises`; a fake in a test is cast, `BackendEnv.fs` being typed for the narrower `FsLike`). */
export interface FolderFsLike extends FsLike {
  readdir(path: string, options: { withFileTypes: true }): Promise<readonly DirEntryLike[]>;
  mkdir(path: string, options: { recursive: true }): Promise<unknown>;
  realpath(path: string): Promise<string>;
  unlink(path: string): Promise<void>;
}

const isFolderFs = (fs: unknown): fs is FolderFsLike => {
  const f = fs as Record<string, unknown> | undefined;
  return !!f && ['readFile', 'writeFile', 'rename', 'readdir', 'mkdir', 'realpath', 'unlink'].every((m) => typeof f[m] === 'function');
};

const ANY = '*';

const ignorePattern = z
  .string()
  .max(1024)
  .refine((p) => safePath(p.split(ANY).join('x')), "ignore patterns are relative paths ('*' is any text but '/'), with no \"..\", \".\" or empty segment and no backslash")
  .refine((p) => !p.includes(ANY + ANY), "ignore patterns have no '**': '*' stays inside one path segment");

/** Does one path segment match one pattern segment, where `*` is any run of characters? */
const segmentMatches = (segment: string, pattern: string): boolean => {
  const [head, ...rest] = pattern.split(ANY) as [string, ...string[]];
  const tail = rest.pop();
  if (tail === undefined) return segment === head;
  if (!segment.startsWith(head)) return false;
  let at = head.length;
  for (const part of rest) {
    const found = segment.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return segment.length - tail.length >= at && segment.endsWith(tail);
};

/** Does `pattern` match `path`, or a folder it is in? */
const ignoredBy = (path: string, pattern: string): boolean => {
  const segments = path.split('/');
  const wanted = pattern.split('/');
  return wanted.length <= segments.length && wanted.every((w, i) => segmentMatches(segments[i]!, w));
};

const folderOptions = z.strictObject({
  root: z.string().min(1).max(4096).refine((p) => !p.includes('\0'), 'root must not contain a NUL character'),
  path: template.default(`${ID}.json`),
  also: z.array(template).max(16).default([]),
  ignore: z.array(ignorePattern).max(16).default([]),
  removed: z.enum(['refuse', 'delete']).default('refuse'),
  nested: z.boolean().default(false),
  maxFiles: z.number().int().positive().max(1_000_000).default(20_000),
});

const code = (error: unknown): string | undefined => (error as { code?: string } | null)?.code;
const why = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A value as text that does not depend on key order. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));

/** A decimal as its significant digits and magnitude, however it is spelled. */
const decimal = (token: string): string => {
  const [mantissa = '', exponent = '0'] = token.toLowerCase().split('e');
  const [whole = '', fraction = ''] = mantissa.replace('-', '').split('.');
  const digits = (whole + fraction).replace(/^0+/, '');
  const magnitude = Number(exponent) + whole.length - (whole.length + fraction.length - digits.length);
  return digits ? `${digits.replace(/0+$/, '')}e${magnitude}` : '0';
};

/** A number that a rewrite would change: JavaScript keeps another value than the one written. */
const inexact = (text: string): string | undefined =>
  (text.replace(/"(?:[^"\\]|\\.)*"/g, '""').match(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g) ?? []).find((token) => {
    const value = Number(token);
    return !Number.isFinite(value) || decimal(token) !== decimal(String(value));
  });

export const folderBackend: BackendDescriptor<z.infer<typeof folderOptions>> = {
  name: 'folder',
  label: 'A folder of small JSON files, one per item (Node; changes made between saves are detected)',
  runtimes: ['node'],
  fields: [
    { name: 'root', label: 'Folder', type: 'string', required: true },
    { name: 'path', label: "Where each item's file is, with {id} once", type: 'string' },
    { name: 'also', label: 'Further templates (group files)', type: 'json' },
    { name: 'ignore', label: "Files and folders to leave alone ('*' is any text but '/')", type: 'json' },
    { name: 'removed', label: "A removed item's file: 'refuse' the save, or 'delete' it", type: 'string' },
    { name: 'nested', label: 'Ids may contain / (files in subfolders)', type: 'boolean' },
    { name: 'maxFiles', label: 'Most files', type: 'number' },
  ],
  supports: (env) => isFolderFs(env.fs),
  parse: (o) => {
    const r = folderOptions.safeParse(o ?? {});
    if (!r.success) throw new Error(`folder: ${r.error.issues.map((i) => `${i.path.join('.') || '(options)'}: ${i.message}`).join('; ')}`);
    return r.data;
  },
  create: async ({ root, path: main, also, ignore, removed, nested, maxFiles }, env) => {
    const fs = env.fs;
    if (!isFolderFs(fs)) throw new Error('the folder backend is not available here (no file system with readdir and mkdir)');
    const base = root.replace(/[\\/]+$/, '');
    const templates = [main, ...also].map((text) => {
      const [head, tail] = text.split(ID) as [string, string];
      return { head, tail, depth: text.split('/').length, start: head.slice(0, head.lastIndexOf('/') + 1) };
    });
    const all = [main, ...also].map((t) => JSON.stringify(t)).join(' or ');
    const ignored = (path: string): boolean => ignore.some((pattern) => ignoredBy(path, pattern));
    const fitting = (path: string) =>
      templates.filter(({ head, tail, depth }) => path.length > head.length + tail.length && path.startsWith(head) && path.endsWith(tail) && (nested || path.split('/').length === depth));
    const matches = (path: string): boolean => safePath(path) && !ignored(path) && fitting(path).length > 0;
    // Only the folders the templates fix are walked, and (unless `nested`) only as deep as they go.
    const starts = [...new Set(templates.map((t) => t.start))].sort();
    const skipped = (name: string): boolean => isHidden(name) || name === 'node_modules';
    const roots = starts.filter((s) => !starts.some((other) => other !== s && s.startsWith(other) && !foldersBelow(s, other).some(skipped)));
    const deepest = Math.max(...templates.map((t) => t.depth));
    const absolute = (path: string): string => `${base}/${path}`;

    const read = async (path: string): Promise<string | null> => {
      try {
        return await fs.readFile(absolute(path), 'utf8');
      } catch (error) {
        if (code(error) === 'ENOENT') return null;
        throw new Error(`folder backend: cannot read ${JSON.stringify(path)}: ${why(error)}`);
      }
    };
    const list = async (): Promise<string[]> => {
      const found = new Set<string>();
      try {
        await fs.realpath(base || '/');
      } catch (error) {
        throw new Error(`folder backend: no folder at ${JSON.stringify(root)}: ${why(error)}`);
      }
      const walk = async (dir: string): Promise<void> => {
        let entries: readonly DirEntryLike[];
        try {
          entries = await fs.readdir(dir ? absolute(dir.slice(0, -1)) : base || '/', { withFileTypes: true });
        } catch (error) {
          if (code(error) === 'ENOENT') return;
          throw new Error(`folder backend: cannot list ${JSON.stringify(dir || '.')}: ${why(error)}`);
        }
        for (const entry of entries) {
          const path = `${dir}${entry.name}`;
          if (entry.isDirectory()) {
            if (!skipped(entry.name) && !ignored(path) && (nested || path.split('/').length < deepest)) await walk(`${path}/`);
          } else if (entry.isFile() && matches(path)) {
            if (found.size >= maxFiles) throw new Error(`folder backend: more than ${maxFiles} files match ${all}`);
            found.add(path);
          }
        }
      };
      for (const start of roots) await walk(start);
      return [...found].sort();
    };
    const parse = (path: string, text: string): unknown => {
      const number = inexact(text);
      if (number) throw new Error(`folder backend: ${JSON.stringify(path)} holds ${number}, a number too large or too precise to be written back exactly`);
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new Error(`folder backend: ${JSON.stringify(path)} is not JSON`);
      }
    };

    /** Each file as last read or written: its text (to see a change) and its value (to see ours). */
    let known = new Map<string, { text: string; value: string }>();
    const created = new Set<string>(); // files this store made since it loaded
    let counter = 0;

    /** Refuse a path whose folders go through a symlink: it would write or delete somewhere else. */
    const inside = async (path: string): Promise<void> => {
      const parts = path.split('/').slice(0, -1);
      const realBase = await fs.realpath(base || '/');
      for (; parts.length; parts.pop()) {
        let real: string;
        try {
          real = await fs.realpath(absolute(parts.join('/')));
        } catch (error) {
          if (code(error) === 'ENOENT') continue; // not made yet: check the folder above
          throw new Error(`folder backend: cannot resolve ${JSON.stringify(path)}: ${why(error)}`);
        }
        if (real !== `${realBase.replace(/\/$/, '')}/${parts.join('/')}`) throw new BackendRefusedError(`folder backend: not saved: ${JSON.stringify(path)} goes through a symlinked folder`);
        return;
      }
    };

    const write = async (path: string, text: string): Promise<void> => {
      const target = absolute(path);
      const temp = `${target}.${Math.random().toString(36).slice(2, 10)}-${++counter}.tmp`;
      try {
        await fs.mkdir(target.slice(0, target.lastIndexOf('/')) || '/', { recursive: true });
        await fs.writeFile(temp, text, 'utf8');
        await fs.rename(temp, target);
      } catch (error) {
        await fs.unlink(temp).catch(() => {}); // best effort: no stray temp file
        throw new Error(`folder backend: cannot write ${JSON.stringify(path)}: ${why(error)}`);
      }
    };

    return {
      conflicts: 'between-saves',
      replaceable: false,
      refusesRemovals: removed === 'refuse',
      codecParams: { path: main, ...(also.length ? { also } : {}) },
      files: await Promise.all([main, ...also].map(async (path) => ({ path: await placed((p) => fs.realpath(p), base, path), nested, listed: true }))),
      load: async () => {
        const next = new Map<string, { text: string; value: string }>();
        const document: [string, unknown][] = [];
        for (const path of await list()) {
          const text = await read(path);
          if (text === null) continue; // removed while we were listing
          const value = parse(path, text);
          next.set(path, { text, value: canonical(value) });
          document.push([path, value]);
        }
        known = next;
        created.clear();
        return document.length ? Object.fromEntries(document) : undefined;
      },
      save: async (document) => {
        if (typeof document !== 'object' || document === null || Array.isArray(document)) throw new Error('folder backend: the document must be a map of file path → content');
        const entries = Object.entries(document);
        const named = (paths: string[]) => `${paths.slice(0, 3).map((p) => JSON.stringify(p)).join(', ')} ${paths.length > 3 ? `and ${paths.length - 3} more ` : ''}`;
        const hidden = entries.filter(([path]) => ignored(path)).map(([path]) => path);
        if (hidden.length) throw new Error(`folder backend: ${named(hidden)}would not be read back: 'ignore' names them (${ignore.map((p) => JSON.stringify(p)).join(', ')}); use other ids or a narrower pattern`);
        const stray = entries.filter(([path]) => !matches(path)).map(([path]) => path);
        if (stray.length) {
          throw new Error(`folder backend: ${named(stray)}do not match ${all}; open with a codec that writes one file per item (grammar 'sidecars')`);
        }
        const unlisted = entries.filter(([path]) => fitting(path).every(({ start }) => foldersBelow(path, start).some(skipped))).map(([path]) => path);
        if (unlisted.length) throw new Error(`folder backend: ${named(unlisted)}would not be read back: hidden folders and node_modules are not walked; use other ids, or a template that does not go through one`);
        const changed = entries.map(([path, content]) => ({ path, value: canonical(content), content })).filter(({ path, value }) => known.get(path)?.value !== value);
        const wanted = new Set(entries.map(([path]) => path));
        const gone = [...known.keys()].filter((path) => !wanted.has(path));
        const theirs = gone.filter((path) => !created.has(path));
        if (theirs.length && removed === 'refuse') {
          throw new BackendRefusedError(`folder backend: not saved: ${theirs.length} file(s) would be removed (${theirs.slice(0, 3).map((p) => JSON.stringify(p)).join(', ')}); set removed: 'delete' to allow it`);
        }
        // Names already both on disk are this disk's business; a new one that clashes is not.
        const folds = new Map<string, number>();
        for (const [path] of entries) folds.set(foldPath(path), (folds.get(foldPath(path)) ?? 0) + 1);
        if (entries.some(([path]) => !known.has(path) && folds.get(foldPath(path))! > 1)) {
          throw new BackendRefusedError('folder backend: not saved: two files differ only in letter case or accent encoding, which one disk cannot hold');
        }
        // A new name that differs only so from a removed one may be the same file on this disk.
        const goneByFold = new Map(gone.map((path) => [foldPath(path), path]));
        const respelled = new Map<string, string>();
        for (const { path } of changed) {
          const old = known.has(path) ? undefined : goneByFold.get(foldPath(path));
          if (old !== undefined) respelled.set(path, old);
        }
        // Check everything first, so a refusal leaves every file as it was.
        for (const path of [...changed.map((c) => c.path), ...gone]) {
          await inside(path);
          const found = await read(path);
          const twin = respelled.get(path);
          if (found !== (known.get(path)?.text ?? null) && !(twin !== undefined && found === known.get(twin)!.text)) {
            throw new BackendConflictError(`the file ${JSON.stringify(path)} changed elsewhere since it was read: load it again before saving`);
          }
        }
        for (const { path, value, content } of changed) {
          const text = `${JSON.stringify(content, null, 2)}\n`;
          const old = respelled.get(path);
          if (old !== undefined) {
            // Respell first: at no point is the content only in a temporary file.
            await fs.rename(absolute(old), absolute(path));
            known.set(path, known.get(old)!);
            known.delete(old);
          }
          const fresh = !known.has(path) || (old !== undefined && created.has(old));
          await write(path, text);
          known.set(path, { text, value });
          if (fresh) created.add(path);
        }
        for (const path of gone.filter((p) => known.has(p))) {
          await fs.unlink(absolute(path));
          known.delete(path);
          created.delete(path);
        }
      },
    };
  },
};
