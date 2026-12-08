/** The `sidecars` grammar: a file per item (the layouts of i2mint/polytag#7 and #8). */
import { describe, expect, it } from 'vitest';
import { type SpaceSnapshot, createGrammarRegistry, readText, writeText } from '../src/index.js';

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
