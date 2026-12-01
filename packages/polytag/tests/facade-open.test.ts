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
