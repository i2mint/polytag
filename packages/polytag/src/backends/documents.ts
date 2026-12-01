/**
 * The default backends of the catalog (i2mint/polytag#2): where a collection's one JSON document
 * lives. A backend is a **document store** (`load` / `save`), so it does not know what a group is;
 * the facade keeps a collection seed in it. Entries: `inMemory`, `localStorage` (a `Storage`),
 * `http` (GET and PUT of one URL, with headers: secret). Each says which runtimes it works in, whether
 * the environment can run it (`supports`), and its option fields (for a form), marking the secret ones.
 *
 * The environment is passed in (`BackendEnv`: a `storage`, a `fetch`), never reached for as a global:
 * so the same code runs in a page, in Node and in a test. A catalog is extended by registering a
 * descriptor of your own.
 *
 * Tag-agnostic: nothing here may import `@zodal/groups-*`.
 */

import { z } from 'zod';
import { createRegistry, type Registry } from '../internal/registry.js';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}
export interface FetchReply {
  readonly status: number;
  readonly ok: boolean;
  text(): Promise<string>;
}
export type FetchLike = (url: string, init: { method: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<FetchReply>;

/** What a backend may use of the world it runs in. */
export interface BackendEnv {
  readonly storage?: StorageLike;
  readonly fetch?: FetchLike;
}

/** One JSON document, loaded and saved. `load` is `undefined` when nothing is stored yet. */
export interface DocumentStore {
  load(): Promise<unknown | undefined>;
  save(document: unknown): Promise<void>;
}

export type Runtime = 'browser' | 'node' | 'any';

/** One option of a backend, as a form would show it. */
export interface OptionField {
  readonly name: string;
  readonly label: string;
  readonly type: 'string' | 'number' | 'boolean' | 'headers';
  readonly required?: boolean;
  /** A credential: masked in forms, never in exported code, links or logs. */
  readonly secret?: boolean;
}

export interface BackendDescriptor<O = Record<string, unknown>> {
  readonly name: string;
  readonly label: string;
  readonly runtimes: readonly Runtime[];
  readonly fields: readonly OptionField[];
  /** Whether the environment can run it. */
  supports(env: BackendEnv): boolean;
  /** Validate options (throw an Error that names every problem). */
  parse(options: unknown): O;
  create(options: O, env: BackendEnv): Promise<DocumentStore>;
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
    let doc: unknown;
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
    return {
      load: async () => {
        const raw = storage.getItem(storageKey);
        if (raw === null) return undefined;
        try {
          return JSON.parse(raw) as unknown;
        } catch {
          throw new Error(`the stored document under ${JSON.stringify(storageKey)} is not JSON`);
        }
      },
      save: async (d) => {
        try {
          storage.setItem(storageKey, JSON.stringify(d));
        } catch (error) {
          throw new Error(`localStorage backend: ${error instanceof Error ? error.message : String(error)}`);
        }
      },
    };
  },
};

const httpOptions = z.strictObject({
  url: z.string().refine((u) => {
    try {
      return ['http:', 'https:'].includes(new URL(u).protocol);
    } catch {
      return false;
    }
  }, 'url must be an absolute http or https address'),
  headers: z.record(z.string(), z.string()).optional(),
  maxBytes: z.number().int().positive().max(64_000_000).optional(),
  timeoutMs: z.number().int().positive().max(120_000).optional(),
});
const httpBackend: BackendDescriptor<z.infer<typeof httpOptions>> = {
  name: 'http',
  label: 'Web address (GET and PUT one JSON document)',
  runtimes: ['any'],
  fields: [
    { name: 'url', label: 'Address', type: 'string', required: true },
    { name: 'headers', label: 'Headers (credentials go here)', type: 'headers', secret: true },
    { name: 'maxBytes', label: 'Largest document, in bytes', type: 'number' },
    { name: 'timeoutMs', label: 'Timeout, in milliseconds', type: 'number' },
  ],
  supports: (env) => env.fetch !== undefined,
  parse: (o) => parseWith(httpOptions, o, 'http'),
  create: async (options, env) => {
    const doFetch = env.fetch;
    if (!doFetch) throw new Error('the http backend is not available here (no fetch)');
    const where = (() => {
      const u = new URL(options.url);
      return `${u.origin}${u.pathname}`; // never the query string or credentials
    })();
    const maxBytes = options.maxBytes ?? 8_000_000;
    const timeoutMs = options.timeoutMs ?? 15_000;
    const call = async (method: string, body?: string): Promise<FetchReply> => {
      const controller = typeof AbortController === 'function' ? new AbortController() : undefined;
      const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : undefined;
      try {
        return await doFetch(options.url, {
          method,
          headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(options.headers ?? {}) },
          ...(body !== undefined ? { body } : {}),
          ...(controller ? { signal: controller.signal } : {}),
        });
      } catch (error) {
        throw new Error(`http backend: ${method} ${where} failed: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    return {
      load: async () => {
        const r = await call('GET');
        if (r.status === 404) return undefined;
        if (!r.ok) throw new Error(`http backend: GET ${where} answered ${r.status}`);
        const text = await r.text();
        if (text.length > maxBytes) throw new Error(`http backend: the document is larger than ${maxBytes} bytes`);
        try {
          return JSON.parse(text) as unknown;
        } catch {
          throw new Error(`http backend: the answer of ${where} is not JSON`);
        }
      },
      save: async (d) => {
        const body = JSON.stringify(d);
        if (body.length > maxBytes) throw new Error(`http backend: the document is larger than ${maxBytes} bytes`);
        const r = await call('PUT', body);
        if (!r.ok) throw new Error(`http backend: PUT ${where} answered ${r.status}`);
      },
    };
  },
};

/** A catalog holding `inMemory`, `localStorage` and `http`. */
export function defaultBackends(): Registry<BackendDescriptor<any>> {
  const catalog = createRegistry<BackendDescriptor<any>>((d) => d.name, { kind: 'backend' });
  for (const d of [inMemory, localStorageBackend, httpBackend]) catalog.register(d);
  return catalog;
}

/** The descriptors the environment can run, optionally only those for one runtime. */
export function listBackends(catalog: Registry<BackendDescriptor<any>>, env: BackendEnv, { runtime }: { readonly runtime?: 'browser' | 'node' } = {}): BackendDescriptor<any>[] {
  return catalog.list().filter((d) => d.supports(env) && (!runtime || d.runtimes.includes('any') || d.runtimes.includes(runtime)));
}

/** The document store of the named backend, options validated. */
export async function createBackend(catalog: Registry<BackendDescriptor<any>>, name: string, options: unknown, env: BackendEnv): Promise<DocumentStore> {
  const d = catalog.get(name);
  if (!d) throw new Error(`unknown backend '${name}'; the backends are: ${catalog.list().map((x) => x.name).join(', ')}`);
  if (!d.supports(env)) throw new Error(`the backend '${name}' (${d.label}) is not available in this environment`);
  return d.create(d.parse(options), env);
}
