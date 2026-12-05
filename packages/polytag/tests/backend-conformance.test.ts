// @vitest-environment jsdom
/**
 * The conformance script (i2mint/polytag#2 acceptance): the same collection goes through the same
 * steps against every backend of the default catalog, over a fake medium each: nothing stored yet,
 * save, load, a second reader, a writer holding a stale copy is refused, and the view over the
 * backend (`app.open`) files an item and the next open sees it. A backend added to the catalog
 * joins the table below.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BackendConflictError, createBackend, defaultBackends, type BackendEnv } from '../src/backends/index.js';
import { polytag } from '../src/index.js';
import { createInMemoryProvider, type DataProvider } from '@zodal/store';
import { defineProviderDescriptor } from '@zodal/store/descriptor';
import { z } from 'zod';
import { fromProviderDescriptor } from '../src/providers/index.js';

/** A record provider adapted through its descriptor, the records shared through a live `client` (ADR 0003). */
const recordsDescriptor = (name: string) =>
  defineProviderDescriptor({
    name,
    label: name,
    source: { module: 'test', export: name },
    runtime: 'any',
    options: z.object({ client: z.custom<DataProvider<any>>((v) => typeof (v as { getOne?: unknown } | null)?.getOne === 'function'), table: z.string() }),
    create: (o) => o.client,
  });
/** The same provider with its conditional writes hidden: the revision-field path. */
const unversioned = (p: DataProvider<any>): DataProvider<any> => {
  const { getVersioned: _g, updateIfVersion: _u, deleteIfVersion: _d, ...rest } = p;
  return { ...rest, getCapabilities: () => ({ ...p.getCapabilities!(), versioned: false }) };
};
/** The default catalog plus the two adapted providers. */
const catalogWithProviders = () => {
  const c = defaultBackends();
  c.register(fromProviderDescriptor(recordsDescriptor('records')));
  c.register(fromProviderDescriptor(recordsDescriptor('recordsUnversioned')));
  return c;
};

const CSV = 'id;categories\nnotes;\ncarbonara;italian|quick\nmargherita;italian|vegetarian\n';

const storageMedium = () => {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) };
};
const fsMedium = () => {
  const files = new Map<string, string>();
  const enoent = (p: string) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
  return {
    readFile: async (p: string) => {
      if (!files.has(p)) throw enoent(p);
      return files.get(p)!;
    },
    writeFile: async (p: string, d: string) => void files.set(p, d),
    rename: async (a: string, b: string) => {
      if (!files.has(a)) throw enoent(a);
      files.set(b, files.get(a)!);
      files.delete(a);
    },
    files,
  };
};
const httpMedium = () => {
  let body: string | undefined;
  let version = 0;
  const reply = (status: number, text = '') => ({ status, ok: status < 300, text: async () => text, headers: { get: (n: string) => (n.toLowerCase() === 'etag' ? `"${version}"` : null) } });
  return async (_url: string, init: { method: string; body?: string; headers?: Record<string, string> }) => {
    if (init.method === 'GET') return body === undefined ? reply(404) : reply(200, body);
    if (init.headers?.['If-None-Match'] === '*' && body !== undefined) return reply(412);
    if (init.headers?.['If-Match'] !== undefined && init.headers['If-Match'] !== `"${version}"`) return reply(412);
    body = init.body;
    version++;
    return reply(204);
  };
};

interface Medium {
  readonly name: string;
  readonly options: Record<string, unknown>;
  /** One environment per call, all over the same medium (so two readers see each other). `undefined`: the medium cannot be shared. */
  readonly env?: () => BackendEnv;
}
const media = (): Medium[] => {
  const storage = storageMedium();
  const fs = fsMedium();
  const fetch = httpMedium();
  const own: BackendEnv = {};
  const records = createInMemoryProvider([]);
  const plain = unversioned(createInMemoryProvider([]));
  return [
    { name: 'inMemory', options: {}, env: () => own },
    { name: 'localStorage', options: { storageKey: 'doc' }, env: () => ({ storage }) },
    { name: 'http', options: { url: 'https://example.org/doc' }, env: () => ({ fetch: fetch as never }) },
    { name: 'fs', options: { path: '/data/doc.json' }, env: () => ({ fs }) },
    { name: 'records', options: { table: 'docs' }, env: () => ({ live: { records: { client: records } } }) },
    { name: 'recordsUnversioned', options: { table: 'docs' }, env: () => ({ live: { recordsUnversioned: { client: plain } } }) },
  ];
};

const els: HTMLElement[] = [];
afterEach(() => els.splice(0).forEach((e) => e.remove()));
const el = () => {
  const e = document.createElement('div');
  document.body.append(e);
  els.push(e);
  return e;
};

describe.each(media().map((m) => m.name))('conformance: %s', (name) => {
  const shared = name !== 'inMemory'; // an in-memory store is its own medium
  let m: Medium;
  beforeEach(() => {
    m = media().find((x) => x.name === name)!; // a fresh medium for each case
  });
  const env = () => m.env!();
  const open = () => createBackend(catalogWithProviders(), name, m.options, env());

  it('has nothing stored yet, then keeps a document and gives a copy back', async () => {
    const store = await open();
    expect(await store.load()).toBeUndefined();
    const doc = { records: [{ id: 'a' }], spaces: {} };
    await store.save(doc);
    doc.records.push({ id: 'b' });
    expect(await store.load()).toEqual({ records: [{ id: 'a' }], spaces: {} });
  });

  it.runIf(shared)('a second reader sees the saved document, and a writer holding a stale copy is refused', async () => {
    const first = await open();
    await first.load();
    await first.save({ v: 1 });
    const second = await open();
    expect(await second.load()).toEqual({ v: 1 });
    await second.save({ v: 2 });
    await expect(first.save({ v: 3 })).rejects.toBeInstanceOf(BackendConflictError);
    expect(await (await open()).load()).toEqual({ v: 2 });
    await first.load();
    await first.save({ v: 3 }); // having read again it may write
  });

  it.runIf(shared)('two writers that both saw nothing: the second create is refused', async () => {
    const first = await open();
    const second = await open();
    await first.load();
    await second.load();
    await first.save({ v: 1 });
    await expect(second.save({ v: 2 })).rejects.toBeInstanceOf(BackendConflictError);
    expect(await (await open()).load()).toEqual({ v: 1 });
  });

  it('the view over the backend files an item, and the next open of the same data sees it', async () => {
    const make = () => polytag({ data: { text: CSV }, backend: { name, options: m.options } });
    const sharedEnv = env();
    const first = await (await make()).open(el(), { env: sharedEnv, catalog: catalogWithProviders() });
    first.model.dispatch('select', { ids: ['notes'] });
    first.model.dispatch('toggle-tag', { group: 'italian' });
    await first.flush();
    const filed = (seed: { spaces: Record<string, { edges: { parent: string; child: string }[] }> }) => seed.spaces.groups!.edges.some((e) => e.parent === 'italian' && e.child === 'notes');
    expect(filed(first.toSeed() as never)).toBe(true);
    first.destroy();
    if (!shared) return;
    const second = await (await make()).open(el(), { env: env(), catalog: catalogWithProviders() });
    expect(filed(second.toSeed() as never)).toBe(true);
    second.destroy();
  });
});

describe('the fs backend', () => {
  it('needs a file system and a path, writes beside and renames, and says what is wrong with a damaged file', async () => {
    const catalog = defaultBackends();
    await expect(createBackend(catalog, 'fs', { path: '/x' }, {})).rejects.toThrow(/not available/);
    await expect(createBackend(catalog, 'fs', {}, { fs: fsMedium() })).rejects.toThrow(/path/);
    await expect(createBackend(catalog, 'fs', { path: 'a\0b' }, { fs: fsMedium() })).rejects.toThrow(/NUL/);
    const fs = fsMedium();
    const store = await createBackend(catalog, 'fs', { path: '/d.json' }, { fs });
    await store.load();
    await store.save({ a: 1 });
    expect([...fs.files.keys()]).toEqual(['/d.json']); // no temp file left behind
    fs.files.set('/d.json', '{broken');
    await expect(store.load()).rejects.toThrow(/not JSON/);
    const broken = { ...fs, rename: async () => { throw new Error('EXDEV'); }, unlink: async (p: string) => void fs.files.delete(p) };
    const s2 = await createBackend(catalog, 'fs', { path: '/d.json' }, { fs: broken });
    fs.files.set('/d.json', '{"ok":1}');
    await s2.load();
    await expect(s2.save({ a: 2 })).rejects.toThrow(/EXDEV/);
    expect([...fs.files.keys()]).toEqual(['/d.json']); // the temp file of the failed write is gone
    expect(fs.files.get('/d.json')).toBe('{"ok":1}'); // and the old document is intact
    const failing = { ...fs, readFile: async () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); } };
    await expect((await createBackend(catalog, 'fs', { path: '/d.json' }, { fs: failing })).load()).rejects.toThrow(/EACCES/);
  });
});
