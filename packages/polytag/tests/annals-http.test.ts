// @vitest-environment jsdom
/**
 * annals (i2mint/polytag#7), the two parts the acceptance test did not cover: the http backend
 * over the app's endpoint, and the facet view. The layout is annals': `meta.json` (tags, source,
 * kind per document) and the ordered groups of `groups/<gid>.json`. `source` and `kind` are read
 * as spaces of their own, so each is a facet.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { polytag, readText, toCollectionSeed } from '../src/index.js';

const META = JSON.stringify([
  { id: 'd1', tags: ['review', 'rust'], source: 'agent-a', kind: 'report' },
  { id: 'd2', tags: ['review'], source: 'agent-b', kind: 'note' },
  { id: 'd3', tags: [], source: 'agent-a', kind: 'note' },
]);
const GROUPS = JSON.stringify({ morning: ['d2', 'd1'], later: ['d1'] });

/** An endpoint that keeps one document with an ETag, and refuses a PUT whose If-Match is stale. */
const endpoint = () => {
  let body: string | undefined;
  let version = 0;
  const reply = (status: number, text = '') => ({ status, ok: status < 300, text: async () => text, headers: { get: (n: string) => (n.toLowerCase() === 'etag' ? `"${version}"` : null) } });
  const fetch = async (_url: string, init: { method: string; body?: string; headers?: Record<string, string> }) => {
    if (init.method === 'GET') return body === undefined ? reply(404) : reply(200, body);
    if (init.headers?.['If-None-Match'] === '*' && body !== undefined) return reply(412); // someone created it since
    if (init.headers?.['If-Match'] !== undefined && init.headers['If-Match'] !== `"${version}"`) return reply(412);
    body = init.body;
    version++;
    return reply(204);
  };
  return { fetch: fetch as never, stored: () => (body === undefined ? undefined : JSON.parse(body)) };
};

const els: HTMLElement[] = [];
afterEach(() => els.splice(0).forEach((e) => e.remove()));
const el = () => {
  const e = document.createElement('div');
  document.body.append(e);
  els.push(e);
  return e;
};

const annalsSeed = async () => {
  const meta = await readText(META, { filename: 'meta.json', format: 'json', grammar: 'tags-array', params: { spaces: { source: 'source', kind: 'kind' } } });
  const groups = await readText(GROUPS, { filename: 'groups.json', format: 'json', grammar: 'members-map' });
  expect(meta.ok && groups.ok).toBe(true);
  const seed = toCollectionSeed(meta, { primary: 'tags' });
  return { records: seed.records, spaces: { tags: seed.spaces.tags!, groups: groups.space, source: seed.spaces.source!, kind: seed.spaces.kind! } };
};
const make = async (seed: Awaited<ReturnType<typeof annalsSeed>>) =>
  polytag({
    data: { seed },
    spaces: { tags: { profile: 'flatTags' }, groups: { profile: 'polyhierarchy', ordered: true }, source: { profile: 'flatTags' }, kind: { profile: 'flatTags' } },
    backend: { name: 'http', options: { url: 'https://annals.example/api/collection', headers: { Authorization: 'Bearer SECRET-TOKEN' } } },
    view: 'faceted',
  });

describe('annals over the http backend, in the faceted view', () => {
  it('source and kind are spaces of their own: one facet each beside the tags', async () => {
    const seed = await annalsSeed();
    const names = (space: string) => seed.spaces[space as 'tags'].nodes.map((n) => n.id).filter((id) => !['d1', 'd2', 'd3'].includes(id)).sort();
    expect(names('tags')).toEqual(['review', 'rust']);
    expect(names('source')).toEqual(['agent-a', 'agent-b']);
    expect(names('kind')).toEqual(['note', 'report']);
  });

  it('opens over the endpoint with the tags facet and its counts (source and kind are not panels yet: #56), files a document, and the next open sees it', async () => {
    const seed = await annalsSeed();
    const server = endpoint();
    const first = await (await make(seed)).open(el(), { env: { fetch: server.fetch }, space: 'tags' });
    const panel = document.querySelector('[data-surface="facets"]')!;
    expect(panel.textContent).toContain('review (2)');
    expect(panel.textContent).toContain('Unfiled (1)'); // d3: nothing filed yet, the triage view's list
    first.model.dispatch('select', { ids: ['d3'] });
    first.model.dispatch('toggle-tag', { group: 'review' });
    await first.flush();
    const doc = server.stored();
    expect(doc.spaces.tags.edges.some((e: { parent: string; child: string }) => e.parent === 'review' && e.child === 'd3')).toBe(true);
    expect(Object.keys(doc.spaces).sort()).toEqual(['groups', 'kind', 'source', 'tags']); // the other spaces ride along
    first.destroy();
    const second = await (await make(seed)).open(el(), { env: { fetch: server.fetch }, space: 'tags' });
    expect(second.toSeed().spaces.tags!.edges.some((e) => e.parent === 'review' && e.child === 'd3')).toBe(true);
    expect(second.readOnly).toBe(false);
    second.destroy();
  });

  it('a second writer holding a stale copy is refused, and the credential is not in the saved document or the code', async () => {
    const seed = await annalsSeed();
    const server = endpoint();
    const errors: Error[] = [];
    const a = await (await make(seed)).open(el(), { env: { fetch: server.fetch }, space: 'tags', onError: (e) => errors.push(e) });
    const b = await (await make(seed)).open(el(), { env: { fetch: server.fetch }, space: 'tags', onError: (e) => errors.push(e) });
    a.model.dispatch('select', { ids: ['d3'] });
    a.model.dispatch('toggle-tag', { group: 'rust' });
    await a.flush();
    b.model.dispatch('select', { ids: ['d2'] });
    b.model.dispatch('toggle-tag', { group: 'rust' });
    await b.flush();
    expect(errors.some((e) => /changed elsewhere/.test(e.message))).toBe(true);
    expect(JSON.stringify(server.stored())).not.toContain('SECRET-TOKEN');
    expect((await make(seed)).toCode()).not.toContain('SECRET-TOKEN');
    a.destroy();
    b.destroy();
  });
});
