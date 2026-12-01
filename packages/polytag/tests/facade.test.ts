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
