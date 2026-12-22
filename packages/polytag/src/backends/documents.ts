/**
 * The default backends of the catalog (i2mint/polytag#2): where a collection's one JSON document
 * lives. A backend is a **document store** (`load` / `save`), so it does not know what a group is;
 * the facade keeps a collection seed in it. Entries: `inMemory`, `localStorage` (a `Storage`),
 * `http` (GET and PUT of one URL, with headers: secret), `fs` (a file, Node; the environment passes `fs`),
 * `folder` (a file per item, Node: `folder.ts`). Each says which runtimes it works in, whether
 * the environment can run it (`supports`), and its option fields (for a form), marking the secret ones.
 *
 * The environment is passed in (`BackendEnv`: a `storage`, a `fetch`), never reached for as a global:
 * so the same code runs in a page, in Node and in a test. A catalog is extended by registering a
 * descriptor of your own.
 *
 * Tag-agnostic: nothing here may import `@zodal/groups-*`.
 */

import { z } from 'zod';
import { placed, type StoreFile } from '../internal/id-template.js';
import { createRegistry, type Registry } from '../internal/registry.js';
import { folderBackend } from './folder.js';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}
export interface FetchReply {
  readonly status: number;
  readonly ok: boolean;
  text(): Promise<string>;
  /** Read for the `ETag`, when the server sends one. */
  readonly headers?: { get(name: string): string | null };
}

/**
 * A save the store will refuse again however often it is tried, because of what the
 * document now holds. The facade stops taking edits, as after a conflict.
 */
export class BackendRefusedError extends Error {
  readonly code = 'refused';
  constructor(message: string) {
    super(message);
    this.name = 'BackendRefusedError';
  }
}

/** Someone else changed the document since it was read: load it again before saving. */
export class BackendConflictError extends Error {
  readonly code = 'conflict';
  constructor(message: string) {
    super(message);
    this.name = 'BackendConflictError';
  }
}
export type FetchLike = (url: string, init: { method: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<FetchReply>;

/** The part of `node:fs/promises` the `fs` backend uses (pass `fs.promises`, or a fake in a test). */
export interface FsLike {
  readFile(path: string, encoding: 'utf8'): Promise<string>;
  writeFile(path: string, data: string, encoding: 'utf8'): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /** Optional: removes the temp file of a write that failed (`fs.promises` has it). */
  unlink?(path: string): Promise<void>;
  /** Optional: a folder's one real name, so two spellings of one folder are seen as one (`fs.promises` has it). */
  realpath?(path: string): Promise<string>;
}

/** What a backend may use of the world it runs in. */
export interface BackendEnv {
  readonly storage?: StorageLike;
  readonly fetch?: FetchLike;
  /** A file system (Node): `import { promises } from 'node:fs'`. */
  readonly fs?: FsLike;
  /**
   * Live options by backend name: what is not data (a configured `S3Client`, a callback), e.g.
   * `{ s3: { client } }`. Supplied in code, never in a backend's options, so never in the exported
   * code, a share link or a log (ADR 0003 §3).
   */
  readonly live?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

/** One JSON document, loaded and saved. `load` is `undefined` when nothing is stored yet. */
export interface DocumentStore {
  load(): Promise<unknown | undefined>;
  save(document: unknown): Promise<void>;
  /**
   * How a stale writer is caught: `atomic` (the medium checks and writes in one step: an ETag, a
   * conditional update), `between-saves` (a change made since the last read is refused, two writers
   * racing inside one save are not). Absent: not said.
   */
  readonly conflicts?: 'atomic' | 'between-saves';
  /**
   * What the store knows about its document's layout, as params of the codec that reads it (the
   * `folder` backend's file template). The store's own layout wins over the caller's params.
   */
  readonly codecParams?: Readonly<Record<string, unknown>>;
  /** `false`: a stored document the caller cannot use is never saved over (many files, not one document). */
  readonly replaceable?: boolean;
  /**
   * The files it reads and writes: a content store that could write one of them is refused beside it.
   * Absent: not said.
   */
  readonly files?: readonly StoreFile[];
  /** `true`: a save that would remove something stored is refused, so the view does not offer to. */
  readonly refusesRemovals?: boolean;
}

export type Runtime = 'browser' | 'node' | 'any';

/** One option of a backend, as a form would show it. */
export interface OptionField {
  readonly name: string;
  readonly label: string;
  /** `json`: any other value (a list, an object), typed as JSON. */
  readonly type: 'string' | 'number' | 'boolean' | 'headers' | 'json';
  readonly required?: boolean;
  /** One sentence for a form's hint. */
  readonly description?: string;
  /** A credential: masked in forms, never in exported code, links or logs. */
  readonly secret?: boolean;
}

/**
 * A backend described as data. `S` is what it makes: a {@link DocumentStore} (the default), or a
 * {@link ContentStore} for a content backend (`ContentBackendDescriptor`).
 */
export interface BackendDescriptor<O = Record<string, unknown>, S = DocumentStore> {
  readonly name: string;
  readonly label: string;
  readonly runtimes: readonly Runtime[];
  readonly fields: readonly OptionField[];
  /** Whether the environment can run it. */
  supports(env: BackendEnv): boolean;
  /** Validate options (throw an Error that names every problem). */
  parse(options: unknown): O;
  create(options: O, env: BackendEnv): Promise<S>;
}

const problems = (error: z.ZodError): string => error.issues.map((i) => `${i.path.length ? `${i.path.join('.')}: ` : ''}${i.message}`).join('; ');
const parseWith = <S extends z.ZodType>(schema: S, options: unknown, name: string): z.infer<S> => {
  const r = schema.safeParse(options ?? {});
  if (!r.success) throw new Error(`${name}: ${problems(r.error)}`);
  return r.data;
};

const inMemory: BackendDescriptor<Record<string, never>> = {
  name: 'inMemory',
  label: 'In memory (lost on reload)',
  runtimes: ['any'],
  fields: [],
  supports: () => true,
  parse: (o) => parseWith(z.strictObject({}), o, 'inMemory') as Record<string, never>,
  create: async () => {
    let doc: unknown; // nobody else can reach it: there is no stale writer to catch
    return {
      load: async () => (doc === undefined ? undefined : structuredClone(doc)),
      save: async (d) => {
        doc = structuredClone(d);
      },
    };
  },
};

const localStorageOptions = z.strictObject({ storageKey: z.string().min(1).max(200) });
const localStorageBackend: BackendDescriptor<z.infer<typeof localStorageOptions>> = {
  name: 'localStorage',
  label: 'Browser storage (localStorage)',
  runtimes: ['browser'],
  fields: [{ name: 'storageKey', label: 'Key', type: 'string', required: true }],
  supports: (env) => env.storage !== undefined,
  parse: (o) => parseWith(localStorageOptions, o, 'localStorage'),
  create: async ({ storageKey }, env) => {
    const storage = env.storage;
    if (!storage) throw new Error('the localStorage backend is not available here (no storage)');
    // the raw text we last read or wrote: a write is refused if the stored text is no longer that
    let known: string | null | undefined;
    return {
      conflicts: 'between-saves',
      load: async () => {
        const raw = storage.getItem(storageKey);
        known = raw;
        if (raw === null) return undefined;
        try {
          return JSON.parse(raw) as unknown;
        } catch {
          throw new Error(`the stored document under ${JSON.stringify(storageKey)} is not JSON`);
        }
      },
      save: async (d) => {
        const text = JSON.stringify(d);
        try {
          if (known !== undefined && storage.getItem(storageKey) !== known) {
            throw new BackendConflictError(`the document under ${JSON.stringify(storageKey)} changed elsewhere since it was read: load it again before saving`);
          }
          storage.setItem(storageKey, text);
          known = text;
        } catch (error) {
          if (error instanceof BackendConflictError) throw error;
          throw new Error(`localStorage backend: ${error instanceof Error ? error.message : String(error)}`);
        }
      },
    };
  },
};

const fsOptions = z.strictObject({
  path: z.string().min(1).max(4096).refine((p) => !p.includes('\0'), 'path must not contain a NUL character'),
});
const fsBackend: BackendDescriptor<z.infer<typeof fsOptions>> = {
  name: 'fs',
  label: 'A file (Node; one JSON document; changes made between saves are detected, concurrent writers are not)',
  runtimes: ['node'],
  fields: [{ name: 'path', label: 'File path', type: 'string', required: true }],
  supports: (env) => env.fs !== undefined,
  parse: (o) => parseWith(fsOptions, o, 'fs'),
  create: async ({ path }, env) => {
    const fs = env.fs;
    if (!fs) throw new Error('the fs backend is not available here (no file system)');
    const read = async (): Promise<string | null> => {
      try {
        return await fs.readFile(path, 'utf8');
      } catch (error) {
        if ((error as { code?: string } | null)?.code === 'ENOENT') return null;
        throw new Error(`fs backend: cannot read ${JSON.stringify(path)}: ${error instanceof Error ? error.message : String(error)}`);
      }
    };
    // the text we last read or wrote: a write is refused if the file is no longer that (null: it was absent)
    let known: string | null | undefined;
    let counter = 0;
    const cut = path.lastIndexOf('/');
    const files = [{ path: await placed(fs.realpath && ((p) => fs.realpath!(p)), cut < 0 ? '.' : path.slice(0, cut), path.slice(cut + 1)) }];
    return {
      conflicts: 'between-saves',
      files,
      load: async () => {
        const raw = await read();
        known = raw;
        if (raw === null) return undefined;
        try {
          return JSON.parse(raw) as unknown;
        } catch {
          throw new Error(`fs backend: ${JSON.stringify(path)} is not JSON`);
        }
      },
      save: async (d) => {
        const text = JSON.stringify(d);
        if (known !== undefined && (await read()) !== known) {
          throw new BackendConflictError(`the file ${JSON.stringify(path)} changed elsewhere since it was read: load it again before saving`);
        }
        // Write beside, then rename: a process that dies mid-write leaves the old document, not half
        // of the new one (nothing is fsync'd, so power loss is not covered). The rename replaces the
        // file: a symlink at `path` is replaced by a regular file, and its mode is the default's.
        // The path is the caller's: pass only a trusted one.
        const temp = `${path}.${uniqueSuffix()}-${++counter}.tmp`;
        try {
          await fs.writeFile(temp, text, 'utf8');
          await fs.rename(temp, path);
        } catch (error) {
          await fs.unlink?.(temp).catch(() => {}); // best effort: no stray temp file
          throw new Error(`fs backend: cannot write ${JSON.stringify(path)}: ${error instanceof Error ? error.message : String(error)}`);
        }
        known = text;
      },
    };
  },
};
/** A suffix to keep two writers' temp files apart; no `process` global is assumed (a page has none). */
function uniqueSuffix(): string {
  return Math.random().toString(36).slice(2, 10);
}

const SECRET_QUERY_KEY = /(token|secret|sig|signature|key|password|passwd|auth|credential)/i;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const httpOptions = z
  .strictObject({
    url: z.string().superRefine((u, ctx) => {
      let url: URL;
      try {
        url = new URL(u);
      } catch {
        ctx.addIssue({ code: 'custom', message: 'url must be an absolute http or https address' });
        return;
      }
      if (!['http:', 'https:'].includes(url.protocol)) ctx.addIssue({ code: 'custom', message: 'url must be an absolute http or https address' });
      if (url.username || url.password) ctx.addIssue({ code: 'custom', message: 'put credentials in headers, not in the url' });
      for (const k of url.searchParams.keys()) if (SECRET_QUERY_KEY.test(k)) ctx.addIssue({ code: 'custom', message: 'put credentials in headers, not in the url query' });
    }),
    headers: z.record(z.string(), z.string()).optional(),
    maxBytes: z.number().int().positive().max(64_000_000).optional(),
    timeoutMs: z.number().int().positive().max(120_000).optional(),
    allowInsecure: z.boolean().optional(),
  })
  .superRefine((o, ctx) => {
    let url: URL | undefined;
    try {
      url = new URL(o.url);
    } catch {
      return;
    }
    if (url.protocol === 'http:' && !LOOPBACK.has(url.hostname) && !o.allowInsecure && o.headers && Object.keys(o.headers).length) {
      ctx.addIssue({ code: 'custom', path: ['url'], message: 'headers (credentials) are only sent over https; use https, the local machine, or allowInsecure' });
    }
  });
const byteLength = (text: string): number => new TextEncoder().encode(text).length;
const httpBackend: BackendDescriptor<z.infer<typeof httpOptions>> = {
  name: 'http',
  label: 'Web address (GET and PUT one JSON document)',
  runtimes: ['any'],
  fields: [
    { name: 'url', label: 'Address', type: 'string', required: true, secret: true },
    { name: 'headers', label: 'Headers (credentials go here)', type: 'headers', secret: true },
    { name: 'maxBytes', label: 'Largest document, in bytes', type: 'number' },
    { name: 'timeoutMs', label: 'Timeout, in milliseconds', type: 'number' },
  ],
  supports: (env) => env.fetch !== undefined,
  parse: (o) => parseWith(httpOptions, o, 'http'),
  create: async (options, env) => {
    const doFetch = env.fetch;
    if (!doFetch) throw new Error('the http backend is not available here (no fetch)');
    const parsed = new URL(options.url);
    const where = `${parsed.origin}${parsed.pathname}`; // never the query string or credentials
    const maxBytes = options.maxBytes ?? 8_000_000;
    const timeoutMs = options.timeoutMs ?? 15_000;
    // what must never appear in a message: the address as given, its query, every header value
    const secrets = [options.url, parsed.search, ...Object.values(options.headers ?? {})].filter((x) => x.length > 2).sort((a, b) => b.length - a.length);
    const scrub = (text: string): string => secrets.reduce((t, x) => t.split(x).join('[redacted]'), text);
    let etag: string | undefined;
    // A server must allow the `If-Match` and `If-None-Match` request headers (CORS) and, for the ETag to be
    // read from a page, expose `ETag`; one that rejects an unknown precondition (501, 400) refuses the first save.
    let absent = false; // the last GET said 404: a PUT must create, not replace what someone made since
    /** One request, the body read inside the same time limit. */
    const request = async (method: string, body?: string): Promise<{ reply: FetchReply; text?: string }> => {
      const controller = typeof AbortController === 'function' ? new AbortController() : undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller?.abort();
          reject(new Error(`timed out after ${timeoutMs} ms`));
        }, timeoutMs);
      });
      const work = (async () => {
        const reply = await doFetch(options.url, {
          method,
          headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(options.headers ?? {}), ...(method === 'PUT' && etag ? { 'If-Match': etag } : method === 'PUT' && absent ? { 'If-None-Match': '*' } : {}) },
          ...(body !== undefined ? { body } : {}),
          ...(controller ? { signal: controller.signal } : {}),
        });
        return method === 'GET' && reply.ok ? { reply, text: await reply.text() } : { reply };
      })();
      work.catch(() => {}); // a late failure after the time limit is not unhandled
      try {
        return await Promise.race([work, limit]);
      } catch (error) {
        throw new Error(scrub(`http backend: ${method} ${where} failed: ${error instanceof Error ? error.message : String(error)}`));
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    return {
      conflicts: 'atomic', // the server checks If-Match / If-None-Match
      load: async () => {
        const { reply, text } = await request('GET');
        if (reply.status === 404) {
          etag = undefined;
          absent = true;
          return undefined;
        }
        if (!reply.ok) throw new Error(`http backend: GET ${where} answered ${reply.status}`);
        etag = reply.headers?.get('etag') ?? undefined;
        absent = false;
        if (byteLength(text ?? '') > maxBytes) throw new Error(`http backend: the document is larger than ${maxBytes} bytes`);
        try {
          return JSON.parse(text ?? '') as unknown;
        } catch {
          throw new Error(`http backend: the answer of ${where} is not JSON`);
        }
      },
      save: async (d) => {
        const body = JSON.stringify(d);
        if (byteLength(body) > maxBytes) throw new Error(`http backend: the document is larger than ${maxBytes} bytes`);
        const { reply } = await request('PUT', body);
        if (reply.status === 412 || reply.status === 409) throw new BackendConflictError(`the document at ${where} changed elsewhere since it was read: load it again before saving`);
        if (!reply.ok) throw new Error(`http backend: PUT ${where} answered ${reply.status}`);
        etag = reply.headers?.get('etag') ?? undefined;
        absent = false;
      },
    };
  },
};

/** A catalog holding `inMemory`, `localStorage`, `http`, `fs` and `folder`. */
export function defaultBackends(): Registry<BackendDescriptor<any>> {
  const catalog = createRegistry<BackendDescriptor<any>>((d) => d.name, { kind: 'backend' });
  for (const d of [inMemory, localStorageBackend, httpBackend, fsBackend, folderBackend]) catalog.register(d);
  return catalog;
}

/** The descriptors the environment can run, optionally only those for one runtime. */
export function listBackends<S = DocumentStore>(catalog: Registry<BackendDescriptor<any, S>>, env: BackendEnv, { runtime }: { readonly runtime?: 'browser' | 'node' } = {}): BackendDescriptor<any, S>[] {
  return catalog.list().filter((d) => d.supports(env) && (!runtime || d.runtimes.includes('any') || d.runtimes.includes(runtime)));
}

/** The store of the named backend (a document store, or a content store from a content catalog), options validated. */
export async function createBackend<S = DocumentStore>(catalog: Registry<BackendDescriptor<any, S>>, name: string, options: unknown, env: BackendEnv): Promise<S> {
  const d = catalog.get(name);
  if (!d) throw new Error(`unknown backend '${name}'; the backends are: ${catalog.list().map((x) => x.name).join(', ')}`);
  if (!d.supports(env)) throw new Error(`the backend '${name}' (${d.label}) is not available in this environment`);
  return d.create(d.parse(options), env);
}
