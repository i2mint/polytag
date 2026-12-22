/** The `sidecars` grammar: a file per item (the layouts of i2mint/polytag#7 and #8). */
import { describe, expect, it } from 'vitest';
import { type SpaceSnapshot, createGrammarRegistry, grammarCodec, readText, roundTrip, writeText } from '../src/index.js';

const sidecars = createGrammarRegistry().get('sidecars')!;

const ANNALS = {
  'docs/d1/meta.json': { tags: ['review', 'rust'], source: 'agent-a', excerpt: 'A.' },
  'docs/d2/meta.json': { tags: ['review'], source: 'agent-b', excerpt: 'B.' },
  'docs/d3/meta.json': { tags: [], source: 'agent-a', excerpt: 'C.' },
};

const parentsOf = (space: SpaceSnapshot, child: string) => space.edges.filter((e) => e.child === child).map((e) => e.parent);

describe('sidecars', () => {
  it('is detected, with the path template, from a map of file → record', async () => {
    const read = await readText(JSON.stringify(ANNALS), { filename: 'bundle.json' });
    expect(read.ok).toBe(true);
    expect(read.grammar).toBe('sidecars');
    expect(read.params).toMatchObject({ path: 'docs/{id}/meta.json', tagsKey: 'tags' });
    expect(read.records).toEqual(['d1', 'd2', 'd3']);
    expect(parentsOf(read.space, 'd1')).toEqual(['review', 'rust']);
  });

  it('writes the same files back: same paths, same content, no id added', async () => {
    const read = await readText(JSON.stringify(ANNALS), { format: 'json', grammar: 'sidecars' });
    const written = await writeText(read.space, { format: 'json', grammar: 'sidecars', params: read.params });
    expect(JSON.parse(written.text)).toEqual(ANNALS);
  });

  it('keeps the id in the files that carry it', async () => {
    const files = { 'a.pdf.json': { id: 'a.pdf', tags: ['ml'] }, 'sub/b.pdf.json': { id: 'sub/b.pdf', tags: [] } };
    const read = await readText(JSON.stringify(files), { format: 'json', grammar: 'sidecars' });
    expect(read.records).toEqual(['a.pdf', 'sub/b.pdf']);
    const written = await writeText(read.space, { format: 'json', grammar: 'sidecars', params: read.params });
    expect(JSON.parse(written.text)).toEqual(files);
  });

  it('reads further spaces over the same files (topics and sources)', async () => {
    const files = { 'refs/lee.json': { topics: ['ml'], sources: ['a', 'b'] } };
    const read = await readText(JSON.stringify(files), { format: 'json', grammar: 'sidecars', params: { path: 'refs/{id}.json', tagsKey: 'topics', spaces: { sources: 'sources' } } });
    expect(parentsOf(read.spaces!.sources!, 'lee')).toEqual(['a', 'b']);
    const written = await writeText(read.space, { format: 'json', grammar: 'sidecars', params: read.params, spaces: read.spaces });
    expect(JSON.parse(written.text)).toEqual(files);
  });

  it('leaves what is not a sidecar as residue and points diagnostics at the file', async () => {
    const files = { 'docs/d1/meta.json': { id: 'other', tags: 'solo' }, 'groups/g.json': { docs: ['d1'] }, 'docs/d2/meta.json': 'not a record' };
    const read = await readText(JSON.stringify(files), { format: 'json', grammar: 'sidecars', params: { path: 'docs/{id}/meta.json' } });
    expect(read.records).toEqual(['d1']);
    expect(read.residue.map((r) => r.path)).toEqual(['/groups~1g.json', '/docs~1d2~1meta.json']);
    expect(read.diagnostics.map((d) => d.path)).toContain('/docs~1d1~1meta.json/tags');
    expect(read.diagnostics.some((d) => d.message.includes('differs'))).toBe(true);
  });

  it('never writes an id that would leave its folder, and says so', () => {
    const space: SpaceSnapshot = {
      nodes: [{ id: '../../etc/x' }, { id: '/abs' }, { id: 'a\\b' }, { id: 'ok' }, { id: 't' }],
      edges: [
        { id: 'e1', parent: 't', child: '../../etc/x', kind: 'contains' },
        { id: 'e2', parent: 't', child: 'ok', kind: 'contains' },
      ],
    };
    const { output, loss } = sidecars.serialise(space);
    expect(Object.keys(output as object)).toEqual(['ok.json']);
    expect(loss.losses.find((l) => l.kind === 'identity-collision')?.count).toBe(3);
  });

  it('needs {id} exactly once, and distinct fields', () => {
    expect(() => sidecars.resolveParams({ path: 'meta.json' })).toThrow(/\{id\}/);
    expect(() => sidecars.resolveParams({ path: '{id}/{id}.json' })).toThrow(/exactly once/);
    expect(() => sidecars.resolveParams({ spaces: { x: 'tags' } })).toThrow(/tagsKey/);
  });
});

describe('sidecars: the keys are safe to write to', () => {
  const edge = (parent: string, child: string) => ({ id: `${parent}>${child}`, parent, child, kind: 'contains' });

  it.each(['../{id}.json', '/etc/{id}.json', '{id}/../../x.json', 'C:/{id}.json', 'a//{id}.json', 'a\\{id}.json'])('refuses the template %s', (path) => {
    expect(() => sidecars.resolveParams({ path })).toThrow(/path must be relative/);
  });

  it('suggests no template for unsafe or unusable paths', async () => {
    for (const keys of [['../a/m.json', '../b/m.json'], ['/etc/a.json', '/etc/b.json'], ['{id}/a/m.json', '{id}/b/m.json']]) {
      const read = await readText(JSON.stringify(Object.fromEntries(keys.map((k) => [k, { tags: ['r'] }]))), { format: 'json' });
      expect(read.grammar).not.toBe('sidecars');
    }
  });

  it('does not read two spellings of one file', async () => {
    const files = { 'docs/a/meta.json': {}, 'docs/a//meta.json': {}, 'docs/./a/meta.json': {}, 'docs/../meta.json': {} };
    const read = await readText(JSON.stringify(files), { format: 'json', grammar: 'sidecars', params: { path: 'docs/{id}/meta.json' } });
    expect(read.records).toEqual(['a']);
    expect(read.residue).toHaveLength(3);
  });

  it('does not turn a group emptied by a dropped item into a file', () => {
    const space: SpaceSnapshot = { nodes: [{ id: '..' }, { id: '../x' }], edges: [edge('..', '../x')] };
    expect(sidecars.serialise(space, { path: 'docs/{id}/meta.json' }).output).toEqual({});
  });

  it('keeps the round trip when a dropped item also names a group in another space', async () => {
    const space: SpaceSnapshot = { nodes: [{ id: '..' }, { id: 'ok' }], edges: [] };
    const sources: SpaceSnapshot = { nodes: [{ id: '..' }, { id: 'ok' }], edges: [edge('..', 'ok')] };
    const trip = await roundTrip(space, { format: 'json', grammar: 'sidecars', params: { spaces: { sources: 'sources' } }, spaces: { sources } });
    expect(trip.ok).toBe(true);
    expect(JSON.parse(trip.text)).toEqual({ 'ok.json': { tags: [], sources: ['..'] } });
  });

  it('writes only files that can exist together', () => {
    const nodes = ['a', 'a/meta.json', 'A', 'b'].map((id) => ({ id }));
    const { output, loss } = sidecars.serialise({ nodes, edges: [] }, { path: '{id}/meta.json' });
    expect(Object.keys(output as object)).toEqual(['a/meta.json', 'b/meta.json']);
    expect(loss.lossless).toBe(false);
  });

  it('finds the id in the file name when only it varies, and asks when there is one file', async () => {
    const same = await readText(JSON.stringify({ 'refs/lee.json': { tags: ['ml'] }, 'refs/kim.json': { tags: [] } }), { format: 'json' });
    expect(same.params).toMatchObject({ path: 'refs/{id}.json' });
    expect(sidecars.detect({ 'docs/d1/meta.json': { tags: ['x'] } }).ambiguity?.length).toBeGreaterThan(0);
    expect(sidecars.detect({ 'package.json': { keywords: ['x'] }, 'tsconfig.json': { include: ['src'] } }).score).toBeLessThan(0.5);
  });
});

describe('sidecars: ids in some files only', () => {
  it('warns, since writing would remove them', async () => {
    const files = { 'a.json': { id: 'a', tags: [] }, 'b.json': { tags: [] } };
    const read = await readText(JSON.stringify(files), { format: 'json', grammar: 'sidecars' });
    expect(read.diagnostics.map((d) => d.severity)).toEqual(['warning']);
    const kept = await readText(JSON.stringify(files), { format: 'json', grammar: 'sidecars', params: { writeId: true } });
    expect(kept.diagnostics).toEqual([]);
  });
});

describe('sidecars: ids in some files only, one of them not its path\'s (#113)', () => {
  it('says what a write would do, not that a param would settle it', async () => {
    const files = { 'a.json': { id: 'zz', tags: [] }, 'b.json': { tags: [] } };
    const read = await readText(JSON.stringify(files), { format: 'json', grammar: 'sidecars' });
    expect(read.diagnostics.map((d) => d.message)).toEqual([expect.stringContaining('differs'), expect.stringContaining("not every 'id' is its path's id")]);
    // the note is on the file that differs, not on the first that carries an id
    const later = await readText(JSON.stringify({ 'a.json': { id: 'a', tags: [] }, 'b.json': { id: 'zz', tags: [] }, 'c.json': { tags: [] } }), { format: 'json', grammar: 'sidecars' });
    expect(later.diagnostics.map((d) => d.path)).toEqual(['/b.json', '/b.json']);
    // neither value clears the first warning, so neither is offered as the way to
    for (const writeId of [true, false]) {
      const set = await readText(JSON.stringify(files), { format: 'json', grammar: 'sidecars', params: { writeId } });
      expect(set.diagnostics.map((d) => d.message)).toEqual([expect.stringContaining('differs')]);
    }
  });
});

describe('sidecars: ids in every file (#107)', () => {
  const files = { 'docs/a/meta.json': { id: 'a', tags: ['x'] }, 'docs/b/meta.json': { id: 'b', tags: [] } };
  const io = { format: 'json', grammar: 'sidecars' } as const;
  const params = { path: 'docs/{id}/meta.json' };
  const again = async (input: object, p: Record<string, unknown> = params) => {
    const read = await readText(JSON.stringify(input), { ...io, params: p });
    const written = await writeText(read.space, { ...io, params: read.params, spaces: read.spaces });
    return { read, output: JSON.parse(written.text) as unknown };
  };

  it('keeps them on a write, with no param set', async () => {
    const { read, output } = await again(files);
    expect(read.diagnostics).toEqual([]);
    expect(read.params).toMatchObject({ writeId: true });
    expect(output).toEqual(files);
  });

  it('keeps them beside group files and files of a further template, which carry ids of their own or none', async () => {
    const store = { ...files, 'groups/g.json': { title: 'G', members: ['b', 'a'] } };
    expect((await again(store, { ...params, members: { path: 'groups/{id}.json' } })).output).toEqual(store);
    const { read } = await again({ ...files, 'groups/g.json': {} }, { ...params, also: ['groups/{id}.json'] });
    expect(read.params).toMatchObject({ writeId: true });
  });

  it('keeps them under another idKey, and does not take an unrelated `id` for one', async () => {
    const uid = { 'a.json': { uid: 'a', tags: [] }, 'b.json': { uid: 'b', tags: [] } };
    expect((await again(uid, { idKey: 'uid' })).output).toEqual(uid);
    // `id` equals the path's, but the caller says the id field is `uid`: no `uid` is added
    const other = { 'a.json': { id: 'a', tags: [] }, 'b.json': { id: 'b', tags: [] } };
    expect((await again(other, { idKey: 'uid' })).output).toEqual(other);
  });

  it('drops them when told to, and adds none to files without', async () => {
    expect((await again(files, { ...params, writeId: false })).output).toEqual({ 'docs/a/meta.json': { tags: ['x'] }, 'docs/b/meta.json': { tags: [] } });
    const without = { 'docs/a/meta.json': { tags: [] }, 'docs/b/meta.json': { tags: [] } };
    expect((await again(without)).output).toEqual(without);
    expect((await again({})).read.params).not.toHaveProperty('writeId');
  });

  it('an explicit undefined is a param left out', async () => {
    expect((await again(files, { ...params, writeId: undefined })).output).toEqual(files);
  });

  it('settles nothing when one differs from its path, and says what a write would do', async () => {
    const { read } = await again({ ...files, 'docs/c/meta.json': { id: 'z', tags: [] } });
    expect(read.diagnostics.map((d) => d.message)).toEqual([expect.stringContaining('differs'), expect.stringContaining('would remove them all')]);
    expect(read.params).not.toHaveProperty('writeId');
  });

  it('warns before turning a number into a string', async () => {
    const numbered = { 'docs/1/meta.json': { id: 1, tags: [] } };
    const { read } = await again(numbered);
    expect(read.diagnostics).toMatchObject([{ severity: 'warning', code: 'coerced-scalar', ids: ['1'] }]);
    // told to write it or to drop it, there is nothing to ask
    for (const writeId of [true, false]) expect((await again(numbered, { ...params, writeId })).read.diagnostics).toEqual([]);
    // and nothing is said of an id that would not be written
    const mixed = await again({ ...numbered, 'docs/2/meta.json': { id: 'z', tags: [] } });
    expect(mixed.read.diagnostics.map((d) => d.code)).not.toContain('coerced-scalar');
  });

  it('keeps them through a codec, decode then encode', async () => {
    const codec = grammarCodec(sidecars, params);
    expect(codec.encode(codec.decode(files))).toEqual(files);
    const dropping = grammarCodec(sidecars, { ...params, writeId: false });
    expect(dropping.encode(codec.decode(files))).toEqual({ 'docs/a/meta.json': { tags: ['x'] }, 'docs/b/meta.json': { tags: [] } });
  });

  it('a codec writes a read made with other params its own way', async () => {
    const { read } = await again(files);
    expect(Object.keys(grammarCodec(sidecars, { path: 'items/{id}.json' }).encode(read) as object)).toEqual(['items/a.json', 'items/b.json']);
  });
});
