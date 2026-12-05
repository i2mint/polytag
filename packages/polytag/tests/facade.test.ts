import { describe, expect, it } from 'vitest';
import { polytag, readText, toCollectionSeed } from '../src/index.js';

const CSV = 'id;categories\nnotes;\ncarbonara;italian|quick\nmargherita;italian|vegetarian\n';

describe('polytag({ data, backend, spaces, view }): the one call (#4)', () => {
  it('reads, infers the profile, picks the default view and keeps everything headless', async () => {
    const app = await polytag({ data: { text: CSV, format: 'auto', grammar: 'auto' } });
    expect(app.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(app.collection.records.map((r) => r.id).sort()).toEqual(['carbonara', 'margherita', 'notes']);
    expect(Object.keys(app.spaces)).toEqual(['groups']);
    expect(app.spaces.groups!.profile).toBe('flatTags');
    expect(app.format).toBe('csv');
    expect(app.grammar).toBe('delimited');
    expect(app.view.shell).toBe('three-pane');
    expect(app.viewMenu.some((m) => m.id === 'three-pane' && m.enabled)).toBe(true);
  });

  it('an explicit profile wins over the inferred one, per space', async () => {
    const app = await polytag({ data: { text: CSV }, spaces: { groups: { profile: 'polyhierarchy' } } });
    expect(app.spaces.groups!.profile).toBe('polyhierarchy');
  });

  it('a nested tree is a filesystem, a tree with a shared child is a polyhierarchy', async () => {
    const tree = await polytag({ data: { text: '- id: a\n  children: [{id: x, children: [{id: p}]}]\n- id: b\n  children: [{id: y, children: [{id: q}]}]\n', format: 'yaml', grammar: 'nested' } });
    expect(tree.spaces.groups!.profile).toBe('filesystem');
    const shared = await polytag({ data: { text: '- id: a\n  children: [&x {id: x, children: [{id: p}]}]\n- id: b\n  children: [*x]\n', format: 'yaml', grammar: 'nested' } });
    expect(shared.spaces.groups!.profile).toBe('polyhierarchy');
  });

  it('a view is a menu id or a full ViewConfig; an unknown id says which exist', async () => {
    const byId = await polytag({ data: { text: CSV }, view: 'faceted' });
    expect(byId.viewId).toBe('faceted');
    const full = await polytag({ data: { text: CSV }, view: byId.view });
    expect(full.view).toEqual(byId.view);
    await expect(polytag({ data: { text: CSV }, view: 'nope' })).rejects.toThrow(/three-pane/);
  });

  it('takes an existing collection seed instead of text', async () => {
    const read = await readText(CSV, { filename: 'r.csv' });
    const app = await polytag({ data: { seed: toCollectionSeed(read) } });
    expect(app.collection.records).toHaveLength(3);
  });

  it('refuses data that does not parse, with the diagnostics, rather than an empty app', async () => {
    await expect(polytag({ data: { text: '{not json', format: 'json' } })).rejects.toThrow(/json/i);
  });

  it('keeps nothing of polytag re-implemented: the app holds the read, the menu entries and the seed it was given', async () => {
    const read = await readText(CSV, { filename: 'r.csv' });
    const app = await polytag({ data: { text: CSV, filename: 'r.csv' } });
    expect(app.collection).toEqual(toCollectionSeed(read));
  });
});

describe('backend: a descriptor passed through, validated by shape', () => {
  it('accepts a name with options, and the bifurcated shape (metadata and content)', async () => {
    const app = await polytag({
      data: { text: CSV },
      backend: { name: 'bifurcated', options: { metadata: { name: 'localStorage' }, content: { name: 'inMemory' } } },
    });
    expect(app.backend).toEqual({ name: 'bifurcated', options: { metadata: { name: 'localStorage' }, content: { name: 'inMemory' } } });
    await expect(polytag({ data: { text: CSV }, backend: { name: '' } })).rejects.toThrow(/backend/);
    await expect(polytag({ data: { text: CSV }, backend: { name: 'bifurcated', options: { metadata: { name: 'x' } } } })).rejects.toThrow(/content/);
  });
});

describe('toCode(): what you configured, as code', () => {
  it('reproduces the call: format, grammar, params, spaces, backend and view', async () => {
    const app = await polytag({
      data: { text: CSV },
      backend: { name: 'localStorage', options: { storageKey: 'notes' } },
      view: 'faceted',
    });
    const code = app.toCode();
    expect(code).toContain("import { polytag } from 'polytag'");
    expect(code).toContain("format: 'csv'");
    expect(code).toContain("grammar: 'delimited'");
    expect(code).toContain("name: 'localStorage'");
    expect(code).toContain("storageKey: 'notes'");
    expect(code).toContain("view: 'faceted'");
  });

  it('never writes a secret: it appears as a process.env reference', async () => {
    const secret = 'sk-live-SUPER-SECRET-123';
    const app = await polytag({
      data: { text: CSV },
      backend: { name: 'http', options: { baseUrl: 'https://example.org/api', apiKey: secret, headers: { Authorization: `Bearer ${secret}` }, nested: { password: 'hunter2' } } },
    });
    const code = app.toCode();
    expect(code).not.toContain(secret);
    expect(code).not.toContain('hunter2');
    expect(code).toContain('process.env.');
    expect(code).toContain('https://example.org/api');
    // the runtime keeps the value it was given
    expect((app.backend!.options as Record<string, unknown>).apiKey).toBe(secret);
  });

  it('is valid TypeScript-looking output for a text with quotes, newlines and backticks', async () => {
    const app = await polytag({ data: { text: 'id;tags\na;x|y\n' } });
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (body: string) => unknown;
    expect(() => new AsyncFunction(app.toCode().replace(/^import .*$/gm, ''))).not.toThrow();
  });
});

describe('spaces', () => {
  it('a configured space the data does not have is an error naming the spaces it has', async () => {
    await expect(polytag({ data: { text: CSV }, spaces: { tags: { profile: 'flatTags' } } })).rejects.toThrow(/groups/);
  });

  it('a seed with two spaces over the same records keeps both, each with its own profile', async () => {
    const read = await readText(CSV, { filename: 'r.csv' });
    const seed = toCollectionSeed(read);
    const two = { records: seed.records, spaces: { tags: seed.spaces.groups!, groups: seed.spaces.groups! } };
    const app = await polytag({
      data: { seed: two },
      backend: { name: 'bifurcated', options: { metadata: { name: 'http' }, content: { name: 'http' } } },
      spaces: { tags: { profile: 'flatTags' }, groups: { profile: 'polyhierarchy' } },
      view: 'three-pane',
    });
    expect(Object.keys(app.spaces).sort()).toEqual(['groups', 'tags']);
    expect(app.spaces.tags!.profile).toBe('flatTags');
    expect(app.spaces.groups!.profile).toBe('polyhierarchy');
  });
});

// ---- findings of the independent review

import { suggestProfile } from '../src/index.js';

const S = 'sk-live-SUPER-SECRET-123';
const withOptions = (options: Record<string, unknown>) =>
  polytag({ data: { text: CSV }, backend: { name: 'bifurcated', options: { metadata: { name: 'a' }, content: { name: 'b', options } } } });

describe('the exporter never writes a secret, whatever the key is called', () => {
  it.each([
    [{ signingKey: S }],
    [{ serviceRoleKey: S }],
    [{ passphrase: S }],
    [{ anonKey: S }],
    [{ key: S }],
    [{ sessionId: S }],
    [{ headers: { Cookie: `sid=${S}` } }],
    [{ headers: [{ name: 'Authorization', value: `Bearer ${S}` }] }],
    [{ headers: [['Authorization', `Bearer ${S}`]] }],
    [{ dsn: `postgres://u:${S}@h/db` }],
    [{ baseUrl: `https://user:${S}@example.org/api` }],
    [{ storageKey: `eyJhbGciOi.${S}.sig` }],
  ])('%j', async (options) => {
    expect((await withOptions(options)).toCode()).not.toContain(S);
  });

  it('keeps what is plainly not secret: names, plain urls, numbers and booleans', async () => {
    const code = (await withOptions({ storageKey: 'notes', baseUrl: 'https://example.org/api', maxTokens: 100, retries: 3, cache: true })).toCode();
    expect(code).toContain("storageKey: 'notes'");
    expect(code).toContain("baseUrl: 'https://example.org/api'");
    expect(code).toContain('maxTokens: 100');
    expect(code).toContain('cache: true');
  });

  it('secrets in data.params are redacted too', async () => {
    const app = await polytag({ data: { text: CSV, params: { idKey: 'id', token: S } } });
    expect(app.toCode()).not.toContain(S);
  });

  it('distinct secrets get distinct env names, and the code lists the variables it needs', async () => {
    const app = await withOptions({ api_key: 'A', 'api-key': 'B', Token: 'C', token: 'D' });
    const code = app.toCode();
    expect(new Set(code.match(/process\.env\.\w+/g)).size).toBe(4);
    expect(code).toMatch(/environment variables/i);
  });

  it('a __proto__ key stays an own key in the code', async () => {
    const app = await withOptions(JSON.parse('{"__proto__":{"x":1}}'));
    expect(app.toCode()).not.toMatch(/^\s*__proto__:/m);
  });

  it('the code for a seed declares the seed', async () => {
    const read = await readText(CSV, { filename: 'r.csv' });
    const app = await polytag({ data: { seed: toCollectionSeed(read) } });
    expect(app.toCode()).toMatch(/const seed\b/);
  });
});

describe('seams: what the call can take beyond text', () => {
  it('passes maxBytes, grammars, formats and formatOptions to the read', async () => {
    await expect(polytag({ data: { text: CSV, maxBytes: 10 } })).rejects.toThrow(/large|bytes/i);
  });

  it('an exclusive family in the data offers the board view', async () => {
    const edge = (i: number, parent: string, child: string) => ({ id: `e${i}`, parent, child, kind: 'contains' });
    const space = {
      nodes: [{ id: 'status', family: { maxPerItem: 1 } }, { id: 'todo' }, { id: 'done' }, { id: 'a' }, { id: 'b' }],
      edges: [edge(0, 'status', 'todo'), edge(1, 'status', 'done'), edge(2, 'todo', 'a'), edge(3, 'done', 'b')],
    };
    const app = await polytag({ data: { seed: { records: [{ id: 'a' }, { id: 'b' }], spaces: { groups: space } } }, view: 'board' });
    expect(app.viewId).toBe('board');
  });

  it('roles given by the caller enable the calendar', async () => {
    const app = await polytag({ data: { text: CSV }, capabilities: { roles: { date: 'when', start: 'when' } }, view: 'calendar' });
    expect(app.viewId).toBe('calendar');
  });
});

describe('profiles: the names are the zodal-groups ones, and the suggestion is the tightest that fits', () => {
  const sp = (pairs: string[][]) => ({
    nodes: [...new Set(pairs.flat())].map((id) => ({ id })),
    edges: pairs.map(([parent, child], i) => ({ id: `e${i}`, parent: parent!, child: child!, kind: 'contains' })),
  });

  it('a cycle is not a filesystem; a tree with items in several groups is nested tags', () => {
    expect(suggestProfile(sp([['a', 'b'], ['b', 'a'], ['a', 'x']]))).not.toBe('filesystem');
    expect(suggestProfile(sp([['g', 'h'], ['h', 'x'], ['g', 'y'], ['k', 'x']]))).toBe('nestedTags');
  });

  it('is zodal-groups\' inferProfile: memberships asserted by a user are a folksonomy, not flat tags', () => {
    const asserted = {
      nodes: [{ id: 'tag' }, { id: 'x' }],
      edges: [{ id: 'e0', parent: 'tag', child: 'x', kind: 'contains', meta: { assertedBy: 'ann' } }],
    };
    expect(suggestProfile(asserted)).toBe('folksonomy');
    expect(suggestProfile({ nodes: [], edges: [] })).toBe('flatTags');
  });

  it('data the group space refuses (a duplicate tag, a duplicate edge) still opens, as a polyhierarchy', async () => {
    const dup = {
      nodes: [{ id: 'g' }, { id: 'h' }, { id: 'x' }],
      edges: [
        { id: 'e0', parent: 'g', child: 'h', kind: 'contains' },
        { id: 'e1', parent: 'h', child: 'x', kind: 'contains' },
        { id: 'e1', parent: 'h', child: 'x', kind: 'contains' },
      ],
    };
    expect(suggestProfile(dup)).toBe('polyhierarchy');
    const app = await polytag({ data: { text: 'id,tags\nx,"a;a"\n' } });
    expect(Object.keys(app.spaces).length).toBeGreaterThan(0);
  });

  it('an unknown profile name is refused, listing the known ones', async () => {
    await expect(polytag({ data: { text: CSV }, spaces: { groups: { profile: 'flattags' as never } } })).rejects.toThrow(/flatTags/);
  });

  it('an override the data violates is kept and reported as a diagnostic', async () => {
    const read = await readText('{"g": ["h"], "h": ["x"]}', { format: 'json', grammar: 'members-map' });
    const nested = await polytag({ data: { seed: toCollectionSeed(read) }, spaces: { groups: { profile: 'flatTags' } } });
    expect(nested.spaces.groups!.profile).toBe('flatTags');
    expect(nested.diagnostics.some((d) => /flatTags/.test(d.message))).toBe(true);
  });
});

describe('the seed is validated', () => {
  it('rejects a seed without records, a null space, and a seed together with text', async () => {
    await expect(polytag({ data: { seed: { spaces: {} } as never } })).rejects.toThrow(/records/);
    await expect(polytag({ data: { seed: { records: [], spaces: { groups: null } } as never } })).rejects.toThrow(/space/);
    await expect(polytag({ data: { text: CSV, seed: { records: [], spaces: {} } } })).rejects.toThrow(/not both/);
    await expect(polytag({} as never)).rejects.toThrow(/data/);
  });
});

describe('toCode with a backend that is not a default one', () => {
  it('says to register its descriptor and pass the catalog and env.live to open', async () => {
    const code = (await polytag({ data: { text: CSV }, backend: { name: 's3', options: { bucket: 'b' } } })).toCode();
    expect(code).toMatch(/'s3' is not a default backend: register its descriptor .*fromProviderDescriptor.* app\.open\(el, \{ catalog, contentCatalog, env \}\)/);
    const both = (await polytag({ data: { text: CSV }, backend: { name: 'bifurcated', options: { metadata: { name: 'records' }, content: { name: 'blobs' } } } })).toCode();
    expect(both).toMatch(/'records', 'blobs' are not default backends/);
    expect((await polytag({ data: { text: CSV }, backend: { name: 'bifurcated', options: { metadata: { name: 'localStorage' }, content: { name: 'inMemory' } } } })).toCode()).not.toMatch(/not a default/);
  });
});
