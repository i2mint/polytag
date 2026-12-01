import { describe, expect, it } from 'vitest';
import { createBackend, defaultBackends, listBackends, type BackendEnv } from '../src/backends/index.js';

/** A Storage that is a Map. */
const fakeStorage = (initial: Record<string, string> = {}) => {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
};
const reply = (status: number, body = '') => ({ status, ok: status >= 200 && status < 300, text: async () => body });

describe('the default backends: a document store each', () => {
  it('lists what the environment supports, with option fields and which are secret', () => {
    const catalog = defaultBackends();
    const none = listBackends(catalog, {}).map((d) => d.name);
    expect(none).toEqual(['inMemory']);
    const browser = listBackends(catalog, { storage: fakeStorage(), fetch: async () => reply(200) as never }).map((d) => d.name);
    expect(browser).toEqual(['inMemory', 'localStorage', 'http']);
    const http = listBackends(catalog, { fetch: async () => reply(200) as never }).find((d) => d.name === 'http')!;
    expect(http.fields.find((f) => f.name === 'headers')).toMatchObject({ secret: true });
    expect(http.fields.find((f) => f.name === 'url')).toMatchObject({ required: true });
    expect(listBackends(catalog, {}, { runtime: 'node' }).map((d) => d.name)).toEqual(['inMemory']);
  });

  it('an unknown backend names the known ones; options are validated and every problem is named', async () => {
    const catalog = defaultBackends();
    await expect(createBackend(catalog, 'nope', {}, {})).rejects.toThrow(/inMemory/);
    await expect(createBackend(catalog, 'localStorage', {}, { storage: fakeStorage() })).rejects.toThrow(/storageKey/);
    await expect(createBackend(catalog, 'localStorage', { storageKey: 'k', extra: 1 }, { storage: fakeStorage() })).rejects.toThrow(/extra/);
    await expect(createBackend(catalog, 'localStorage', { storageKey: 'k' }, {})).rejects.toThrow(/localStorage/);
    await expect(createBackend(catalog, 'http', { url: 'javascript:alert(1)' }, { fetch: async () => reply(200) as never })).rejects.toThrow(/url/);
  });

  it('inMemory keeps the last document; a copy goes in and out', async () => {
    const store = await createBackend(defaultBackends(), 'inMemory', {}, {});
    expect(await store.load()).toBeUndefined();
    const doc = { a: [1] };
    await store.save(doc);
    doc.a.push(2);
    expect(await store.load()).toEqual({ a: [1] });
  });

  it('localStorage saves JSON under its key, loads it, and says what is wrong with a damaged entry or a full disk', async () => {
    const storage = fakeStorage();
    const store = await createBackend(defaultBackends(), 'localStorage', { storageKey: 'notes' }, { storage });
    expect(await store.load()).toBeUndefined();
    await store.save({ records: [] });
    expect(storage.map.get('notes')).toBe('{"records":[]}');
    expect(await store.load()).toEqual({ records: [] });
    storage.map.set('notes', '{broken');
    await expect(store.load()).rejects.toThrow(/notes/);
    const full = { ...fakeStorage(), setItem: () => { throw new Error('QuotaExceededError'); } };
    const s2 = await createBackend(defaultBackends(), 'localStorage', { storageKey: 'k' }, { storage: full });
    await expect(s2.save({})).rejects.toThrow(/QuotaExceededError/);
  });

  it('http GETs and PUTs the document with the headers given, treats 404 as nothing yet, and refuses what is not JSON', async () => {
    const calls: { url: string; init: Record<string, unknown> }[] = [];
    let body = '';
    let status = 404;
    const fetch = (async (url: string, init: Record<string, unknown>) => {
      calls.push({ url, init });
      if (init.method === 'PUT') {
        body = String(init.body);
        return reply(204);
      }
      return reply(status, body);
    }) as never;
    const store = await createBackend(defaultBackends(), 'http', { url: 'https://example.org/doc', headers: { Authorization: 'Bearer s3cr3t' } }, { fetch });
    expect(await store.load()).toBeUndefined();
    await store.save({ x: 1 });
    expect(calls[1]!.init.method).toBe('PUT');
    expect((calls[1]!.init.headers as Record<string, string>).Authorization).toBe('Bearer s3cr3t');
    status = 200;
    expect(await store.load()).toEqual({ x: 1 });
    body = '<html>';
    await expect(store.load()).rejects.toThrow(/not JSON/);
    status = 500;
    await expect(store.load()).rejects.toThrow(/500/);
    await expect(createBackend(defaultBackends(), 'http', { url: 'https://example.org/doc', maxBytes: 5 }, { fetch: (async () => reply(200, '{"too":"long"}')) as never }).then((s) => s.load())).rejects.toThrow(/larger than/);
  });

  it('an error never carries a secret header value', async () => {
    const fetch = (async () => { throw new Error('network down'); }) as never;
    const store = await createBackend(defaultBackends(), 'http', { url: 'https://example.org/doc', headers: { Authorization: 'Bearer s3cr3t' } }, { fetch });
    const error = await store.load().catch((e: Error) => e);
    expect(String((error as Error).message)).toMatch(/network down/);
    expect(String((error as Error).message)).not.toContain('s3cr3t');
  });

  it('a catalog can be extended with a backend of your own', async () => {
    const catalog = defaultBackends();
    catalog.register({
      name: 'mine',
      label: 'Mine',
      runtimes: ['any'],
      fields: [],
      supports: () => true,
      parse: (o) => o,
      create: async () => ({ load: async () => ({ mine: true }), save: async () => {} }),
    });
    expect(await (await createBackend(catalog, 'mine', {}, {})).load()).toEqual({ mine: true });
  });
});
