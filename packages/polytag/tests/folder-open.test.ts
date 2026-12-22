/**
 * `app.open` over files already on disk: the `folder` backend with the `sidecars` codec
 * (the layouts of i2mint/polytag#7 and #8).
 *
 * @vitest-environment jsdom
 */
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { polytag } from '../src/index.js';

let root: string;
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('app.open over a folder it cannot use', () => {
  it('never saves over it, even with replace and delete', async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'polytag-open-'));
    for (const [id, text] of [['a', '{"tags":[]}'], ['c', '[1,2]']] as const) {
      await fs.mkdir(join(root, `docs/${id}`), { recursive: true });
      await fs.writeFile(join(root, `docs/${id}/meta.json`), text);
    }
    const app = await polytag({
      data: { seed: { records: [], spaces: { groups: { nodes: [], edges: [] } } } },
      backend: { name: 'folder', options: { root, path: 'docs/{id}/meta.json', removed: 'delete' } },
    });
    const opened = await app.open(document.createElement('div'), { env: { fs } as never, codec: { grammar: 'sidecars' }, onInvalidStored: 'replace', onError: () => {} });
    expect(opened.readOnly).toBe(true);
    opened.model.dispatch('create-item', {});
    opened.destroy();
    await opened.flush();
    expect((await fs.readdir(join(root, 'docs'))).sort()).toEqual(['a', 'c']);
    expect(await fs.readFile(join(root, 'docs/c/meta.json'), 'utf8')).toBe('[1,2]');
  });
});

describe('app.open over a folder of sidecars', () => {
  it('reads one file as one item by the backend template, and saves a tag back to it', async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'polytag-open-'));
    await fs.mkdir(join(root, 'docs/d1'), { recursive: true });
    await fs.writeFile(join(root, 'docs/d1/meta.json'), '{"tags":["review"],"source":"a"}');
    const app = await polytag({
      data: { seed: { records: [], spaces: { groups: { nodes: [], edges: [] } } } },
      backend: { name: 'folder', options: { root, path: 'docs/{id}/meta.json' } },
    });
    const errors: Error[] = [];
    const opened = await app.open(document.createElement('div'), { env: { fs } as never, codec: { grammar: 'sidecars' }, onError: (e) => errors.push(e) });

    expect(errors).toEqual([]);
    expect(opened.readOnly).toBe(false);
    expect(opened.toSeed().records.map((r) => r.id)).toEqual(['d1']);

    opened.model.dispatch('select', { ids: ['d1'] });
    opened.model.dispatch('tag-new', { name: 'urgent' });
    await opened.flush();
    opened.destroy();
    await opened.flush();
    expect(errors).toEqual([]);
    expect(JSON.parse(await fs.readFile(join(root, 'docs/d1/meta.json'), 'utf8'))).toEqual({ source: 'a', tags: ['review', 'urgent'] });
  });
});

describe('app.open over item files and group files', () => {
  it('keeps both: a tag goes to the item file, a membership to the group file', async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'polytag-open-'));
    await fs.mkdir(join(root, 'docs/d1'), { recursive: true });
    await fs.mkdir(join(root, 'groups'), { recursive: true });
    await fs.writeFile(join(root, 'docs/d1/meta.json'), '{"tags":["review"]}');
    await fs.writeFile(join(root, 'groups/morning.json'), '{"docs":["d1"]}');
    await fs.writeFile(join(root, 'groups/empty.json'), '{"id":"empty","label":"Empty","docs":[]}');
    const app = await polytag({
      data: { seed: { records: [], spaces: { tags: { nodes: [], edges: [] } } } },
      backend: { name: 'folder', options: { root, path: 'docs/{id}/meta.json', also: ['groups/{id}.json'] } },
    });
    const errors: Error[] = [];
    const opened = await app.open(document.createElement('div'), {
      env: { fs } as never,
      codec: { grammar: 'sidecars', primary: 'tags', params: { members: { path: 'groups/{id}.json', key: 'docs' } } },
      onError: (e) => errors.push(e),
    });
    expect(errors).toEqual([]);
    expect(Object.keys(opened.toSeed().spaces).sort()).toEqual(['groups', 'tags']);
    opened.model.dispatch('select', { ids: ['d1'] });
    opened.model.dispatch('tag-new', { name: 'urgent' });
    await opened.flush();
    opened.destroy();
    await opened.flush();
    expect(errors).toEqual([]);
    expect(JSON.parse(await fs.readFile(join(root, 'docs/d1/meta.json'), 'utf8'))).toEqual({ tags: ['review', 'urgent'] });
    expect(await fs.readFile(join(root, 'groups/morning.json'), 'utf8')).toBe('{"docs":["d1"]}');
    expect(await fs.readFile(join(root, 'groups/empty.json'), 'utf8')).toBe('{"id":"empty","label":"Empty","docs":[]}');
  });
});

describe('app.open over files that carry their own id (#107)', () => {
  it.each([['no param', {}], ['writeId: undefined', { writeId: undefined }]])('keeps it in the file changed, and leaves the others (%s)', async (_what, params) => {
    root = await fs.mkdtemp(join(tmpdir(), 'polytag-open-'));
    await fs.mkdir(join(root, 'groups'));
    const files = { 'a.json': { uid: 'a', tags: ['x'] }, 'b.json': { uid: 'b', tags: [] }, 'groups/g.json': { members: ['a'] } };
    for (const [path, value] of Object.entries(files)) await fs.writeFile(join(root, path), JSON.stringify(value));
    const app = await polytag({ data: { seed: { records: [], spaces: { tags: { nodes: [], edges: [] } } } }, backend: { name: 'folder', options: { root, also: ['groups/{id}.json'] } } });
    const errors: Error[] = [];
    const opened = await app.open(document.createElement('div'), {
      env: { fs } as never,
      codec: { grammar: 'sidecars', primary: 'tags', params: { idKey: 'uid', members: { path: 'groups/{id}.json' }, ...params } },
      onError: (e) => errors.push(e),
    });
    expect(opened.readOnly).toBe(false);
    opened.model.dispatch('select', { ids: ['a'] });
    opened.model.dispatch('tag-new', { name: 'urgent' });
    await opened.flush();
    opened.destroy();
    await opened.flush();
    expect(errors).toEqual([]);
    expect(JSON.parse(await fs.readFile(join(root, 'a.json'), 'utf8'))).toEqual({ uid: 'a', tags: ['x', 'urgent'] });
    expect(await fs.readFile(join(root, 'b.json'), 'utf8')).toBe('{"uid":"b","tags":[]}');
  });
});

describe('app.open after a conflict, and over a layout it cannot write back', () => {
  const start = async (files: Record<string, string>) => {
    root = await fs.mkdtemp(join(tmpdir(), 'polytag-open-'));
    for (const [path, text] of Object.entries(files)) await fs.writeFile(join(root, path), text);
    const app = await polytag({ data: { seed: { records: [], spaces: { groups: { nodes: [], edges: [] } } } }, backend: { name: 'folder', options: { root } } });
    const errors: Error[] = [];
    const el = document.createElement('div');
    const opened = await app.open(el, { env: { fs } as never, codec: { grammar: 'sidecars' }, onError: (e) => errors.push(e) });
    const tag = async (id: string, name: string) => {
      opened.model.dispatch('select', { ids: [id] });
      opened.model.dispatch('tag-new', { name });
      await opened.flush();
    };
    return { opened, errors, tag, el };
  };

  it('says it is conflicted, reports once and saves nothing more', async () => {
    const { opened, errors, tag, el } = await start({ 'a.json': '{"tags":[]}', 'b.json': '{"tags":[]}' });
    expect(opened.conflicted).toBe(false);
    await fs.writeFile(join(root, 'a.json'), '{"tags":["theirs"]}');
    await tag('a', 'mine');
    expect(opened.conflicted).toBe(true);
    await tag('b', 'later');
    expect(opened.toSeed().spaces.groups!.nodes.map((n) => n.id)).not.toContain('later'); // not taken
    expect(opened.model.commands().find((c) => c.id === 'tag-new')).toMatchObject({ enabled: false, reason: expect.stringContaining('open it again') });
    expect(opened.model.commands().find((c) => c.id === 'set-filter')!.enabled).toBe(true);
    expect(opened.model.dispatch('revert', { inverse: {} }).ok).toBe(false);
    opened.model.dispatch('select', { ids: ['b'] });
    for (const control of el.querySelectorAll<HTMLButtonElement>('[data-tag], [data-add] input, [data-add] button')) expect(control.disabled).toBe(true);
    opened.destroy();
    await opened.flush();
    expect(errors.map((e) => e.name)).toEqual(['BackendConflictError']);
    expect(await fs.readFile(join(root, 'a.json'), 'utf8')).toBe('{"tags":["theirs"]}');
    expect(await fs.readFile(join(root, 'b.json'), 'utf8')).toBe('{"tags":[]}');
  });

  it('turns a delete down up front when the folder removes nothing', async () => {
    const { opened, errors, tag } = await start({ 'a.json': '{"tags":[]}', 'b.json': '{"tags":[]}' });
    opened.model.dispatch('select', { ids: ['a'] });
    expect(opened.model.dispatch('delete', {}).ok).toBe(false);
    expect(opened.toSeed().records.map((r) => r.id)).toContain('a');
    await tag('b', 'later');
    expect(errors).toEqual([]);
    expect(opened.conflicted).toBe(false);
    expect(await fs.readFile(join(root, 'b.json'), 'utf8')).toContain('later');
    opened.destroy();
  });

  it('opens read-only, showing the data, when an item has the name of a tag', async () => {
    const { opened, errors } = await start({ 'a.json': '{"tags":["b"],"note":"n"}', 'b.json': '{"tags":[],"note":"m"}' });
    expect(opened.readOnly).toBe(true);
    expect(opened.toSeed().records.length).toBeGreaterThan(0);
    expect(errors[0]!.message).toMatch(/opened read-only/);
    opened.model.dispatch('select', { ids: ['a'] });
    expect(opened.model.dispatch('tag-new', { name: 'x' }).messages[0]!.text).toMatch(/read-only/);
    opened.destroy();
  });
});

describe('app.open: renaming a tag in the files', () => {
  it('writes the new name, and refuses a separate label the layout cannot hold', async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'polytag-open-'));
    await fs.writeFile(join(root, 'a.json'), '{"tags":["review"]}');
    const app = await polytag({ data: { seed: { records: [], spaces: { groups: { nodes: [], edges: [] } } } }, backend: { name: 'folder', options: { root } } });
    const errors: Error[] = [];
    const opened = await app.open(document.createElement('div'), { env: { fs } as never, codec: { grammar: 'sidecars' }, onError: (e) => errors.push(e) });
    expect(opened.model.dispatch('rename-group', { group: 'review', name: 'Soon', by: 'label' }).ok).toBe(false);
    expect(opened.model.dispatch('rename-group', { group: 'review', name: 'C++' }).ok).toBe(true);
    await opened.flush();
    opened.destroy();
    await opened.flush();
    expect(errors).toEqual([]);
    expect(JSON.parse(await fs.readFile(join(root, 'a.json'), 'utf8'))).toEqual({ tags: ['c++'] });
  });
});
