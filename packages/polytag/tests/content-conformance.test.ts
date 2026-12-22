/**
 * The content conformance table (i2mint/polytag#67): every content store (the in-memory one, the `fs` one over a
 * real folder, and a zodal blob provider through `contentFromProviderDescriptor`) is held to the same
 * behaviour, by record id and field. A store joins by being added to {@link STORES}.
 */
import { createInMemoryBlobProvider } from '@zodal/store';
import { defineProviderDescriptor } from '@zodal/store/descriptor';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import * as fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createBackend, defaultContentBackends, listBackends, type ContentStore } from '../src/backends/index.js';
import { contentFromProviderDescriptor } from '../src/providers/index.js';

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true }); // test-made temp folders (not the owner's files)
});
const tempRoot = async () => {
  const d = await mkdtemp(join(tmpdir(), 'polytag-content-'));
  dirs.push(d);
  return d;
};

const blobs = defineProviderDescriptor({ name: 'blobs', label: 'blobs', source: { module: '@zodal/store', export: 'createInMemoryBlobProvider' }, runtime: 'any', options: z.object({}), create: () => createInMemoryBlobProvider([]) });

const STORES: readonly [string, () => Promise<ContentStore>][] = [
  ['inMemory', () => createBackend(defaultContentBackends(), 'inMemory', {}, {})],
  ['fs', async () => createBackend(defaultContentBackends(), 'fs', { root: await tempRoot() }, { fs: fsp as never })],
  ['zodal blob provider', async () => {
    const adapted = contentFromProviderDescriptor(blobs);
    return adapted.create(adapted.parse({}), {});
  }],
];

const textOf = async (x: unknown): Promise<string> => (typeof x === 'string' ? x : x instanceof Blob ? x.text() : new TextDecoder().decode(x as Uint8Array));

describe.each(STORES)('content conformance: %s', (_name, make) => {
  it('stores by record id and field and reads it back', async () => {
    const store = await make();
    const ref = await store.setContent('d1', 'body', 'héllo', { mimeType: 'text/plain' });
    expect(ref).toMatchObject({ _tag: 'ContentRef', itemId: 'd1', field: 'body', mimeType: 'text/plain' });
    expect(await textOf(await store.getContent('d1', 'body'))).toBe('héllo');
    await store.setContent('d1', 'pdf', new Uint8Array([1, 2, 3]), { mimeType: 'application/pdf' });
    const bytes = new Uint8Array(await new Blob([(await store.getContent('d1', 'pdf')) as BlobPart]).arrayBuffer());
    expect([...bytes]).toEqual([1, 2, 3]);
    expect(await textOf(await store.getContent('d1', 'body'))).toBe('héllo'); // another field is another file
  });

  it('a write replaces what is there; a missing field rejects; head says what is there without the bytes', async () => {
    const store = await make();
    await store.setContent('d1', 'body', 'first');
    await store.setContent('d1', 'body', 'second, longer');
    expect(await textOf(await store.getContent('d1', 'body'))).toBe('second, longer');
    await expect(store.getContent('d2', 'body')).rejects.toThrow();
    expect(await store.headContent!('d1', 'nope')).toBeNull();
    expect(await store.headContent!('d1', 'body')).toMatchObject({ itemId: 'd1', field: 'body', size: 14 });
  });
});

describe.each(STORES)('content conformance (ifAbsent): %s', (_name, make) => {
  it('ifAbsent keeps what is stored and answers with its reference', async () => {
    const store = await make();
    await store.setContent('d1', 'body', 'first');
    expect(await store.setContent('d1', 'body', 'second, longer', { ifAbsent: true })).toMatchObject({ size: 5 });
    expect(await textOf(await store.getContent('d1', 'body'))).toBe('first');
    expect(await store.setContent('d1', 'other', 'x', { ifAbsent: true })).toMatchObject({ size: 1 });
    await store.setContent('d1', 'race', '', { mimeType: 'application/x-test' }).catch(() => {});
  });
});

/** The folder name an id gets: asked of the store itself by writing one item and listing the root. */
const segmentOf = (id: string): string => {
  const enc = encodeURIComponent(id).replace(/[*!'()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return enc.split(/(%[0-9A-F]{2})/).map((p, i) => (i % 2 ? p : p.replace(/[A-Z]/g, (c) => `^${c.toLowerCase()}`))).join('').replace(/^\./, '%2E').replace(/\.$/, '%2E');
};

/** What the `fs` store gives as `hash` when no other was recorded. */
const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

describe('the fs content backend', () => {
  const open = async (options: Record<string, unknown> = {}) => {
    const root = await tempRoot();
    return { root, store: await createBackend(defaultContentBackends(), 'fs', { root, ...options }, { fs: fsp as never }) };
  };

  it('is listed only where there is a file system, and refuses unknown options', async () => {
    expect(listBackends(defaultContentBackends(), {}).map((d) => d.name)).toEqual(['inMemory']);
    expect(listBackends(defaultContentBackends(), { fs: fsp as never }).map((d) => d.name)).toEqual(['inMemory', 'fs']);
    await expect(createBackend(defaultContentBackends(), 'fs', { root: '/x', nope: 1 }, { fs: fsp as never })).rejects.toThrow(/fs/);
    await expect(createBackend(defaultContentBackends(), 'fs', { root: '/x' }, {})).rejects.toThrow(/not available/);
  });

  it('no id or field can step outside the root', async () => {
    const { root, store } = await open();
    for (const evil of ['../escape', '..', '.', 'a/b', 'a\\b', '/abs', 'C:\\x', 'a\0b', '.hidden', '%2e%2e']) {
      await store.setContent(evil, 'f', 'in');
      await store.setContent('i', evil, 'in');
      expect(await textOf(await store.getContent(evil, 'f'))).toBe('in');
      expect(await textOf(await store.getContent('i', evil))).toBe('in');
    }
    // one folder per id, directly under the root, and nothing else
    const expected = ['../escape', '..', '.', 'a/b', 'a\\b', '/abs', 'C:\\x', 'a\0b', '.hidden', '%2e%2e', 'i'].map(segmentOf).sort();
    expect((await readdir(root)).sort()).toEqual([...new Set(expected)].sort());
    expect(await readdir(join(root, '..')).then((names) => names.includes('escape'))).toBe(false);
    await expect(store.setContent('', 'f', 'x')).rejects.toThrow(/empty/);
  });

  it('leaves no temp file behind, and a failed ifAbsent leaves none either', async () => {
    const { root, store } = await open();
    await store.setContent('d', 'f', 'a');
    await store.setContent('d', 'f', 'b', { ifAbsent: true });
    await store.setContent('d', 'g', 'c');
    const names = [...(await readdir(join(root, 'd'))), ...(await readdir(join(root, 'd', '.meta')))];
    expect(names.filter((n) => n.startsWith('.tmp-'))).toEqual([]);
  });

  it('records mime type and hash in a sidecar, and head works without it', async () => {
    const { root, store } = await open();
    await store.setContent('d', 'f', new Uint8Array([1, 2]), { mimeType: 'image/png', hash: 'h' });
    expect(await store.headContent!('d', 'f')).toEqual({ _tag: 'ContentRef', itemId: 'd', field: 'f', mimeType: 'image/png', size: 2, hash: 'h' });
    await fsp.rm(join(root, 'd', '.meta'), { recursive: true }); // a write that stopped between the two files
    expect(await store.headContent!('d', 'f')).toEqual({ _tag: 'ContentRef', itemId: 'd', field: 'f', size: 2, hash: sha256(new Uint8Array([1, 2])) });
  });

  it('getUrl is null unless asked for file: URLs', async () => {
    const plain = await open();
    await plain.store.setContent('d', 'f', 'x');
    expect(await plain.store.getUrl!('d', 'f')).toBeNull();
    const urls = await open({ fileUrls: true });
    await urls.store.setContent('d', 'f', 'x');
    expect(await urls.store.getUrl!('d', 'f')).toBe(`file://${join(urls.root, 'd', 'f')}`);
    expect(await urls.store.getUrl!('d', 'missing')).toBeNull();
  });

  it('gives its own digest as the hash, unless the caller gave one', async () => {
    for (const verifyContent of [true, false]) {
      const { root, store } = await open({ verifyContent });
      expect((await store.setContent('d', 'f', 'abc')).hash).toBe(sha256('abc'));
      expect((await store.headContent!('d', 'f'))!.hash).toBe(sha256('abc'));
      expect((await store.setContent('d', 'g', 'abc', { hash: 'mine' })).hash).toBe('mine');
      expect((await store.headContent!('d', 'g'))!.hash).toBe('mine');
      await fsp.writeFile(join(root, 'd', 'h'), 'abc'); // written by someone else
      expect((await store.headContent!('d', 'h'))!.hash).toBe(verifyContent ? sha256('abc') : undefined);
    }
  });

  it('paths: the files where they already are, ids as they are, sidecars out of the way', async () => {
    const { root, store } = await open({ paths: { pdf: 'references/{id}.pdf', notes: 'notes/{id}/text.txt' }, fileUrls: true });
    await fsp.mkdir(join(root, 'references'));
    await fsp.writeFile(join(root, 'references', 'Smith 2019.pdf'), 'a paper');
    expect(await store.headContent!('Smith 2019', 'pdf')).toEqual({ _tag: 'ContentRef', itemId: 'Smith 2019', field: 'pdf', size: 7, hash: sha256('a paper') });
    expect(await textOf(await store.getContent('Smith 2019', 'pdf'))).toBe('a paper');
    expect(await store.getUrl!('Smith 2019', 'pdf')).toMatch(/references\/Smith%202019\.pdf$/);
    expect(await store.setContent('Smith 2019', 'pdf', 'other', { ifAbsent: true })).toMatchObject({ size: 7 }); // what is there stays
    await store.setContent('lee', 'pdf', 'another', { mimeType: 'application/pdf' });
    await store.setContent('lee', 'notes', 'read it');
    expect((await readdir(join(root, 'references'))).sort()).toEqual(['Smith 2019.pdf', 'lee.pdf']);
    expect(await fsp.readFile(join(root, 'notes/lee/text.txt'), 'utf8')).toBe('read it');
    expect((await readdir(root)).sort()).toEqual(['.meta', 'notes', 'references']);
    expect(await store.headContent!('lee', 'pdf')).toMatchObject({ mimeType: 'application/pdf', size: 7 });
    expect(await store.headContent!('nobody', 'pdf')).toBeNull();
  });

  it('paths: refuses an id that leaves its place, a field with no path, and templates that cannot work', async () => {
    const { root, store } = await open({ paths: { pdf: 'references/{id}/paper.pdf' } });
    for (const evil of ['', '.', '..', '../x', 'a/../../x', '/abs', 'a//b', 'a\\b', 'a\0b']) {
      await expect(store.setContent(evil, 'pdf', 'x'), evil).rejects.toThrow(/cannot be part of the path/);
      await expect(store.getContent(evil, 'pdf'), evil).rejects.toThrow(/cannot be part of the path/);
    }
    const hidden = await open({ paths: { pdf: '{id}/pdf.json' } });
    await expect(hidden.store.setContent('.META', 'pdf', 'x')).rejects.toThrow(/cannot be part of the path/); // where the sidecars are
    await expect(store.setContent('a', 'cover', 'x')).rejects.toThrow(/no path for the field "cover".*"pdf"/);
    await expect(store.setContent('a', 'toString', 'x')).rejects.toThrow(/no path for the field/);
    expect(await readdir(root)).toEqual([]);
    for (const paths of [{}, { pdf: 'x.pdf' }, { pdf: '../{id}.pdf' }, { pdf: '/{id}.pdf' }, { pdf: '{id}/{id}.pdf' }, { a: 'x/{id}', b: 'X/{id}' }, { a: 'x/{id}', b: 'x/{id}.pdf' }, { a: '{id}.pdf', b: 'notes/{id}.pdf' }, { a: '.META/{id}.pdf' }]) await expect(open({ paths })).rejects.toThrow(/paths/);
  });

  it('paths: a file someone else wrote is answered at once, keeps its permissions, and a folder is no content', async () => {
    const { root, store } = await open({ paths: { pdf: '{id}' } });
    const file = join(root, 'a.pdf');
    await fsp.writeFile(file, 'theirs', { mode: 0o600 });
    const old = new Date(Date.now() - 60_000);
    await fsp.utimes(file, old, old);
    const from = performance.now();
    for (let i = 0; i < 20; i++) expect(await store.setContent('a.pdf', 'pdf', 'mine', { ifAbsent: true })).toMatchObject({ size: 6 });
    expect(performance.now() - from).toBeLessThan(2_000); // waiting 200 ms each for a sidecar that never comes takes over 4 s
    await store.setContent('a.pdf', 'pdf', 'mine');
    if (process.platform !== 'win32') expect((await fsp.stat(file)).mode & 0o777).toBe(0o600);
    await fsp.mkdir(join(root, 'folder'));
    expect(await store.headContent!('folder', 'pdf')).toBeNull();
    expect(await store.headContent!('a.pdf/inside', 'pdf')).toBeNull();
    await expect(store.setContent('folder', 'pdf', 'x', { ifAbsent: true })).rejects.toThrow(/a folder is where the file/);
    await expect(store.setContent('.meta', 'pdf', 'x')).rejects.toThrow(/cannot be part of the path/);
  });

  it('a file too large to read has no hash of ours, only one the caller gave', async () => {
    const root = await tempRoot();
    const tooLarge = Object.assign(new Error('too large'), { code: 'ERR_FS_FILE_TOO_LARGE' });
    const fs = { ...fsp, readFile: (path: string) => (path.endsWith('.json') ? fsp.readFile(path) : Promise.reject(tooLarge)) };
    const store = await createBackend(defaultContentBackends(), 'fs', { root }, { fs: fs as never });
    await store.setContent('d', 'f', 'abc', { mimeType: 'video/mp4' });
    await store.setContent('d', 'g', 'abc', { hash: 'mine' });
    expect(await store.headContent!('d', 'f')).toEqual({ _tag: 'ContentRef', itemId: 'd', field: 'f', mimeType: 'video/mp4', size: 3 });
    expect((await store.headContent!('d', 'g'))!.hash).toBe('mine');
  });

  it('refuses a stream, and says to read it first', async () => {
    const { store } = await open();
    await expect(store.setContent('d', 'f', new ReadableStream())).rejects.toThrow(/stream/);
  });

  it('ids differing only in case are two files, and Windows device names and trailing dots are escaped', async () => {
    const { root, store } = await open();
    await store.setContent('Ab', 'f', 'upper');
    await store.setContent('aB', 'f', 'mixed');
    expect(await textOf(await store.getContent('Ab', 'f'))).toBe('upper');
    expect(await textOf(await store.getContent('aB', 'f'))).toBe('mixed');
    await store.setContent('con', 'f', 'x');
    await store.setContent('a.', 'f', 'dot');
    await store.setContent('a', 'f', 'plain');
    expect(await textOf(await store.getContent('a.', 'f'))).toBe('dot');
    expect((await readdir(root)).filter((n) => /^(con|a\.)$/.test(n))).toEqual([]);
  });

  it('a very long id or field fits the file system, and two long names with one prefix differ', async () => {
    const { store } = await open();
    const long = (tail: string) => 'é'.repeat(300) + tail;
    await store.setContent(long('1'), long('f'), 'one');
    await store.setContent(long('2'), long('f'), 'two');
    expect(await textOf(await store.getContent(long('1'), long('f')))).toBe('one');
    expect(await textOf(await store.getContent(long('2'), long('f')))).toBe('two');
  });

  it('a sidecar left by an older write does not speak for new bytes', async () => {
    const { root, store } = await open();
    await store.setContent('d', 'f', 'old bytes', { mimeType: 'image/png', hash: 'H-old' });
    await fsp.writeFile(join(root, 'd', 'f'), 'new'); // a crash after the content moved, before the sidecar
    expect(await store.headContent!('d', 'f')).toEqual({ _tag: 'ContentRef', itemId: 'd', field: 'f', size: 3, hash: sha256('new') });
  });

  it('a sidecar left by a same-size write does not speak for new bytes', async () => {
    const { root, store } = await open();
    await store.setContent('d', 'f', 'old', { mimeType: 'image/png', hash: 'H-old' });
    await fsp.writeFile(join(root, 'd', 'f'), 'new'); // a crash after the content moved, before the sidecar; same size
    expect(await store.headContent!('d', 'f')).toEqual({ _tag: 'ContentRef', itemId: 'd', field: 'f', size: 3, hash: sha256('new') });
  });

  it('two same-size writers crossing leave a sidecar that matches the bytes or none', async () => {
    const { root, store } = await open();
    await store.setContent('d', 'f', 'aaa', { mimeType: 'm/a', hash: 'A' });
    const sidecarA = await fsp.readFile(join(root, 'd', '.meta', 'f.json'));
    await store.setContent('d', 'f', 'bbb', { mimeType: 'm/b', hash: 'B' });
    await fsp.writeFile(join(root, 'd', '.meta', 'f.json'), sidecarA); // A's sidecar lands last: A's metadata, B's bytes
    expect(await store.headContent!('d', 'f')).toEqual({ _tag: 'ContentRef', itemId: 'd', field: 'f', size: 3, hash: sha256('bbb') });
  });

  it('a sidecar from before digests keeps the size-only check', async () => {
    const { root, store } = await open();
    await store.setContent('d', 'f', 'abc', { mimeType: 'text/x', hash: 'h' });
    await fsp.writeFile(join(root, 'd', '.meta', 'f.json'), JSON.stringify({ size: 3, mimeType: 'text/x', hash: 'h' }));
    expect(await store.headContent!('d', 'f')).toMatchObject({ mimeType: 'text/x', hash: 'h' });
  });

  it('verifyContent: false trusts the size alone', async () => {
    const { root, store } = await open({ verifyContent: false });
    await store.setContent('d', 'f', 'old', { hash: 'H-old' });
    await fsp.writeFile(join(root, 'd', 'f'), 'new');
    expect((await store.headContent!('d', 'f'))!.hash).toBe('H-old');
  });

  it('parallel ifAbsent writers all get the winner\'s reference, mime type included', async () => {
    const { store } = await open();
    const refs = await Promise.all([1, 2, 3, 4].map((n) => store.setContent('d', 'f', `v${n}`.repeat(n), { mimeType: `m/${n}`, ifAbsent: true })));
    expect(new Set(refs.map((r) => `${r.mimeType}:${r.size}`)).size).toBe(1);
    expect(refs[0]!.mimeType).toMatch(/^m\/\d$/);
  });

  it('gives plain bytes back, and a file: URL with its root escaped', async () => {
    const { store } = await open();
    await store.setContent('d', 'f', 'abc');
    const got = await store.getContent('d', 'f');
    expect(Object.getPrototypeOf(got)).toBe(Uint8Array.prototype);
    const odd = await createBackend(defaultContentBackends(), 'fs', { root: join(await tempRoot(), 'a#b?c'), fileUrls: true }, { fs: fsp as never });
    await odd.setContent('d', 'f', 'x');
    expect(await odd.getUrl!('d', 'f')).toMatch(/a%23b%3Fc\/d\/f$/);
  });
});
