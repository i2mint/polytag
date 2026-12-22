/**
 * Content backends (i2mint/polytag#2, ADR 0003 §4): where an item's content (a PDF, an image, a
 * text) lives, addressed by record id and field. A {@link ContentStore} is the content half of
 * zodal's `DataProvider`, with the same signatures, so a zodal blob provider
 * (`createInMemoryBlobProvider`, `s3Blob`, `supabaseStorageBlob`) is one with no wrapping;
 * `contentFromProviderDescriptor` (`polytag/providers`) adapts a zodal descriptor into this catalog.
 *
 * Tag-agnostic, and no run-time zodal import: nothing here may import `@zodal/groups-*`, and only
 * types come from `@zodal/core`.
 */

import type { ContentRef } from '@zodal/core';
import { z } from 'zod';
import { ID, overlap, placed, template, type StoreFile } from '../internal/id-template.js';
import { foldPath, safePath } from '../internal/paths.js';
import { createRegistry, type Registry } from '../internal/registry.js';
import type { BackendDescriptor } from './documents.js';

export type { ContentRef } from '@zodal/core';

/** Per-write options: zodal's `ContentWriteInit`. */
export interface ContentWriteOptions {
  /** The content's MIME type. */
  readonly mimeType?: string;
  /** `Cache-Control` for whoever serves the bytes. */
  readonly cacheControl?: string;
  /** Write only when nothing is stored for this field; otherwise resolve with what is stored. */
  readonly ifAbsent?: boolean;
  /** A content hash the caller already knows, recorded on the reference (the `fs` store gives the SHA-256 in hex when there is none). */
  readonly hash?: string;
}

/** Content by record id and field (the content methods of zodal's `DataProvider`). */
export interface ContentStore {
  setContent(id: string, field: string, content: unknown, init?: ContentWriteOptions): Promise<ContentRef>;
  /**
   * Rejects when nothing is stored for this field. What it resolves with depends on the store: the
   * in-memory one gives back the value as it was given (a copy), zodal's blob providers a `Blob`.
   * Treat it as `unknown`, or use `getUrl` for anything a browser loads by address.
   */
  getContent(id: string, field: string): Promise<unknown>;
  /** What is stored, without the bytes, or `null`. */
  headContent?(id: string, field: string): Promise<ContentRef | null>;
  /** A directly fetchable address, or `null`. */
  getUrl?(id: string, field: string): Promise<string | null>;
  /** The files it writes, where it was given them (`DocumentStore.files` is the metadata's). */
  readonly files?: readonly StoreFile[];
}

/** A descriptor of a content backend. */
export type ContentBackendDescriptor<O = Record<string, unknown>> = BackendDescriptor<O, ContentStore>;

/** The byte size of a content value, when it can be told without reading a stream. */
function sizeOf(content: unknown): number | undefined {
  if (typeof content === 'string') return new TextEncoder().encode(content).length;
  if (content instanceof ArrayBuffer) return content.byteLength;
  if (ArrayBuffer.isView(content)) return content.byteLength;
  if (typeof Blob !== 'undefined' && content instanceof Blob) return content.size;
  return undefined;
}

/** A copy the caller cannot change behind the store's back (a Blob is immutable already). */
function copyOf(content: unknown): unknown {
  if (typeof Blob !== 'undefined' && content instanceof Blob) return content;
  try {
    return structuredClone(content);
  } catch {
    throw new Error('in-memory content must be a string, bytes (an ArrayBuffer or a typed array), a Blob or another structured-cloneable value; a stream is not: read it first');
  }
}

const inMemoryContent: ContentBackendDescriptor<Record<string, never>> = {
  name: 'inMemory',
  label: 'In memory (lost on reload)',
  runtimes: ['any'],
  fields: [],
  supports: () => true,
  parse: (o) => {
    const r = z.strictObject({}).safeParse(o ?? {});
    if (!r.success) throw new Error(`inMemory: ${r.error.issues.map((i) => `${i.path.join('.') || '(options)'}: ${i.message}`).join('; ')}`);
    return r.data as Record<string, never>;
  },
  create: async () => {
    const stored = new Map<string, { content: unknown; ref: ContentRef }>();
    const key = (id: string, field: string) => JSON.stringify([id, field]);
    return {
      async setContent(id, field, content, init = {}) {
        const k = key(id, field);
        const there = stored.get(k);
        if (init.ifAbsent && there) return { ...there.ref };
        const size = sizeOf(content);
        const mimeType = init.mimeType ?? (typeof Blob !== 'undefined' && content instanceof Blob && content.type ? content.type : typeof content === 'string' ? 'text/plain' : undefined);
        const ref: ContentRef = { _tag: 'ContentRef', itemId: id, field, ...(mimeType ? { mimeType } : {}), ...(size !== undefined ? { size } : {}), ...(init.hash ? { hash: init.hash } : {}) };
        stored.set(k, { content: copyOf(content), ref });
        return { ...ref };
      },
      async getContent(id, field) {
        const there = stored.get(key(id, field));
        if (!there) throw new Error(`no content stored for ${JSON.stringify(id)}, field ${JSON.stringify(field)}`);
        return copyOf(there.content);
      },
      async headContent(id, field) {
        const there = stored.get(key(id, field));
        return there ? { ...there.ref } : null;
      },
    };
  },
};

/**
 * The part of `node:fs/promises` the `fs` content backend uses: bytes, directories and a hard link
 * (pass `fs.promises`, which has all of it; `BackendEnv.fs` is typed for the document backend's narrower `FsLike`, so a fake of this one is cast).
 */
export interface FsBytesLike {
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array | string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  mkdir(path: string, options: { recursive: true }): Promise<unknown>;
  /** Makes `to` another name of `from`, failing with `EEXIST` when `to` exists: the atomic "only if absent". */
  link(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
  /** The size of a file (and, where known, when it was written, its permissions and that it is a file); rejects with `ENOENT` when it is not there. */
  stat(path: string): Promise<{ readonly size: number; readonly mtimeMs?: number; readonly mode?: number; isFile?(): boolean }>;
  /** The folder's one real name, to see that the metadata's files are not in the way; without it paths are compared as written. */
  realpath?(path: string): Promise<string>;
  /** Keeps a replaced file's permissions; without it the new file has the default ones. */
  chmod?(path: string, mode: number): Promise<void>;
}

const isBytesFs = (fs: unknown): fs is FsBytesLike => {
  const f = fs as Record<string, unknown> | undefined;
  return !!f && ['readFile', 'writeFile', 'rename', 'mkdir', 'link', 'unlink', 'stat'].every((m) => typeof f[m] === 'function');
};

/** The longest segment written as it is: with the sidecar suffix it stays under the 255 bytes a file name may have. */
const MAX_SEGMENT = 200;
/** Names Windows reserves, with or without an extension. */
const DEVICE_NAME = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/;

/** A 64-bit-ish hash (two FNV-1a passes) in base 36: tells long names that share a prefix apart. */
function shortHash(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 0x01000193) >>> 0;
    b = Math.imul(b ^ text.charCodeAt(i), 0x85ebca6b) >>> 0;
  }
  return a.toString(36) + b.toString(36);
}

/**
 * One path segment for an id or a field: percent-encoded, so no id can hold a separator, a `..`, a NUL or a drive
 * letter; a leading or trailing `.` is encoded too (nothing collides with the store's own `.meta` and `.tmp-` names,
 * and Windows keeps the name), a Windows device name loses its first letter to an escape, and a capital letter is
 * written `^` and its lower case, so two ids differing only in case are two files on a case-insensitive file
 * system. A name over 200 bytes is cut and given a hash of the whole, so it fits whatever follows it.
 * (This covers the names; a link planted under the root is followed, the root being trusted.)
 */
function fsSegment(name: string): string {
  if (name === '') throw new Error('an id and a field must not be empty');
  const encoded = encodeURIComponent(name)
    .replace(/[*!'()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .split(/(%[0-9A-F]{2})/)
    .map((part, i) => (i % 2 ? part : part.replace(/[A-Z]/g, (c) => `^${c.toLowerCase()}`)))
    .join('');
  const hex = (c: string) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`;
  let out = encoded.replace(/^\./, '%2E').replace(/\.$/, '%2E');
  if (DEVICE_NAME.test(out)) out = hex(out[0]!) + out.slice(1);
  return out.length <= MAX_SEGMENT ? out : `${out.slice(0, 120).replace(/%[0-9A-F]?$/, '')}~${shortHash(name)}`;
}

/** The SHA-256 of some bytes, in hex (Web Crypto: in Node 19+ and every browser, no import). */
async function digestOf(data: Uint8Array): Promise<string> {
  const sum = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', data as unknown as ArrayBuffer));
  return Array.from(sum, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Where the `fs` store keeps its sidecars when it was given `paths`. */
const SIDECARS = '.meta';
const inSidecars = (path: string): boolean => foldPath(path).split('/')[0] === SIDECARS;
/** How long after its content was written a sidecar may still be on its way. */
const SIDECAR_WAIT_MS = 2_000;

const fsContentOptions = z.strictObject({
  root: z.string().min(1).max(4096).refine((p) => !p.includes('\0'), 'root must not contain a NUL character'),
  /**
   * Where the files already are, per field: `{ pdf: 'references/{id}.pdf' }`. The id goes in as it
   * is, so one that cannot be part of a path is refused, and so is a field with no template here;
   * two ids that differ only in letter case are one file where the disk says so (macOS, Windows).
   * A write puts a new file in the old one's place, with its permissions; a link becomes a file.
   * Default: a folder per id and a file per field, both encoded so that any name fits.
   */
  paths: z
    .record(z.string().min(1), template)
    .refine((paths) => Object.keys(paths).length > 0, 'paths needs a field')
    .refine((paths) => {
      const all = Object.values(paths);
      return !all.some((one, i) => all.slice(i + 1).some((other) => overlap({ path: one, nested: true }, { path: other, nested: true })));
    }, 'two fields must not be able to share a file')
    .refine((paths) => !Object.values(paths).some(inSidecars), `'${SIDECARS}' is where the sidecars go`)
    .optional(),
  /** Answer `getUrl` with a `file:` URL (the root must be absolute). Default: `null`, the caller's choice. */
  fileUrls: z.boolean().optional(),
  /**
   * `headContent` reads the file and checks it against the digest its sidecar names, so a sidecar
   * never speaks for another write's bytes, and gives the digest as `hash` when no other was
   * recorded, so equal files are found whoever wrote them (default `true`). `false` trusts the size
   * alone, with no read: a file this store did not write then has no `hash`.
   */
  verifyContent: z.boolean().optional(),
});

const fsContent: ContentBackendDescriptor<z.infer<typeof fsContentOptions>> = {
  name: 'fs',
  label: 'A folder of files (Node; one file per record id and field, or where they already are, with a sidecar of what each is)',
  runtimes: ['node'],
  fields: [
    { name: 'root', label: 'Folder', type: 'string', required: true },
    { name: 'paths', label: "Where each field's file is, with {id} once (default: a folder per id)", type: 'json', required: false },
    { name: 'fileUrls', label: 'Give file: URLs (the folder must be absolute)', type: 'boolean', required: false },
    { name: 'verifyContent', label: 'Check files against their recorded digest (reads each file; default on)', type: 'boolean', required: false },
  ],
  supports: (env) => isBytesFs(env.fs),
  parse: (o) => {
    const r = fsContentOptions.safeParse(o ?? {});
    if (!r.success) throw new Error(`fs: ${r.error.issues.map((i) => `${i.path.join('.') || '(options)'}: ${i.message}`).join('; ')}`);
    return r.data;
  },
  create: async ({ root, paths, fileUrls, verifyContent = true }, env) => {
    const fs = env.fs;
    if (!isBytesFs(fs)) throw new Error('the fs content backend is not available here (no file system with mkdir, link, unlink and stat)');
    const base = root.replace(/[\\/]+$/, '');
    const fileOf = (id: string, field: string): string => {
      if (!paths) return `${base}/${fsSegment(id)}/${fsSegment(field)}`;
      if (!Object.hasOwn(paths, field)) throw new Error(`fs content backend: no path for the field ${JSON.stringify(field)}: add it to 'paths' (${Object.keys(paths).map((f) => JSON.stringify(f)).join(', ')})`);
      const path = paths[field]!.split(ID).join(id);
      if (id === '' || !safePath(path) || inSidecars(path)) throw new Error(`fs content backend: the id ${JSON.stringify(id)} cannot be part of the path ${JSON.stringify(paths[field])}`);
      return `${base}/${path}`;
    };
    // Hidden, so whatever else reads the folder (the `folder` backend) skips it, and no encoded id is it.
    const metaOf = (id: string, field: string) => (paths ? `${base}/${SIDECARS}/${fsSegment(id)}/${fsSegment(field)}.json` : `${base}/${fsSegment(id)}/.meta/${fsSegment(field)}.json`);
    const parentOf = (path: string) => path.slice(0, path.lastIndexOf('/'));
    // ENOTDIR: a file is where a folder of the path would be.
    const enoent = (e: unknown) => ['ENOENT', 'ENOTDIR'].includes((e as { code?: string } | null)?.code ?? '');
    let counter = 0;
    const temp = (path: string) => `${parentOf(path)}/.tmp-${Date.now().toString(36)}-${(counter++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const bytesOf = async (content: unknown): Promise<Uint8Array> => {
      if (typeof content === 'string') return new TextEncoder().encode(content);
      if (content instanceof ArrayBuffer) return new Uint8Array(content);
      if (ArrayBuffer.isView(content)) return new Uint8Array(content.buffer, content.byteOffset, content.byteLength);
      if (typeof Blob !== 'undefined' && content instanceof Blob) return new Uint8Array(await content.arrayBuffer());
      throw new Error('fs content must be a string, bytes (an ArrayBuffer or a typed array) or a Blob; a stream is not: read it first');
    };
    /** Write beside, then move into place: a reader sees the old file or the new one, never half of one. */
    const putFile = async (path: string, data: Uint8Array | string, onlyIfAbsent: boolean): Promise<boolean> => {
      const tmp = temp(path);
      try {
        await fs.writeFile(tmp, data);
        if (onlyIfAbsent) {
          try {
            await fs.link(tmp, path);
          } catch (error) {
            if ((error as { code?: string } | null)?.code === 'EEXIST') return false;
            throw error;
          }
          await fs.unlink(tmp);
          return true;
        }
        const mode = fs.chmod && (await fs.stat(path).catch(() => undefined))?.mode;
        if (mode !== undefined) await fs.chmod!(tmp, mode & 0o777);
        await fs.rename(tmp, path);
        return true;
      } catch (error) {
        const code = (error as { code?: string } | null)?.code;
        throw Object.assign(new Error(`fs content backend: cannot write ${JSON.stringify(path)}: ${error instanceof Error ? error.message : String(error)}`, { cause: error }), code ? { code } : {});
      } finally {
        await fs.unlink(tmp).catch(() => {}); // best effort: no stray temp file (after a rename it is already gone)
      }
    };
    const head = async (id: string, field: string): Promise<ContentRef | null> => {
      let size: number;
      try {
        const at = await fs.stat(fileOf(id, field));
        if (at.isFile?.() === false) return null; // a folder of that name holds no content
        size = at.size;
      } catch (error) {
        if (enoent(error)) return null;
        throw error;
      }
      let sidecar: Partial<ContentRef> = {};
      try {
        const parsed: unknown = JSON.parse(new TextDecoder().decode(await fs.readFile(metaOf(id, field))));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) sidecar = parsed as Partial<ContentRef>;
      } catch {
        // no sidecar (a write that stopped between the two files): what the file itself says
      }
      // a sidecar of another write (a crash between the two files, or two writers crossing) must not speak
      // for these bytes: it counts only when it knows this size and, when it names a digest, these bytes.
      // A sidecar from before digests has the size only.
      let mine: Partial<ContentRef> = sidecar.size === size ? sidecar : {};
      const named = 'digest' in mine ? (mine as { digest?: unknown }).digest : undefined;
      if ('digest' in mine && typeof named !== 'string') mine = {}; // a digest that is not a string cannot match anything
      let digest = 'digest' in mine ? (named as string) : undefined;
      if (verifyContent) {
        try {
          const actual = await digestOf(await fs.readFile(fileOf(id, field)));
          if (digest !== undefined && digest !== actual) mine = {};
          digest = actual;
        } catch (error) {
          if (enoent(error)) return null;
          // a file too large to read whole (Node: ERR_FS_FILE_TOO_LARGE) keeps the size-only check, and has no digest of ours
          if ((error as { code?: string } | null)?.code !== 'ERR_FS_FILE_TOO_LARGE') throw error;
          digest = undefined;
        }
      }
      const hash = mine.hash || digest;
      return { _tag: 'ContentRef', itemId: id, field, ...(mine.mimeType ? { mimeType: mine.mimeType } : {}), size, ...(hash ? { hash } : {}) };
    };
    /** After losing an `ifAbsent` race: the winner's sidecar follows its content, so give it a moment. A file that was there before has none to wait for. */
    const settledHead = async (id: string, field: string): Promise<ContentRef> => {
      const at = await fs.stat(fileOf(id, field)).catch(() => undefined);
      if (at?.isFile?.() === false) throw new Error(`fs content backend: a folder is where the file of ${JSON.stringify(id)}, field ${JSON.stringify(field)}, would be`);
      const attempts = at?.mtimeMs !== undefined && Math.abs(Date.now() - at.mtimeMs) > SIDECAR_WAIT_MS ? 0 : 20;
      for (let attempt = 0; attempt < attempts; attempt++) {
        try {
          await fs.stat(metaOf(id, field));
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 10));
        }
      }
      const ref = await head(id, field);
      if (!ref) throw new Error(`fs content backend: ${JSON.stringify(id)} field ${JSON.stringify(field)} disappeared while being written`);
      return ref;
    };
    const written = Object.entries(paths ?? {}).flatMap(([field, path]) => [
      { path, nested: true },
      { path: `${SIDECARS}/${ID}/${fsSegment(field)}.json`, nested: false },
    ]);
    const files = paths && (await Promise.all(written.map(async ({ path, nested }) => ({ path: await placed(fs.realpath && ((p) => fs.realpath!(p)), base, path), nested }))));
    return {
      ...(files ? { files } : {}),
      async setContent(id, field, content, init = {}) {
        const data = await bytesOf(content);
        for (const path of [fileOf(id, field), metaOf(id, field)]) await fs.mkdir(parentOf(path), { recursive: true });
        const mimeType = init.mimeType ?? (typeof Blob !== 'undefined' && content instanceof Blob && content.type ? content.type : typeof content === 'string' ? 'text/plain' : undefined);
        const digest = await digestOf(data); // before the first write: a failure leaves nothing half done
        const wrote = await putFile(fileOf(id, field), data, init.ifAbsent === true);
        if (!wrote) return settledHead(id, field); // there already: what is stored stays
        await putFile(metaOf(id, field), JSON.stringify({ size: data.byteLength, digest, ...(mimeType ? { mimeType } : {}), ...(init.hash ? { hash: init.hash } : {}) }), false);
        return { _tag: 'ContentRef', itemId: id, field, ...(mimeType ? { mimeType } : {}), size: data.byteLength, hash: init.hash || digest };
      },
      async getContent(id, field) {
        try {
          return new Uint8Array(await fs.readFile(fileOf(id, field))); // plain bytes, not a pooled Buffer
        } catch (error) {
          if (enoent(error)) throw new Error(`no content stored for ${JSON.stringify(id)}, field ${JSON.stringify(field)}`);
          throw error;
        }
      },
      headContent: head,
      async getUrl(id, field) {
        if (!fileUrls || !base.startsWith('/')) return null;
        return (await head(id, field)) ? `file://${fileOf(id, field).split('/').map(encodeURIComponent).join('/')}` : null;
      },
    };
  },
};

/** A content catalog holding `inMemory` and `fs` (Node). Add zodal blob providers with `contentFromProviderDescriptor` (`polytag/providers`). */
export function defaultContentBackends(): Registry<ContentBackendDescriptor<any>> {
  const catalog = createRegistry<ContentBackendDescriptor<any>>((d) => d.name, { kind: 'content backend' });
  catalog.register(inMemoryContent);
  catalog.register(fsContent);
  return catalog;
}
