/**
 * The `folder` backend (Node): a document kept as many small JSON files. The document is a map from
 * each file's path (relative to `root`) to its content, for the files matching `path`
 * (`docs/{id}/meta.json`, or `{id}.json` beside other files): what the `sidecars` grammar reads, so
 * `app.open(el, { codec: { grammar: 'sidecars' } })` works over files already on disk.
 *
 * A save writes only the files whose content changed (the others keep their bytes), each beside
 * itself and then renamed over. It checks every file it is about to change against what it last read
 * and refuses the whole save if any moved (`between-saves`: not atomic across files, and a writer
 * racing inside one save is not seen). A file the document no longer has is **not** deleted unless
 * `removed: 'delete'`: the save is refused. Hidden folders, `node_modules` and symlinks are not
 * walked. The root is the caller's: pass only a trusted one.
 *
 * Tag-agnostic: nothing here may import `@zodal/groups-*`.
 */

import { z } from 'zod';
import { safePath } from '../internal/paths.js';
import { BackendConflictError, type BackendDescriptor, type FsLike } from './documents.js';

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
  unlink(path: string): Promise<void>;
}

const isFolderFs = (fs: unknown): fs is FolderFsLike => {
  const f = fs as Record<string, unknown> | undefined;
  return !!f && ['readFile', 'writeFile', 'rename', 'readdir', 'mkdir', 'unlink'].every((m) => typeof f[m] === 'function');
};

const ID = '{id}';

const folderOptions = z.strictObject({
  root: z.string().min(1).max(4096).refine((p) => !p.includes('\0'), 'root must not contain a NUL character'),
  path: z
    .string()
    .default(`${ID}.json`)
    .refine((p) => p.split(ID).length === 2, `path needs '${ID}' exactly once`)
    .refine((p) => safePath(p.split(ID).join('x')), 'path must be relative, with no "..", "." or empty segment and no backslash'),
  removed: z.enum(['refuse', 'delete']).default('refuse'),
  maxFiles: z.number().int().positive().max(1_000_000).default(20_000),
});

const code = (error: unknown): string | undefined => (error as { code?: string } | null)?.code;
const why = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const folderBackend: BackendDescriptor<z.infer<typeof folderOptions>> = {
  name: 'folder',
  label: 'A folder of small JSON files, one per item (Node; changes made between saves are detected)',
  runtimes: ['node'],
  fields: [
    { name: 'root', label: 'Folder', type: 'string', required: true },
    { name: 'path', label: "Where each item's file is, with {id} once", type: 'string' },
    { name: 'removed', label: "A removed item's file: 'refuse' the save, or 'delete' it", type: 'string' },
    { name: 'maxFiles', label: 'Most files', type: 'number' },
  ],
  supports: (env) => isFolderFs(env.fs),
  parse: (o) => {
    const r = folderOptions.safeParse(o ?? {});
    if (!r.success) throw new Error(`folder: ${r.error.issues.map((i) => `${i.path.join('.') || '(options)'}: ${i.message}`).join('; ')}`);
    return r.data;
  },
  create: async ({ root, path: template, removed, maxFiles }, env) => {
    const fs = env.fs;
    if (!isFolderFs(fs)) throw new Error('the folder backend is not available here (no file system with readdir and mkdir)');
    const base = root.replace(/[\\/]+$/, '');
    const [head, tail] = template.split(ID) as [string, string];
    const matches = (path: string): boolean => path.length > head.length + tail.length && path.startsWith(head) && path.endsWith(tail) && safePath(path);
    // Only the folder the template fixes is walked, and only as deep as a match can be.
    const start = head.slice(0, head.lastIndexOf('/') + 1);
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
      const found: string[] = [];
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
            if (!entry.name.startsWith('.') && entry.name !== 'node_modules') await walk(`${path}/`);
          } else if (entry.isFile() && matches(path)) {
            if (found.length >= maxFiles) throw new Error(`folder backend: more than ${maxFiles} files match ${JSON.stringify(template)}`);
            found.push(path);
          }
        }
      };
      await walk(start);
      return found.sort();
    };
    const parse = (path: string, text: string): unknown => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new Error(`folder backend: ${JSON.stringify(path)} is not JSON`);
      }
    };

    /** Each file as last read or written: its text (to see a change) and its value (to see ours). */
    let known = new Map<string, { text: string; value: string }>();
    let counter = 0;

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
      codecParams: { path: template },
      load: async () => {
        const next = new Map<string, { text: string; value: string }>();
        const document: [string, unknown][] = [];
        for (const path of await list()) {
          const text = await read(path);
          if (text === null) continue; // removed while we were listing
          const value = parse(path, text);
          next.set(path, { text, value: JSON.stringify(value) });
          document.push([path, value]);
        }
        known = next;
        return document.length ? Object.fromEntries(document) : undefined;
      },
      save: async (document) => {
        if (typeof document !== 'object' || document === null || Array.isArray(document)) throw new Error('folder backend: the document must be a map of file path → content');
        const entries = Object.entries(document);
        const stray = entries.filter(([path]) => !matches(path)).map(([path]) => path);
        if (stray.length) {
          throw new Error(`folder backend: ${stray.slice(0, 3).map((p) => JSON.stringify(p)).join(', ')} ${stray.length > 3 ? `and ${stray.length - 3} more ` : ''}do not match ${JSON.stringify(template)}; open with a codec that writes one file per item (grammar 'sidecars')`);
        }
        const changed = entries.map(([path, content]) => ({ path, value: JSON.stringify(content), content })).filter(({ path, value }) => known.get(path)?.value !== value);
        const wanted = new Set(entries.map(([path]) => path));
        const gone = [...known.keys()].filter((path) => !wanted.has(path));
        if (gone.length && removed === 'refuse') {
          throw new Error(`folder backend: not saved: ${gone.length} file(s) would be removed (${gone.slice(0, 3).map((p) => JSON.stringify(p)).join(', ')}); set removed: 'delete' to allow it`);
        }
        // Check everything first, so a conflict leaves every file as it was.
        for (const path of [...changed.map((c) => c.path), ...gone]) {
          if ((await read(path)) !== (known.get(path)?.text ?? null)) {
            throw new BackendConflictError(`the file ${JSON.stringify(path)} changed elsewhere since it was read: load it again before saving`);
          }
        }
        for (const { path, value, content } of changed) {
          const text = `${JSON.stringify(content, null, 2)}\n`;
          await write(path, text);
          known.set(path, { text, value });
        }
        for (const path of gone) {
          await fs.unlink(absolute(path));
          known.delete(path);
        }
      },
    };
  },
};
