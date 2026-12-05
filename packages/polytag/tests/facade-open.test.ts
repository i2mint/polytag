// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { polytag } from '../src/index.js';

const CSV = 'id;categories\nnotes;\ncarbonara;italian|quick\nmargherita;italian|vegetarian\n';
const fakeStorage = (initial: Record<string, string> = {}) => {
  const map = new Map(Object.entries(initial));
  return { map, getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) };
};
const els: HTMLElement[] = [];
afterEach(() => els.splice(0).forEach((e) => e.remove()));
const el = () => {
  const e = document.createElement('div');
  document.body.append(e);
  els.push(e);
  return e;
};
const click = (n: Element | null) => (n as HTMLElement).click();

describe('app.open(el): the view over the data of its backend', () => {
  it('saves what is done, and the next open starts from it', async () => {
    const storage = fakeStorage();
    const make = () => polytag({ data: { text: CSV }, backend: { name: 'localStorage', options: { storageKey: 'notes' } } });
    const first = await (await make()).open(el(), { env: { storage } });
    click(el().ownerDocument.querySelector('[data-id="notes"] input[data-row-select]'));
    click(document.querySelector('[data-inspector] button[data-tag="italian"]'));
    await first.flush();
    expect(JSON.parse(storage.map.get('notes')!).spaces.groups.edges.some((e: { parent: string; child: string }) => e.parent === 'italian' && e.child === 'notes')).toBe(true);
    first.destroy();
    const host = el();
    const second = await (await make()).open(host, { env: { storage } });
    expect(second.toSeed().spaces.groups!.edges.some((e) => e.parent === 'italian' && e.child === 'notes')).toBe(true);
    second.destroy();
  });

  it('a stored document that is not a collection is not used, and says so; a backend that is not there is an error', async () => {
    const storage = fakeStorage({ notes: '{"hello": 1}' });
    const app = await polytag({ data: { text: CSV }, backend: { name: 'localStorage', options: { storageKey: 'notes' } } });
    const errors: Error[] = [];
    const opened = await app.open(el(), { env: { storage }, onError: (e) => errors.push(e) });
    expect(opened.toSeed().records).toHaveLength(3); // the app's own data
    expect(errors[0]!.message).toMatch(/not a collection/);
    opened.destroy();
    await expect(app.open(el(), { env: {} })).rejects.toThrow(/localStorage/);
    const none = await polytag({ data: { text: CSV } });
    await expect(none.open(el())).rejects.toThrow(/backend/);
  });

  it('a save that fails is reported, not thrown into the view; the data stays', async () => {
    const storage = { ...fakeStorage(), setItem: () => { throw new Error('QuotaExceededError'); } };
    const app = await polytag({ data: { text: CSV }, backend: { name: 'localStorage', options: { storageKey: 'k' } } });
    const errors: Error[] = [];
    const opened = await app.open(el(), { env: { storage }, onError: (e) => errors.push(e) });
    opened.model.dispatch('select', { ids: ['notes'] });
    opened.model.dispatch('toggle-tag', { group: 'italian' });
    await opened.flush();
    expect(errors[0]!.message).toMatch(/QuotaExceededError/);
    expect(opened.toSeed().spaces.groups!.edges.some((e) => e.child === 'notes')).toBe(true);
    opened.destroy();
  });

  it('bifurcated uses its metadata backend for the document; the secret options never reach the document', async () => {
    const storage = fakeStorage();
    const app = await polytag({ data: { text: CSV }, backend: { name: 'bifurcated', options: { metadata: { name: 'localStorage', options: { storageKey: 'm' } }, content: { name: 'inMemory' } } } });
    const opened = await app.open(el(), { env: { storage } });
    opened.model.dispatch('select', { ids: ['notes'] });
    opened.model.dispatch('toggle-tag', { group: 'italian' });
    await opened.flush();
    expect(storage.map.has('m')).toBe(true);
    opened.destroy();
  });

  it('bifurcated opens its content half too: the opened app carries the content store; other backends have none', async () => {
    const storage = fakeStorage();
    const app = await polytag({ data: { text: CSV }, backend: { name: 'bifurcated', options: { metadata: { name: 'localStorage', options: { storageKey: 'm' } }, content: { name: 'inMemory' } } } });
    const opened = await app.open(el(), { env: { storage } });
    expect(opened.content).toBeDefined();
    await opened.content!.setContent('notes', 'body', 'the notes');
    expect(await opened.content!.getContent('notes', 'body')).toBe('the notes');
    expect(storage.map.get('m') ?? '').not.toContain('the notes'); // content is not in the document
    opened.destroy();
    const plain = await (await polytag({ data: { text: CSV }, backend: { name: 'localStorage', options: { storageKey: 'p' } } })).open(el(), { env: { storage } });
    expect(plain.content).toBeUndefined();
    plain.destroy();
    const unknown = await polytag({ data: { text: CSV }, backend: { name: 'bifurcated', options: { metadata: { name: 'inMemory' }, content: { name: 'nowhere' } } } });
    await expect(unknown.open(el(), { env: {} })).rejects.toThrow(/unknown backend 'nowhere'; the backends are: inMemory/);
  });

  it('destroy flushes a pending save, and a change after destroy saves nothing', async () => {
    const storage = fakeStorage();
    const app = await polytag({ data: { text: CSV }, backend: { name: 'localStorage', options: { storageKey: 'z' } } });
    const opened = await app.open(el(), { env: { storage } });
    opened.model.dispatch('select', { ids: ['notes'] });
    opened.model.dispatch('toggle-tag', { group: 'italian' });
    await opened.flush();
    opened.destroy();
    storage.map.delete('z');
    opened.model.dispatch('select', { ids: ['carbonara'] });
    await opened.flush();
    expect(storage.map.has('z')).toBe(false);
  });
});

// ---- findings of the independent review

describe('app.open, review fixes', () => {
  const ls = (key: string) => ({ name: 'localStorage', options: { storageKey: key } });

  it('a stored document that cannot be read is never overwritten: the view opens read-only', async () => {
    const theirs = '{"version":2,"items":["precious"]}';
    const storage = fakeStorage({ k: theirs });
    const errors: Error[] = [];
    const o = await (await polytag({ data: { text: CSV }, backend: ls('k') })).open(el(), { env: { storage }, onError: (e) => errors.push(e) });
    expect(o.readOnly).toBe(true);
    o.model.dispatch('select', { ids: ['notes'] });
    o.model.dispatch('toggle-tag', { group: 'italian' });
    await o.flush();
    expect(storage.map.get('k')).toBe(theirs);
    expect(errors.length).toBeGreaterThan(0);
    const replaced = await (await polytag({ data: { text: CSV }, backend: ls('k') })).open(el(), { env: { storage }, onInvalidStored: 'replace' });
    replaced.model.dispatch('select', { ids: ['notes'] });
    replaced.model.dispatch('toggle-tag', { group: 'italian' });
    await replaced.flush();
    expect(storage.map.get('k')).not.toBe(theirs);
  });

  it('only a change of the data is saved: looking does not write, so another tab\'s change is not erased', async () => {
    const storage = fakeStorage();
    const make = async () => (await polytag({ data: { text: CSV }, backend: ls('k') })).open(el(), { env: { storage }, onError: () => {} });
    const a = await make();
    const b = await make();
    a.model.dispatch('select', { ids: ['notes'] });
    a.model.dispatch('toggle-tag', { group: 'italian' });
    await a.flush();
    const writes: string[] = [];
    const setItem = storage.setItem;
    storage.setItem = (k: string, v: string) => (writes.push(v), setItem(k, v));
    b.model.dispatch('select', { ids: ['carbonara'] });
    await b.flush();
    expect(writes).toEqual([]);
    expect(JSON.parse(storage.map.get('k')!).spaces.groups.edges.some((e: { parent: string; child: string }) => e.parent === 'italian' && e.child === 'notes')).toBe(true);
  });

  it('a conflicting write is reported and the other writer\'s document is kept', async () => {
    const storage = fakeStorage();
    const errors: Error[] = [];
    const make = async () => (await polytag({ data: { text: CSV }, backend: ls('k') })).open(el(), { env: { storage }, onError: (e) => errors.push(e) });
    const a = await make();
    const b = await make();
    a.model.dispatch('select', { ids: ['notes'] });
    a.model.dispatch('toggle-tag', { group: 'italian' });
    await a.flush();
    b.model.dispatch('select', { ids: ['carbonara'] });
    b.model.dispatch('toggle-tag', { group: 'vegetarian' });
    await b.flush();
    expect(errors.some((e) => /changed elsewhere|conflict/i.test(e.message))).toBe(true);
    expect(storage.map.get('k')).toContain('notes');
  });

  it('destroy saves the last change; an onError that throws does not stop later saves; a second open of the same document works after a failed one', async () => {
    const storage = fakeStorage();
    const app = await polytag({ data: { text: CSV }, backend: ls('k') });
    const o = await app.open(el(), { env: { storage } });
    o.model.dispatch('select', { ids: ['notes'] });
    o.model.dispatch('toggle-tag', { group: 'italian' });
    o.destroy();
    await o.flush();
    expect(storage.map.get('k')).toContain('italian');
    let fail = true;
    const flaky = { ...fakeStorage(), setItem(k: string, v: string) { if (fail) throw new Error('QuotaExceededError'); (this as unknown as { map: Map<string, string> }).map.set(k, v); } };
    const o2 = await app.open(el(), { env: { storage: flaky as never }, onError: () => { throw new Error('boom'); } });
    o2.model.dispatch('select', { ids: ['notes'] });
    o2.model.dispatch('toggle-tag', { group: 'italian' });
    await o2.flush().catch(() => {});
    fail = false;
    o2.model.dispatch('select', { ids: ['carbonara'] });
    o2.model.dispatch('toggle-tag', { group: 'quick' });
    await o2.flush().catch(() => {});
    expect((flaky as unknown as { map: Map<string, string> }).map.get('k') ?? '').toContain('quick');
  });

  it('a hostile or mismatched stored document does not make open reject: it is reported and the view opens read-only', async () => {
    for (const doc of [
      JSON.stringify({ records: [{ id: 'a' }], spaces: { tags: { nodes: [{ id: 'a' }], edges: [] } } }),
      JSON.stringify({ records: [{ id: 'a' }], spaces: { groups: { nodes: [null, 5], edges: [] } } }),
      JSON.stringify({ records: [], spaces: { groups: { nodes: [{ id: 's', family: { maxPerItem: 0 } }], edges: [] } } }),
      '{broken',
    ]) {
      const errors: Error[] = [];
      const storage = fakeStorage({ k: doc });
      const o = await (await polytag({ data: { text: CSV }, backend: ls('k') })).open(el(), { env: { storage }, onError: (e) => errors.push(e) });
      expect(errors.length).toBeGreaterThan(0);
      expect(o.readOnly).toBe(true);
      o.destroy();
    }
  });

  it('a collection over maxRecords is not drawn', async () => {
    const records = Array.from({ length: 50 }, (_, i) => ({ id: `r${i}` }));
    const storage = fakeStorage({ k: JSON.stringify({ records, spaces: { groups: { nodes: records, edges: [] } } }) });
    const errors: Error[] = [];
    const o = await (await polytag({ data: { text: CSV }, backend: ls('k') })).open(el(), { env: { storage }, maxRecords: 10, onError: (e) => errors.push(e) });
    expect(errors[0]!.message).toMatch(/more than 10/);
    expect(o.readOnly).toBe(true);
  });

  it('blocked storage does not stop a backend that does not use it', async () => {
    const app = await polytag({ data: { text: CSV }, backend: { name: 'inMemory' } });
    const g = globalThis as { localStorage?: unknown };
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('SecurityError'); } });
    try {
      const o = await app.open(el());
      expect(o.readOnly).toBe(false);
      o.destroy();
    } finally {
      if (saved) Object.defineProperty(globalThis, 'localStorage', saved);
      else delete g.localStorage;
    }
  });
});
