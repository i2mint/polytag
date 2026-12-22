/**
 * The citeget acceptance case (i2mint/polytag#8) on real files: one flat pool of references, each
 * a PDF with its metadata as a sidecar beside it, topics and source documents as two spaces.
 * `acceptance.test.ts` covers the same case in memory; this is the files half (sidecars + the
 * `folder` backend), so the pool stays plain files a person can open without polytag.
 *
 * @vitest-environment jsdom
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { polytag } from '../src/index.js';

let root: string;
afterEach(async () => {
  if (root) await fs.rm(root, { recursive: true, force: true });
  root = '';
});

const PDF = '%PDF-1.4 not a real pdf'; // stands for the paper; only the content test reads and hashes the bytes
const REFERENCES = {
  smith2019: { title: 'On X', authors: ['Smith'], year: 2019, url: 'https://example.org/x', status: 'ok', topics: ['ml', 'nlp'], sources: ['reports/c'] },
  lee2021: { title: 'On Y', authors: ['Lee'], year: 2021, url: 'https://example.org/y', status: 'missed', topics: ['ml'], sources: ['reports/a', 'reports/b'] },
};

async function makePool(): Promise<void> {
  root = await fs.mkdtemp(join(tmpdir(), 'polytag-citeget-'));
  await fs.mkdir(join(root, 'references'), { recursive: true });
  for (const [id, meta] of Object.entries(REFERENCES)) {
    await fs.writeFile(join(root, `references/${id}.pdf`), PDF);
    await fs.writeFile(join(root, `references/${id}.json`), JSON.stringify(meta));
  }
}

const open = async () => {
  const app = await polytag({
    data: { seed: { records: [], spaces: { topics: { nodes: [], edges: [] }, sources: { nodes: [], edges: [] } } } },
    spaces: { topics: { profile: 'polyhierarchy' }, sources: { profile: 'filesystem' } },
    backend: { name: 'folder', options: { root, path: 'references/{id}.json' } },
  });
  const errors: Error[] = [];
  const opened = await app.open(document.createElement('div'), {
    env: { fs } as never,
    codec: { grammar: 'sidecars', primary: 'topics', params: { tagsKey: 'topics', spaces: { sources: 'sources' } } },
    onError: (e) => errors.push(e),
  });
  return { opened, errors };
};

describe('citeget (#8) on files: one pool, PDFs with their metadata beside them', () => {
  it('reads each sidecar as one reference, with its topics and its source documents as two spaces', async () => {
    await makePool();
    const { opened, errors } = await open();
    expect(errors).toEqual([]);
    expect(opened.readOnly).toBe(false);
    const seed = opened.toSeed();
    expect(seed.records.map((r) => r.id).sort()).toEqual(['lee2021', 'smith2019']);
    expect(Object.keys(seed.spaces).sort()).toEqual(['sources', 'topics']);
    // topics and sources are two separate spaces: each holds only its own memberships
    const topicEdges = (seed.spaces.topics?.edges ?? []).map((e) => [e.parent, e.child]).sort();
    expect(topicEdges).toEqual([['ml', 'lee2021'], ['ml', 'smith2019'], ['nlp', 'smith2019']]);
    expect((seed.spaces.topics?.nodes ?? []).some((n) => String(n.id).startsWith('reports/'))).toBe(false);
    // the record keeps what the sidecar says besides its memberships
    const lee = seed.records.find((r) => r.id === 'lee2021') as { payload?: unknown } | undefined;
    const { title, authors, year, url, status } = REFERENCES.lee2021;
    expect(lee).toMatchObject({ payload: { title, authors, year, url, status } });
    // a reference cited by two reports is one record with two source memberships
    const sources = (seed.spaces.sources?.edges ?? []).filter((e) => e.child === 'lee2021').map((e) => e.parent).sort();
    expect(sources).toEqual(['reports/a', 'reports/b']);
    opened.destroy();
    await opened.flush();
  });

  it('tags across the pool and writes it to the sidecars, leaving the PDFs and the other fields alone', async () => {
    await makePool();
    const { opened, errors } = await open();
    opened.model.dispatch('select', { ids: ['smith2019', 'lee2021'] });
    opened.model.dispatch('tag-new', { name: 'to-read' });
    await opened.flush();
    opened.destroy();
    await opened.flush();
    expect(errors).toEqual([]); // after the final flush
    for (const [id, meta] of Object.entries(REFERENCES)) {
      const sidecar = JSON.parse(await fs.readFile(join(root, `references/${id}.json`), 'utf8'));
      // the whole sidecar: the new topic, and nothing else changed or added
      expect({ ...sidecar, topics: [...sidecar.topics].sort() }).toEqual({ ...meta, topics: [...meta.topics, 'to-read'].sort() });
      expect(await fs.readFile(join(root, `references/${id}.pdf`), 'utf8')).toBe(PDF);
    }
    expect((await fs.readdir(join(root, 'references'))).sort()).toEqual(['lee2021.json', 'lee2021.pdf', 'smith2019.json', 'smith2019.pdf']);
  });

  it("the bifurcated content half keeps each reference's PDF by id with its hash, and equal hashes reveal a reference downloaded twice", async () => {
    await makePool();
    // lee2021 is a different paper; a third record has the same bytes as smith2019, fetched again by another report
    const LEE_PDF = '%PDF-1.4 another paper';
    await fs.writeFile(join(root, 'references/lee2021.pdf'), LEE_PDF);
    await fs.writeFile(join(root, 'references/smith2019-again.pdf'), PDF);
    await fs.writeFile(join(root, 'references/smith2019-again.json'), JSON.stringify({ ...REFERENCES.smith2019, topics: ['nlp'], sources: ['reports/d'] }));
    const app = await polytag({
      data: { seed: { records: [], spaces: { topics: { nodes: [], edges: [] }, sources: { nodes: [], edges: [] } } } },
      spaces: { topics: { profile: 'polyhierarchy' }, sources: { profile: 'filesystem' } },
      backend: {
        name: 'bifurcated',
        options: { metadata: { name: 'folder', options: { root, path: 'references/{id}.json' } }, content: { name: 'fs', options: { root: join(root, 'content') } } },
      },
    });
    const errors: Error[] = [];
    const opened = await app.open(document.createElement('div'), {
      env: { fs } as never,
      codec: { grammar: 'sidecars', primary: 'topics', params: { tagsKey: 'topics', spaces: { sources: 'sources' } } },
      onError: (e) => errors.push(e),
    });
    expect(opened.content).toBeDefined();
    const records = opened.toSeed().records.map((r) => String(r.id));
    for (const id of records) {
      const bytes = await fs.readFile(join(root, `references/${id}.pdf`));
      const hash = createHash('sha256').update(bytes).digest('hex'); // a caller's own hash is kept as given
      const ref = await opened.content!.setContent(id, 'pdf', new Uint8Array(bytes), { mimeType: 'application/pdf', hash });
      expect(ref).toMatchObject({ _tag: 'ContentRef', itemId: id, field: 'pdf', mimeType: 'application/pdf', size: bytes.length, hash });
    }
    // the duplicates are found through what the store holds, without reading the bytes back
    const byHash = new Map<string, string[]>();
    for (const id of records) {
      const ref = await opened.content!.headContent!(id, 'pdf');
      byHash.set(ref!.hash!, [...(byHash.get(ref!.hash!) ?? []), id]);
    }
    expect([...byHash.values()].filter((ids) => ids.length > 1).map((ids) => ids.sort())).toEqual([['smith2019', 'smith2019-again']]);
    expect(byHash.size).toBe(2);
    // the content lives in its own folder (a copy: the PDFs beside the sidecars are untouched), and the sidecars stay JSON without it
    expect((await fs.readdir(join(root, 'content'))).sort()).toEqual(['lee2021', 'smith2019', 'smith2019-again']);
    expect((await fs.readdir(join(root, 'references'))).sort()).toEqual(['lee2021.json', 'lee2021.pdf', 'smith2019-again.json', 'smith2019-again.pdf', 'smith2019.json', 'smith2019.pdf']);
    opened.destroy();
    await opened.flush();
    expect(errors).toEqual([]);
  });

  it('the content backend reads the PDFs where they already are, beside the sidecars, and its own digest finds the duplicates', async () => {
    await makePool();
    await fs.writeFile(join(root, 'references/lee2021.pdf'), '%PDF-1.4 another paper');
    await fs.writeFile(join(root, 'references/again.pdf'), PDF);
    await fs.writeFile(join(root, 'references/again.json'), JSON.stringify({ ...REFERENCES.smith2019, sources: ['reports/d'] }));
    const app = await polytag({
      data: { seed: { records: [], spaces: { topics: { nodes: [], edges: [] }, sources: { nodes: [], edges: [] } } } },
      spaces: { topics: { profile: 'polyhierarchy' }, sources: { profile: 'filesystem' } },
      backend: {
        name: 'bifurcated',
        options: { metadata: { name: 'folder', options: { root, path: 'references/{id}.json' } }, content: { name: 'fs', options: { root, paths: { pdf: 'references/{id}.pdf' } } } },
      },
    });
    const errors: Error[] = [];
    const opened = await app.open(document.createElement('div'), {
      env: { fs } as never,
      codec: { grammar: 'sidecars', primary: 'topics', params: { tagsKey: 'topics', spaces: { sources: 'sources' } } },
      onError: (e) => errors.push(e),
    });
    const byHash = new Map<string, string[]>();
    for (const { id } of opened.toSeed().records) {
      const { hash } = (await opened.content!.headContent!(String(id), 'pdf'))!;
      byHash.set(hash!, [...(byHash.get(hash!) ?? []), String(id)]);
    }
    expect([...byHash.values()].filter((ids) => ids.length > 1).map((ids) => ids.sort())).toEqual([['again', 'smith2019']]);
    // a paper fetched again replaces the file itself: no second copy, and the metadata half still reads
    await opened.content!.setContent('lee2021', 'pdf', '%PDF-1.4 a better scan', { mimeType: 'application/pdf' });
    expect(await fs.readFile(join(root, 'references/lee2021.pdf'), 'utf8')).toBe('%PDF-1.4 a better scan');
    opened.model.dispatch('select', { ids: ['lee2021'] });
    opened.model.dispatch('tag-new', { name: 'to-read' });
    await opened.flush();
    expect(JSON.parse(await fs.readFile(join(root, 'references/lee2021.json'), 'utf8')).topics.sort()).toEqual(['ml', 'to-read']);
    expect((await fs.readdir(join(root, 'references'))).sort()).toEqual(['again.json', 'again.pdf', 'lee2021.json', 'lee2021.pdf', 'smith2019.json', 'smith2019.pdf']);
    opened.destroy();
    await opened.flush();
    expect(errors).toEqual([]);
  });

  it('content that could overwrite a sidecar of the metadata half is refused before anything is read or written', async () => {
    await makePool();
    const before = await fs.readFile(join(root, 'references/smith2019.json'), 'utf8');
    const linked = `${root}-linked`;
    if (process.platform !== 'win32') await fs.symlink(root, linked);
    const folder = { name: 'folder', options: { root, path: 'references/{id}.json' } };
    const oneFile = { name: 'fs', options: { path: join(root, 'references/smith2019.json') } };
    const linkedFile = { name: 'fs', options: { path: join(root, 'index.json') } };
    if (process.platform !== 'win32') await fs.symlink(oneFile.options.path, linkedFile.options.path);
    if (process.platform !== 'win32') await fs.symlink(root, join(root, 'in'));
    const inMeta = { name: 'fs', options: { path: join(root, '.meta/smith2019/pdf.json') } };
    const clashes: [typeof folder | typeof oneFile, string, string][] = [
      [folder, root, 'references/{id}.json'],
      [folder, root, 'references/{id}'],
      [folder, `${root}/references/`, '{id}.JSON'],
      [folder, `${root}/.//references/.`, '{id}.json'],
      [folder, relative(process.cwd(), root), 'references/{id}.json'],
      ...(process.platform !== 'win32' ? [[folder, linked, 'references/{id}.json'] as [typeof folder, string, string]] : []),
      [oneFile, root, 'references/{id}'],
      [folder, `${root}/nope/../references`, '{id}.json'],
      ...(process.platform !== 'win32' ? [[folder, `${root}/nope/../in/references`, '{id}.json'] as [typeof folder, string, string]] : []), // `in` is a link
      ...(process.platform !== 'win32' ? [[linkedFile, root, 'references/{id}.json'] as [typeof oneFile, string, string]] : []),
      [inMeta, root, 'references/{id}.pdf'], // where a sidecar of the content goes
    ];
    for (const [metadata, contentRoot, pdf] of clashes) {
      const app = await polytag({
        data: { seed: { records: [], spaces: { topics: { nodes: [], edges: [] } } } },
        spaces: { topics: { profile: 'polyhierarchy' } },
        backend: { name: 'bifurcated', options: { metadata, content: { name: 'fs', options: { root: contentRoot, paths: { pdf } } } } },
      });
      await expect(app.open(document.createElement('div'), { env: { fs } as never, codec: { grammar: 'sidecars', primary: 'topics', params: { tagsKey: 'topics' } } }), `${contentRoot} ${pdf}`).rejects.toThrow(/can be one of the metadata's files/);
    }
    expect(await fs.readFile(join(root, 'references/smith2019.json'), 'utf8')).toBe(before);
  });

  it.todo("merge the duplicates' memberships into one record: needs `mergeItems` in a published @zodal/groups-collection (i2mint/zodal-groups#73 is done on main, not yet released)");
});
