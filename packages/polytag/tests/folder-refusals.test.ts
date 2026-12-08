import { mkdtemp, readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BackendRefusedError, createBackend, defaultBackends } from '../src/backends/index.js';
import { foldPath } from '../src/internal/paths.js';

const open = async (files: Record<string, string>, options: Record<string, unknown> = {}) => {
  const root = await mkdtemp(join(tmpdir(), 'polytag-'));
  await mkdir(join(root, 'items'), { recursive: true });
  for (const [path, text] of Object.entries(files)) await writeFile(join(root, path), text);
  const store = createBackend(defaultBackends(), 'folder', { root, path: 'items/{id}.json', ...options }, { fs });
  return { root, store: await store };
};

describe('folder backend refusals', () => {
  it('says a refused removal will be refused again', async () => {
    const { store } = await open({ 'items/a.json': '{"n":1}' });
    await store.load();
    await expect(store.save({})).rejects.toBeInstanceOf(BackendRefusedError);
  });

  it('renames a file whose name changes only in letter case', async () => {
    const { root, store } = await open({ 'items/Noon.json': '{"n":1}' }, { removed: 'delete' });
    await store.load();
    await store.save({ 'items/noon.json': { n: 2 } });
    expect(await readdir(join(root, 'items'))).toEqual(['noon.json']);
    expect(JSON.parse(await readFile(join(root, 'items/noon.json'), 'utf8'))).toEqual({ n: 2 });
  });

  it('refuses two files one disk cannot hold apart', async () => {
    const { store } = await open({});
    await store.load();
    await expect(store.save({ 'items/caf\u00e9.json': {}, 'items/cafe\u0301.json': {} })).rejects.toBeInstanceOf(BackendRefusedError);
    expect(foldPath('A/ς')).toBe(foldPath('a/σ'));
  });

  it.each(['0.10000000000000001', '1e400', '3.14159265358979323846', '1e-400', '12345678901234567890'])('refuses to load %s', async (n) => {
    const { store } = await open({ 'items/a.json': `{"n":${n}}` });
    await expect(store.load()).rejects.toThrow('written back exactly');
  });

  it.each(['9007199254740992', '100000000000000000000', '0.1', '-0.0', '1.00000000000000000000', '1e300', '"1e400"', '9007199254740991'])('loads %s', async (n) => {
    const { store } = await open({ 'items/a.json': `{"n":${n}}` });
    await expect(store.load()).resolves.toBeDefined();
  });

  it('keeps the content under its name when the write after a respelling fails', async () => {
    const { root } = await open({ 'items/Noon.json': '{"n":1}' });
    let fail = false;
    const flaky = { ...fs, writeFile: (...a: Parameters<typeof fs.writeFile>) => (fail ? Promise.reject(new Error('disk full')) : fs.writeFile(...a)) };
    const store = await createBackend(defaultBackends(), 'folder', { root, path: 'items/{id}.json', removed: 'delete' }, { fs: flaky });
    await store.load();
    fail = true;
    await expect(store.save({ 'items/noon.json': { n: 2 } })).rejects.toThrow('disk full');
    expect(await readdir(join(root, 'items'))).toEqual(['noon.json']);
    fail = false;
    await store.save({ 'items/noon.json': { n: 2 } });
    expect(JSON.parse(await readFile(join(root, 'items/noon.json'), 'utf8'))).toEqual({ n: 2 });
  });
});
