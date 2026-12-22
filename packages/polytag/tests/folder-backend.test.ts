/**
 * The `folder` backend: a document kept as one small JSON file per item, over a real file system in
 * a temporary folder. Tag-agnostic.
 */
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BackendConflictError, createBackend, defaultBackends, defaultContentBackends, listBackends, type BackendEnv } from '../src/backends/index.js';
import { overlap } from '../src/internal/id-template.js';

let root: string;
const env = { fs } as unknown as BackendEnv;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'polytag-folder-'));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const put = async (path: string, text: string) => {
  await fs.mkdir(dirname(join(root, path)), { recursive: true });
  await fs.writeFile(join(root, path), text);
};
const get = (path: string) => fs.readFile(join(root, path), 'utf8');
const open = (options: Record<string, unknown> = {}) => createBackend(defaultBackends(), 'folder', { root, path: 'docs/{id}/meta.json', ...options }, env);
const A = 'docs/a/meta.json';
const B = 'docs/b/meta.json';

describe('folder backend', () => {
  it('is listed only where there is a file system that can list folders', () => {
    expect(listBackends(defaultBackends(), env).map((d) => d.name)).toContain('folder');
    expect(listBackends(defaultBackends(), { fs: {} as never }).map((d) => d.name)).not.toContain('folder');
  });

  it('reads the matching files only: not hidden folders, other names or links', async () => {
    await put(A, '{"tags":["x"]}');
    await put('docs/a/body.md', 'text');
    await put('docs/.bin/meta.json', '{}');
    await put('other/meta.json', '{}');
    await fs.symlink(join(root, 'docs/a'), join(root, 'docs/link'));
    expect(await (await open()).load()).toEqual({ [A]: { tags: ['x'] } });
  });

  it('refuses to write where it would not read back: a hidden folder its templates do not name', async () => {
    const store = await open({ path: '{id}.json', nested: true });
    await store.load();
    await expect(store.save({ '.meta/a/pdf.json': {} })).rejects.toThrow(/hidden folders/);
    await expect(store.save({ 'node_modules/a.json': {} })).rejects.toThrow(/hidden folders/);
    await store.save({ 'x/.a.json': {} });
    expect(Object.keys((await store.load()) as object)).toEqual(['x/.a.json']);
    const named = await open({ path: '.items/{id}.json' });
    await named.load();
    await named.save({ '.items/a.json': {} });
    expect(Object.keys((await named.load()) as object)).toEqual(['.items/a.json']);
    const inside = await open({ path: '{id}/.data/a.json' });
    await expect(inside.save({ 'b/.data/a.json': {} })).rejects.toThrow(/a template that does not go through one/);
  });

  it('reads the files of a further template in a hidden folder below another template', async () => {
    const store = await open({ path: '{id}.json', also: ['.groups/{id}.json'] });
    await store.load();
    await store.save({ 'a.json': {}, '.groups/g.json': {} });
    expect(Object.keys((await store.load()) as object)).toEqual(['.groups/g.json', 'a.json']);
  });

  it("shares a root with the content store's sidecars, unless one could be its file", async () => {
    const content = await createBackend(defaultContentBackends(), 'fs', { root, paths: { pdf: '{id}.pdf' } }, env);
    const clashes = async (name: string, options: Record<string, unknown>) => {
      const store = await createBackend(defaultBackends(), name, options, env);
      return content.files!.some((one) => store.files!.some((other) => overlap(one, other)));
    };
    expect(await clashes('folder', { root, path: '{id}.json', nested: true })).toBe(false);
    expect(await clashes('folder', { root, path: '.meta/{id}.json' })).toBe(false);
    expect(await clashes('folder', { root, path: '.meta/{id}/pdf.json' })).toBe(true);
    expect(await clashes('fs', { path: join(root, '.meta/index.json') })).toBe(false);
    expect(await clashes('fs', { path: join(root, '.meta/a/tags.json') })).toBe(false);
    expect(await clashes('fs', { path: join(root, '.meta/a/pdf.json') })).toBe(true);
  });

  it('takes the files of further templates into the same document', async () => {
    await put(A, '{}');
    await put('groups/g.json', '{"docs":[]}');
    await put('groups/deep/h.json', '{}');
    const store = await open({ also: ['groups/{id}.json'] });
    expect(Object.keys((await store.load()) as object)).toEqual([A, 'groups/g.json']);
    await store.save({ [A]: {}, 'groups/g.json': { docs: ['a'] } });
    expect(JSON.parse(await get('groups/g.json'))).toEqual({ docs: ['a'] });
    await expect(store.save({ 'elsewhere/x.json': {} })).rejects.toThrow(/do not match/);
  });

  it('leaves alone what `ignore` names: not read, written, removed or counted', async () => {
    const pending = 'docs/a.r2026-0b7e/meta.json';
    await put(A, '{"n":1}');
    await put(pending, '{"n":2}');
    await put('docs/draft-x/meta.json', '{}');
    const store = await open({ ignore: ['docs/*.r*-*', 'docs/draft-*'], removed: 'delete', maxFiles: 1 });
    expect(await store.load()).toEqual({ [A]: { n: 1 } });
    await store.save({ [B]: { n: 3 } });
    expect(await get(pending)).toBe('{"n":2}');
    expect(await get('docs/draft-x/meta.json')).toBe('{}');
    // an item that would be hidden at the next load is refused, not lost
    await expect(store.save({ [B]: { n: 3 }, 'docs/draft-y/meta.json': {} })).rejects.toThrow(/docs\/draft-y.*'ignore' names them/);
  });

  it('matches `ignore` segment by segment, a folder with everything in it', async () => {
    const files = ['docs/a/meta.json', 'docs/ab/meta.json', 'docs/aXbXc/meta.json', 'docs/abc/meta.json'];
    for (const f of files) await put(f, '{}');
    const left = async (...ignore: string[]) => Object.keys(((await (await open({ ignore })).load()) ?? {}) as object).sort();
    const without = (...gone: string[]) => files.filter((f) => !gone.includes(f)).sort();
    expect(await left('docs/a')).toEqual(without('docs/a/meta.json'));
    expect(await left('docs/a*b*c')).toEqual(without('docs/aXbXc/meta.json', 'docs/abc/meta.json'));
    expect(await left('docs/ab*b')).toEqual(files.slice().sort()); // the two parts may not overlap
    expect(await left('a*')).toEqual(files.slice().sort()); // from the root, not anywhere
    expect(await left('docs/*/meta.json')).toEqual([]);
    expect(await left('*')).toEqual([]);
    for (const bad of ['', '/docs', '../x', 'docs//a', 'docs/', '**/meta.json']) await expect(open({ ignore: [bad] })).rejects.toThrow(/ignore/);
  });

  it('has nothing to load in an empty folder, and says so when the folder is not there', async () => {
    expect(await (await open()).load()).toBeUndefined();
    await expect((await open({ root: join(root, 'nowhere') })).load()).rejects.toThrow(/no folder at/);
  });

  it('keeps ids free of / unless nested', async () => {
    await put('a.json', '{}');
    await put('src/deep/thing.json', '{}');
    expect(Object.keys((await (await open({ path: '{id}.json' })).load()) as object)).toEqual(['a.json']);
    expect(Object.keys((await (await open({ path: '{id}.json', nested: true })).load()) as object)).toEqual(['a.json', 'src/deep/thing.json']);
  });

  it('writes and deletes nothing through a symlinked folder', async () => {
    const outside = await fs.mkdtemp(join(tmpdir(), 'polytag-outside-'));
    await put(A, '{}');
    await fs.symlink(outside, join(root, 'docs/link'));
    const store = await open();
    await store.load();
    await expect(store.save({ [A]: { n: 1 }, 'docs/link/meta.json': {} })).rejects.toThrow(/symlinked folder/);
    expect(await fs.readdir(outside)).toEqual([]);
    expect(await get(A)).toBe('{}'); // refused before any write
    await fs.rm(outside, { recursive: true, force: true });
  });

  it('does not rewrite a file for the order of its keys, nor change an integer it cannot hold', async () => {
    await put(A, '{"b":1,"a":{"d":2,"c":3}}');
    const store = await open();
    await store.load();
    await store.save({ [A]: { a: { c: 3, d: 2 }, b: 1 } });
    expect(await get(A)).toBe('{"b":1,"a":{"d":2,"c":3}}');
    await put(B, '{"inode":12345678901234567890}');
    await expect((await open()).load()).rejects.toThrow(/too large/);
    await put(B, '{"s":"12345678901234567890","f":1.2345678901234567}');
    await expect((await open()).load()).resolves.toBeDefined();
  });

  it('writes only what changed, creating folders, and leaves no temporary file', async () => {
    await put(A, '{"tags":["x"]}');
    await put(B, '{"tags":[]}');
    const store = await open();
    await store.load();
    await store.save({ [A]: { tags: ['x'] }, [B]: { tags: ['y'] }, 'docs/c/meta.json': { tags: [] } });
    expect(await get(A)).toBe('{"tags":["x"]}'); // untouched: its own bytes
    expect(JSON.parse(await get(B))).toEqual({ tags: ['y'] });
    expect(JSON.parse(await get('docs/c/meta.json'))).toEqual({ tags: [] });
    expect(await fs.readdir(join(root, 'docs/b'))).toEqual(['meta.json']);
  });

  it('refuses the whole save when a file it would change moved', async () => {
    await put(A, '{"n":1}');
    await put(B, '{"n":1}');
    const store = await open();
    await store.load();
    await put(B, '{"n":9}');
    await expect(store.save({ [A]: { n: 2 }, [B]: { n: 2 } })).rejects.toThrow(BackendConflictError);
    expect(await get(A)).toBe('{"n":1}');
    expect(await get(B)).toBe('{"n":9}');
  });

  it('does not overwrite a file it never saw', async () => {
    const store = await open();
    await store.load();
    await put(A, '{"theirs":true}');
    await expect(store.save({ [A]: {} })).rejects.toThrow(BackendConflictError);
  });

  it('deletes a file only when told it may', async () => {
    await put(A, '{}');
    await put(B, '{}');
    const careful = await open();
    await careful.load();
    await expect(careful.save({ [A]: {} })).rejects.toThrow(/would be removed/);
    expect(await get(B)).toBe('{}');
    const allowed = await open({ removed: 'delete' });
    await allowed.load();
    await allowed.save({ [A]: {} });
    await expect(get(B)).rejects.toThrow(/ENOENT/);
  });

  it('lets a file it created go again, and no other', async () => {
    await put(A, '{}');
    const careful = await open();
    await careful.load();
    await careful.save({ [A]: {}, [B]: { n: 1 } });
    await careful.save({ [A]: {} }); // undo of "new item"
    await expect(get(B)).rejects.toThrow(/ENOENT/);
    await expect(careful.save({})).rejects.toThrow(/would be removed/);
    expect(await get(A)).toBe('{}');
  });

  it('writes nowhere but where the template says', async () => {
    const store = await open();
    await store.load();
    for (const path of ['../out.json', 'docs/../meta.json', 'docs/a/other.json', '/etc/x', 'records']) {
      await expect(store.save({ [path]: {} })).rejects.toThrow(/do not match/);
    }
    await expect(open({ path: '../{id}.json' })).rejects.toThrow(/relative/);
  });

  it('names the file that is not JSON', async () => {
    await put(A, 'nope');
    await expect((await open()).load()).rejects.toThrow(/docs\/a\/meta\.json" is not JSON/);
  });
});
