import { describe, expect, it } from 'vitest';
import { BackendConflictError, createBackend, defaultBackends, listBackends, type BackendEnv } from '../src/backends/index.js';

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
    expect(listBackends(catalog, { fs: {} as never }, { runtime: 'node' }).map((d) => d.name)).toEqual(['inMemory', 'fs']);
    expect(listBackends(catalog, { fs: {} as never }, { runtime: 'browser' }).map((d) => d.name)).toEqual(['inMemory']);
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
    expect((calls[1]!.init.headers as Record<string, string>)['If-None-Match']).toBe('*'); // it was not there: create, never replace what someone made since
    status = 200;
    expect(await store.load()).toEqual({ x: 1 });
    await store.save({ x: 2 });
    expect((calls.at(-1)!.init.headers as Record<string, string>)['If-None-Match']).toBeUndefined(); // it exists now: no create precondition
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

// ---- findings of the independent review

describe('the backends, review fixes', () => {
  const hdr = (etag?: string) => ({ get: (n: string) => (n.toLowerCase() === 'etag' ? (etag ?? null) : null) });
  const reply2 = (status: number, body = '', etag?: string) => ({ status, ok: status >= 200 && status < 300, text: async () => body, headers: hdr(etag) });

  it('a url with credentials or a secret-looking query key is refused (credentials go in headers); plain http with headers is refused unless it is the local machine', async () => {
    const f = { fetch: (async () => reply(200)) as never };
    await expect(createBackend(defaultBackends(), 'http', { url: 'https://user:PW@h/x' }, f)).rejects.toThrow(/headers/);
    await expect(createBackend(defaultBackends(), 'http', { url: 'https://h/x?token=SECRET' }, f)).rejects.toThrow(/headers/);
    await expect(createBackend(defaultBackends(), 'http', { url: 'http://example.org/x', headers: { Authorization: 'x' } }, f)).rejects.toThrow(/https/);
    await expect(createBackend(defaultBackends(), 'http', { url: 'http://localhost:8080/x', headers: { Authorization: 'x' } }, f)).resolves.toBeDefined();
    await expect(createBackend(defaultBackends(), 'http', { url: 'http://example.org/x', headers: { Authorization: 'x' }, allowInsecure: true }, f)).resolves.toBeDefined();
  });

  it('what an underlying fetch error says is scrubbed of the url, the query and every header value', async () => {
    const fetch = (async (u: string, init: { headers?: Record<string, string> }) => {
      throw new Error(`GET ${u} failed with ${init.headers?.Authorization}`);
    }) as never;
    const store = await createBackend(defaultBackends(), 'http', { url: 'https://h/x?page=1', headers: { Authorization: 'Bearer SECRET' } }, { fetch });
    const message = String(((await store.load().catch((e) => e)) as Error).message);
    expect(message).not.toContain('SECRET');
    expect(message).not.toContain('page=1');
    expect(message).toMatch(/failed/);
  });

  it('the timeout covers reading the body; sizes are bytes, not characters; a save over the cap is refused', async () => {
    const hang = (async () => ({ status: 200, ok: true, text: () => new Promise<string>(() => {}) })) as never;
    const slow = await createBackend(defaultBackends(), 'http', { url: 'https://h/x', timeoutMs: 20 }, { fetch: hang });
    await expect(Promise.race([slow.load().catch((e: Error) => e.message), new Promise((r) => setTimeout(() => r('hung'), 400))])).resolves.toMatch(/timed out|timeout/i);
    const wide = '{"a":"ééééééééééééééééééé"}'; // 27 characters, more than 30 bytes
    const small = await createBackend(defaultBackends(), 'http', { url: 'https://h/x', maxBytes: 30 }, { fetch: (async () => reply(200, wide)) as never });
    await expect(small.load()).rejects.toThrow(/larger than/);
    await expect(small.save({ big: 'x'.repeat(100) })).rejects.toThrow(/larger than/);
  });

  it('http takes a 409 for a conflict too', async () => {
    const fetch = (async (_url: string, init: { method?: string }) => (init.method === 'PUT' ? { ok: false, status: 409, text: async () => '', headers: { get: () => null } } : { ok: false, status: 404, text: async () => '', headers: { get: () => null } })) as never;
    const store = await createBackend(defaultBackends(), 'http', { url: 'https://x.test/doc' }, { fetch });
    await store.load();
    await expect(store.save({})).rejects.toBeInstanceOf(BackendConflictError);
  });

  it('http keeps the ETag it read and sends it back as If-Match; a 412 is a conflict', async () => {
    let etag = '"v1"';
    const seen: (string | undefined)[] = [];
    const fetch = (async (_u: string, init: { method: string; headers?: Record<string, string> }) => {
      if (init.method === 'GET') return reply2(200, '{"n":1}', etag);
      seen.push(init.headers?.['If-Match']);
      return init.headers?.['If-Match'] === etag ? reply2(204, '', '"v2"') : reply2(412);
    }) as never;
    const store = await createBackend(defaultBackends(), 'http', { url: 'https://h/x' }, { fetch });
    await store.load();
    await store.save({ n: 2 });
    expect(seen).toEqual(['"v1"']);
    etag = '"other"';
    await expect(store.save({ n: 3 })).rejects.toMatchObject({ code: 'conflict' });
  });

  it('localStorage notices that the document changed elsewhere, and refuses to overwrite it', async () => {
    const storage = fakeStorage();
    const a = await createBackend(defaultBackends(), 'localStorage', { storageKey: 'k' }, { storage });
    const b = await createBackend(defaultBackends(), 'localStorage', { storageKey: 'k' }, { storage });
    await a.load();
    await b.load();
    await a.save({ n: 1 });
    await expect(b.save({ n: 2 })).rejects.toMatchObject({ code: 'conflict' });
    await b.load();
    await b.save({ n: 3 });
    expect(JSON.parse(storage.map.get('k')!)).toEqual({ n: 3 });
  });

  it('a descriptor can be marked sensitive on its url field', () => {
    const http = listBackends(defaultBackends(), { fetch: (async () => reply(200)) as never }).find((d) => d.name === 'http')!;
    expect(http.fields.find((f) => f.name === 'url')).toMatchObject({ secret: true });
  });
});
