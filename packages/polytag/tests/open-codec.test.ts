// @vitest-environment jsdom
/**
 * `app.open` over a layout (i2mint/polytag#57): an endpoint that serves annals' own `meta.json`
 * (an array of records with tags) instead of the app's seed document. `codec` reads it through
 * a grammar and writes it back through the same one, and refuses a save that would lose
 * something nobody agreed to lose.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { type CollectionSeed, polytag } from '../src/index.js';

const META = [
  { id: 'd1', tags: ['review', 'rust'], excerpt: 'First.' },
  { id: 'd2', tags: ['review'], excerpt: 'Second.' },
  { id: 'd3', tags: [], excerpt: 'Third.' },
];

const endpoint = (initial: unknown) => {
  let body: string | undefined = JSON.stringify(initial);
  let version = 1;
  const reply = (status: number, text = '') => ({ status, ok: status < 300, text: async () => text, headers: { get: (n: string) => (n.toLowerCase() === 'etag' ? `"${version}"` : null) } });
  const fetch = async (_url: string, init: { method: string; body?: string; headers?: Record<string, string> }) => {
    if (init.method === 'GET') return body === undefined ? reply(404) : reply(200, body);
    body = init.body;
    version++;
    return reply(204);
  };
  return { fetch: fetch as never, stored: () => JSON.parse(body!) };
};

const els: HTMLElement[] = [];
afterEach(() => els.splice(0).forEach((e) => e.remove()));
const el = () => {
  const e = document.createElement('div');
  document.body.append(e);
  els.push(e);
  return e;
};
const make = () =>
  polytag({
    data: { text: '[{"id":"seed","tags":["x"]}]', format: 'json', grammar: 'tags-array' },
    spaces: { groups: { profile: 'flatTags' } },
    backend: { name: 'http', options: { url: 'https://annals.example/meta.json' } },
    view: 'faceted',
  });
const codec = { grammar: 'tags-array' } as const;

describe('open over a layout', () => {
  it('shows the layout\'s own records and tags (not the app\'s seed), files an item, and writes the layout back with the other fields kept', async () => {
    const server = endpoint(META);
    const app = await make();
    const opened = await app.open(el(), { env: { fetch: server.fetch }, codec });
    expect(opened.readOnly).toBe(false);
    expect(opened.toSeed().records.map((r) => r.id)).toEqual(['d1', 'd2', 'd3']);
    expect(document.querySelector('[data-surface="facets"]')!.textContent).toContain('review (2)');
    opened.model.dispatch('select', { ids: ['d3'] });
    opened.model.dispatch('toggle-tag', { group: 'review' });
    await opened.flush();
    const doc = server.stored() as { id: string; tags: string[]; excerpt: string }[];
    expect(Array.isArray(doc)).toBe(true); // still the layout, not a seed document
    expect(doc.find((r) => r.id === 'd3')).toMatchObject({ tags: ['review'], excerpt: 'Third.' });
    expect(doc.find((r) => r.id === 'd1')).toMatchObject({ tags: ['review', 'rust'], excerpt: 'First.' });
    opened.destroy();
  });

  it('a stored document the grammar cannot read is reported and left alone', async () => {
    const server = endpoint('just text');
    const errors: Error[] = [];
    const opened = await (await make()).open(el(), { env: { fetch: server.fetch }, codec, onError: (e) => errors.push(e) });
    expect(opened.readOnly).toBe(true);
    expect(errors[0]!.message).toMatch(/not a collection this view can use/);
    await opened.flush();
    expect(server.stored()).toEqual('just text');
    opened.destroy();
  });

  it('a first save that would lose something (a group\'s label, which this layout cannot hold) is refused unless onLoss agrees', async () => {
    const seed: CollectionSeed = {
      records: [{ id: 'd1' }, { id: 'd2' }],
      spaces: { groups: { nodes: [{ id: 'review', label: 'Reviewed ones' }, { id: 'd1' }, { id: 'd2' }], edges: [{ id: 'e1', parent: 'review', child: 'd1', kind: 'contains' }] } },
    };
    const run = async (onLoss?: (loss: unknown) => boolean) => {
      const server = endpoint(undefined); // nothing stored yet: the app's own data is what gets written
      const errors: Error[] = [];
      const app = await polytag({ data: { seed }, spaces: { groups: { profile: 'flatTags' } }, backend: { name: 'http', options: { url: 'https://annals.example/meta.json' } }, view: 'faceted' });
      const opened = await app.open(el(), { env: { fetch: server.fetch }, codec, onError: (e) => errors.push(e), ...(onLoss ? { onLoss } : {}) });
      opened.model.dispatch('select', { ids: ['d2'] });
      opened.model.dispatch('toggle-tag', { group: 'review' });
      await opened.flush();
      opened.destroy();
      return { errors, body: (() => { try { return server.stored(); } catch { return undefined; } })() };
    };
    const refused = await run();
    expect(refused.errors[0]!.message).toMatch(/not saved: writing this layout would lose/);
    expect(refused.body).toBeUndefined();
    let asked: unknown;
    const agreed = await run((loss) => { asked = loss; return true; });
    expect(asked).toMatchObject({ lossless: false });
    expect(agreed.errors).toEqual([]);
    expect(Array.isArray(agreed.body)).toBe(true);
  });

  it('a tag made in the app with a typed name saves (its label is only its id spelt out), and every later change saves too', async () => {
    const server = endpoint(META);
    const errors: Error[] = [];
    const opened = await (await make()).open(el(), { env: { fetch: server.fetch }, codec, onError: (e) => errors.push(e) });
    opened.model.dispatch('select', { ids: ['d3'] });
    opened.model.dispatch('tag-new', { name: 'Brand New' });
    await opened.flush();
    opened.model.dispatch('toggle-tag', { group: 'review' });
    await opened.flush();
    expect(errors).toEqual([]);
    const doc = server.stored() as { id: string; tags: string[] }[];
    expect(doc.find((r) => r.id === 'd3')!.tags.sort()).toEqual(['brand-new', 'review']);
    opened.destroy();
  });

  it('the file\'s shape is kept: a members map stays a map', async () => {
    const server = endpoint({ d1: ['a'], d2: [] });
    const opened = await (await make()).open(el(), { env: { fetch: server.fetch }, codec });
    opened.model.dispatch('select', { ids: ['d2'] });
    opened.model.dispatch('toggle-tag', { group: 'a' });
    await opened.flush();
    expect(Array.isArray(server.stored())).toBe(false);
    opened.destroy();
  });

  it('a file that reads only with warnings (a repeated id) is not opened for editing', async () => {
    const server = endpoint([{ id: 'x', e: 1, tags: ['a'] }, { id: 'x', e: 2, f: 3, tags: ['b'] }]);
    const errors: Error[] = [];
    const opened = await (await make()).open(el(), { env: { fetch: server.fetch }, codec, onError: (e) => errors.push(e) });
    expect(opened.readOnly).toBe(true);
    expect(errors[0]!.message).toMatch(/only with warnings/);
    opened.destroy();
  });
});
