/**
 * `polytag/providers` — zodal's record providers as polytag backends (i2mint/polytag#2, ADR 0003).
 *
 * - {@link fromProviderDescriptor}: a zodal `ProviderDescriptor` (a factory of a record
 *   `DataProvider`: in memory, S3, Supabase...) as a document backend. The collection's one
 *   document is kept in one record (`documentId`, default `polytag`), field `document`.
 * - {@link documentStoreOver}: the same over a provider you already made.
 * - {@link contentFromProviderDescriptor}: a zodal descriptor whose provider has content methods
 *   (a blob store) as a content backend.
 *
 * The descriptor is the single source for its options: fields, which are secret, which are live.
 * Live options (a configured client, a function) are never options: they come from
 * `env.live[name]`, so they cannot reach exported code, a link or a log.
 *
 * Tag-agnostic: nothing here may import `@zodal/groups-*`. This is the one subpath that imports
 * `@zodal/store` at run time (an optional peer), so `polytag/backends` does not need it.
 */

import type { DataProvider } from '@zodal/store';
import { isWriteConflict } from '@zodal/store';
import { createFromDescriptor, currentRuntime, isProviderSupported, liveOptionPaths, secretOptionPaths, type ProviderDescriptor } from '@zodal/store/descriptor';
import type { ZodType } from 'zod';
import { BackendConflictError, type BackendDescriptor, type BackendEnv, type ContentBackendDescriptor, type ContentStore, type DocumentStore, type OptionField, type Runtime } from '../backends/index.js';

/** Where the document lives in the provider (adapter-time, not a form field). */
export interface DocumentPlacement {
  /** The id of the record holding the document. Default `polytag`. */
  readonly documentId?: string;
  /** The field of that record holding the document. Default `document`. */
  readonly field?: string;
  /** The record's id field. Default `id` (for an adapted descriptor: its validated `idField` option, else `id`). */
  readonly idField?: string;
  /** The revision field used when the provider has no conditional writes (a random token, compared for equality). Default `rev`. */
  readonly revField?: string;
}

/** Options of {@link fromProviderDescriptor}. */
export interface FromDescriptorOptions extends DocumentPlacement {
  /** The catalog name. Default: the descriptor's. */
  readonly name?: string;
  /** The menu label. Default: the descriptor's. */
  readonly label?: string;
}

type Def = {
  type: string;
  innerType?: ZodType;
  in?: ZodType;
  shape?: Record<string, ZodType> | (() => Record<string, ZodType>);
  valueType?: ZodType;
  options?: readonly ZodType[];
  values?: readonly unknown[];
};
const defOf = (s: unknown): Def | undefined => (s as { _zod?: { def?: Def } } | undefined)?._zod?.def;
const WRAPPERS = new Set(['optional', 'nullable', 'default', 'prefault', 'catch', 'readonly', 'nonoptional']);
const MAY_BE_LEFT_OUT = new Set(['optional', 'default', 'prefault', 'catch']);
const metaOf = (s: unknown): { description?: string; title?: string } | undefined => {
  const m = (s as { meta?: () => unknown } | undefined)?.meta;
  return typeof m === 'function' ? (m.call(s) as { description?: string; title?: string } | undefined) : undefined;
};

/** The top-level shape of an options schema, or `undefined` when it is not an object. */
function shapeOf(schema: ZodType): Record<string, ZodType> | undefined {
  let s: unknown = schema;
  for (let d = 0; d < 16; d++) {
    const def = defOf(s);
    if (!def) return undefined;
    if (def.type === 'object') return typeof def.shape === 'function' ? def.shape() : def.shape;
    if (def.type === 'pipe' && def.in) s = def.in;
    else if (WRAPPERS.has(def.type) && def.innerType) s = def.innerType;
    else return undefined;
  }
  return undefined;
}

interface FieldShape {
  readonly type: OptionField['type'];
  readonly optional: boolean;
  readonly description?: string;
  readonly title?: string;
}

/** The form type of one option (what a person types: a pipe's input), whether it may be left out, and its first description. */
function describeField(schema: ZodType, depth = 0): FieldShape {
  let s: unknown = schema;
  let optional = false;
  let description: string | undefined;
  let title: string | undefined;
  const done = (type: OptionField['type']): FieldShape => ({ type, optional, ...(description ? { description } : {}), ...(title ? { title } : {}) });
  for (let d = 0; d < 16 && depth < 8; d++) {
    const def = defOf(s);
    if (!def) break;
    const meta = metaOf(s);
    description ??= meta?.description;
    title ??= meta?.title;
    if (WRAPPERS.has(def.type) && def.innerType) {
      if (MAY_BE_LEFT_OUT.has(def.type)) optional = true;
      s = def.innerType;
      continue;
    }
    if (def.type === 'pipe' && def.in) {
      s = def.in;
      continue;
    }
    if (def.type === 'union' && def.options) {
      const rest = def.options.filter((o) => !['undefined', 'void'].includes(defOf(o)?.type ?? ''));
      if (rest.length < def.options.length) optional = true;
      const kinds = rest.map((o) => describeField(o, depth + 1));
      if (kinds.some((k) => k.optional)) optional = true;
      const types = new Set(kinds.map((k) => k.type));
      return done(types.size === 1 ? [...types][0]! : 'json');
    }
    if (def.type === 'literal') {
      const kinds = new Set((def.values ?? []).map((v) => typeof v));
      return done(kinds.size === 1 && kinds.has('string') ? 'string' : kinds.size === 1 && kinds.has('number') ? 'number' : kinds.size === 1 && kinds.has('boolean') ? 'boolean' : 'json');
    }
    if (def.type === 'string' || def.type === 'enum' || def.type === 'template_literal') return done('string');
    if (def.type === 'number' || def.type === 'int' || def.type === 'bigint') return done('number');
    if (def.type === 'boolean') return done('boolean');
    if (def.type === 'record' && defOf(def.valueType)?.type === 'string') return done('headers');
    return done('json');
  }
  return done('json');
}

const humanize = (key: string): string => {
  const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};
const topKeys = (paths: readonly (readonly (string | number)[])[]): Set<string> => new Set(paths.filter((p) => p.length > 0).map((p) => String(p[0])));

/** The option fields of a descriptor, from its schema: live options left out, secret ones marked. */
export function optionFieldsOf(descriptor: ProviderDescriptor): OptionField[] {
  const shape = shapeOf(descriptor.options);
  if (!shape) return [];
  const secret = topKeys(secretOptionPaths(descriptor));
  const live = topKeys(liveOptionPaths(descriptor));
  return Object.entries(shape)
    .filter(([key]) => !live.has(key))
    .map(([key, s]) => {
      const { type, optional, description, title } = describeField(s);
      return { name: key, label: title ?? humanize(key), type, ...(optional ? {} : { required: true }), ...(secret.has(key) ? { secret: true } : {}), ...(description ? { description } : {}) };
    });
}

/**
 * An adapter: the shared part of the document and the content descriptors. Live options must be
 * top-level (a client beside the data options, as the zodal satellites declare it): a live option
 * inside another option (a composite's children) is refused here, at adapter time.
 */
function adapt<S>(descriptor: ProviderDescriptor, { name = descriptor.name, label = descriptor.label }: { name?: string; label?: string }, make: (provider: DataProvider<any>, validated: Readonly<Record<string, unknown>>) => S): BackendDescriptor<Record<string, unknown>, S> {
  const livePaths = liveOptionPaths(descriptor);
  const nested = livePaths.filter((p) => p.length !== 1);
  if (nested.length) {
    throw new Error(
      `'${name}' has live options inside other options (${nested.map((p) => p.join('.')).join(', ')}); only top-level live options (a client beside the data options) are supported: compose metadata and content with polytag's own 'bifurcated' backend instead`,
    );
  }
  const shape = shapeOf(descriptor.options);
  const live = topKeys(livePaths);
  const needs = [...live].filter((k) => shape?.[k] !== undefined && !describeField(shape[k]!).optional);
  const runtimes: Runtime[] = [descriptor.runtime];
  const liveOf = (env: BackendEnv): Readonly<Record<string, unknown>> => env.live?.[name] ?? {};
  return {
    name,
    label,
    runtimes,
    fields: optionFieldsOf(descriptor),
    supports: (env) => {
      if (descriptor.runtime !== 'any' && descriptor.runtime !== currentRuntime()) return false;
      const given = liveOf(env);
      return needs.every((k) => given[k] !== undefined);
    },
    parse: (options) => {
      const o = options ?? {};
      if (typeof o !== 'object' || Array.isArray(o)) throw new Error(`${name}: options must be an object`);
      const smuggled = Object.keys(o).filter((k) => live.has(k));
      if (smuggled.length) throw new Error(`${name}: ${smuggled.join(', ')} ${smuggled.length > 1 ? 'are live options' : 'is a live option'} (not data): pass it in code as env.live.${name}, never in the options`);
      if (!shape) return o as Record<string, unknown>; // not an object schema: createFromDescriptor validates it whole
      const unknown = Object.keys(o).filter((k) => !Object.hasOwn(shape, k));
      if (unknown.length) throw new Error(`${name}: unknown option${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')}; the options are: ${Object.keys(shape).filter((k) => !live.has(k)).join(', ') || 'none'}`);
      return o as Record<string, unknown>;
    },
    create: async (options, env) => {
      if (!(await isProviderSupported(descriptor))) throw new Error(`the backend '${name}' (${label}) is not available here`);
      const given = liveOf(env);
      const missing = needs.filter((k) => given[k] === undefined);
      if (missing.length) throw new Error(`the backend '${name}' needs ${missing.join(', ')} in code: pass env.live.${name}.${missing[0]}`);
      const merged = { ...options, ...Object.fromEntries(Object.entries(given).filter(([k]) => live.has(k))) };
      const provider = await createFromDescriptor(descriptor, merged); // validates (errors name no secret value)
      const parsed = descriptor.options.safeParse(merged); // the options as validated: with their defaults
      return make(provider, parsed.success && typeof parsed.data === 'object' && parsed.data !== null ? (parsed.data as Record<string, unknown>) : options);
    },
  };
}

/**
 * A zodal provider descriptor as a document backend: the collection's document is kept in one
 * record. Register it in a catalog: `catalog.register(fromProviderDescriptor(descriptor))`, and pass
 * live options (a client) as `env.live[name]`. The record's id field is `idField` when given, else
 * the validated options' `idField` (with its default), else `id`.
 */
export function fromProviderDescriptor(descriptor: ProviderDescriptor, options: FromDescriptorOptions = {}): BackendDescriptor<Record<string, unknown>> {
  const { name, label, idField, ...placement } = options;
  return adapt(descriptor, { ...(name ? { name } : {}), ...(label ? { label } : {}) }, (provider, o) =>
    documentStoreOver(provider, { ...placement, idField: idField ?? (typeof o.idField === 'string' && o.idField ? o.idField : 'id') }),
  );
}

/**
 * A zodal provider descriptor whose provider has content methods (a blob store) as a content
 * backend. A provider without `setContent` and `getContent` is refused when it is created.
 */
export function contentFromProviderDescriptor(descriptor: ProviderDescriptor, options: Pick<FromDescriptorOptions, 'name' | 'label'> = {}): ContentBackendDescriptor<Record<string, unknown>> {
  return adapt<ContentStore>(descriptor, options, (provider) => {
    if (typeof provider.setContent !== 'function' || typeof provider.getContent !== 'function') {
      throw new Error(`the provider of '${options.name ?? descriptor.name}' has no content methods (setContent, getContent): it is not a content store`);
    }
    return provider as ContentStore;
  });
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** JSON with object keys sorted: a document read back from a store that reorders keys (Postgres `jsonb`) still compares equal. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v));
}

/** A revision token nobody else will pick: compared for equality only, so a deleted and re-created record never matches an old one. */
function freshToken(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return typeof c?.randomUUID === 'function' ? c.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

/**
 * The document store over a record provider (ADR 0003 §1–2): the document is the field `field` of
 * the record `documentId`. A provider with conditional writes (`capabilities.versioned`) is written
 * at the version read, atomically; any other keeps a revision token in the record, checked again
 * before each write.
 *
 * "Nothing stored yet" is told from "the read failed" by asking `getList` for the id after a failed
 * read (zodal has no typed not-found error yet: i2mint/zodal#168): only an empty answer counts as
 * absent; a probe that fails, or a provider that ignores the filter, leaves the read's own failure
 * standing (so a store whose credentials cannot list cannot be opened for the first time).
 */
export function documentStoreOver(provider: DataProvider<any>, { documentId = 'polytag', field = 'document', idField = 'id', revField = 'rev' }: DocumentPlacement = {}): DocumentStore {
  const versioned = provider.getCapabilities?.().versioned === true && typeof provider.getVersioned === 'function' && typeof provider.updateIfVersion === 'function';
  const where = `the record ${JSON.stringify(documentId)}`;
  const conflict = () => new BackendConflictError(`${where} changed elsewhere since it was read: load it again before saving`);
  /** What was last read or written: the version (or revision token), `absent`, or `stale` (someone wrote in between: load first). */
  let known: { readonly version: string | number } | 'absent' | 'stale' | undefined;

  /** Is there a record with this id? Only an empty answer is "no"; anything else is "cannot tell". */
  const probe = async (): Promise<'absent' | 'present' | 'unknown'> => {
    try {
      const r = await provider.getList({ filter: { field: idField, operator: 'eq', value: documentId }, pagination: { page: 1, pageSize: 1 } });
      if (r.data.length === 0) return 'absent';
      return r.data.some((x) => (x as Record<string, unknown>)?.[idField] === documentId) ? 'present' : 'unknown';
    } catch {
      return 'unknown';
    }
  };
  const revOf = (item: Record<string, unknown>): string => JSON.stringify(item[revField] ?? null);
  /** The record and its version, or `undefined` when there is none. */
  const read = async (): Promise<{ item: Record<string, unknown>; version: string | number } | undefined> => {
    try {
      if (versioned) {
        const v = await provider.getVersioned!(documentId);
        return { item: v.item as Record<string, unknown>, version: v.version };
      }
      const item = (await provider.getOne(documentId)) as Record<string, unknown>;
      return { item, version: revOf(item) };
    } catch (error) {
      if ((await probe()) === 'absent') return undefined;
      throw new Error(`provider backend: cannot read ${where}: ${messageOf(error)}`);
    }
  };

  return {
    conflicts: versioned ? 'atomic' : 'between-saves',
    async load() {
      const got = await read();
      if (!got) {
        known = 'absent';
        return undefined;
      }
      known = { version: got.version };
      const doc = got.item[field];
      return doc === undefined ? undefined : structuredClone(doc);
    },
    async save(document) {
      const doc = structuredClone(document);
      if (known === 'stale') throw conflict();
      if (known === undefined) {
        // never read: write over whatever is there (as the other backends do), from its current version
        const got = await read();
        known = got ? { version: got.version } : 'absent';
      }
      if (known === 'absent') {
        const token = freshToken();
        try {
          await provider.create({ [idField]: documentId, [field]: doc, ...(versioned ? {} : { [revField]: token }) });
        } catch (error) {
          if ((await probe()) === 'present') throw conflict();
          throw new Error(`provider backend: cannot create ${where}: ${messageOf(error)}`);
        }
        if (!versioned) {
          known = { version: JSON.stringify(token) };
          return;
        }
        // the version the store gave it: read back, and trusted only if the record still holds what was written
        // (another writer may have loaded and saved in between: then the next save must conflict, not overwrite)
        try {
          const back = await provider.getVersioned!(documentId);
          known = canonical((back.item as Record<string, unknown>)[field]) === canonical(doc) ? { version: back.version } : 'stale';
        } catch {
          known = 'stale';
        }
        return;
      }
      const expected = known.version;
      if (versioned) {
        try {
          const next = await provider.updateIfVersion!(documentId, { [field]: doc }, expected);
          known = { version: next.version };
        } catch (error) {
          if (isWriteConflict(error)) throw conflict();
          throw new Error(`provider backend: cannot write ${where}: ${messageOf(error)}`);
        }
        return;
      }
      const current = await read();
      if (!current || current.version !== expected) throw conflict();
      const token = freshToken();
      try {
        await provider.update(documentId, { [field]: doc, [revField]: token });
      } catch (error) {
        throw new Error(`provider backend: cannot write ${where}: ${messageOf(error)}`);
      }
      known = { version: JSON.stringify(token) };
    },
  };
}
