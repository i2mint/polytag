/**
 * The annals acceptance case (i2mint/polytag#7) on annals' own layout. `fixtures/annals-store.json`
 * is what annals' `DocStore` (thorwhalen/annals, `annals/store.py`) wrote for four invented
 * documents: one tagged, one untagged, one replaced (so it has a `.versions/1/` of its own) and
 * one in the bin, plus two group files. It is the real shape: `source` is an object, a replace
 * leaves `from_pending` and `sessions` in the meta, `trash/` and `.versions/` sit beside the live
 * documents. Nothing here reads or changes the annals repository.
 *
 * @vitest-environment jsdom
 */
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { polytag } from '../src/index.js';
import STORE from './fixtures/annals-store.json';

type Meta = Record<string, unknown> & { id: string; tags: string[] };
const IDS = STORE.ids as Record<'starfruit' | 'bread' | 'untagged' | 'draft', string>;

let root: string;
afterEach(async () => {
  if (root) await fs.rm(root, { recursive: true, force: true });
  root = '';
});

/** The store on disk: every file annals wrote (the JSON as annals wrote it, the documents' own files as stand-in text). */
async function makeStore(): Promise<void> {
  root = await fs.mkdtemp(join(tmpdir(), 'polytag-annals-'));
  for (const path of STORE.tree) {
    const json = (STORE.json as Record<string, unknown>)[path];
    await fs.mkdir(join(root, dirname(path)), { recursive: true });
    await fs.writeFile(join(root, path), json === undefined ? `content of ${path}\n` : JSON.stringify(json, null, 1));
  }
}

const listing = async (dir = root): Promise<string[]> => {
  const out: string[] = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listing(path)));
    else out.push(path.slice(root.length + 1));
  }
  return out.sort();
};
const snapshot = async (): Promise<Record<string, string>> =>
  Object.fromEntries(await Promise.all((await listing()).map(async (p) => [p, await fs.readFile(join(root, p), 'utf8')] as const)));

const open = async (extra: Record<string, unknown> = {}) => {
  const app = await polytag({
    data: { seed: { records: [], spaces: { tags: { nodes: [], edges: [] } } } },
    backend: { name: 'folder', options: { root, path: 'docs/{id}/meta.json', also: ['groups/{id}.json'] } },
  });
  const errors: Error[] = [];
  const opened = await app.open(document.createElement('div'), {
    env: { fs } as never,
    // annals' meta files carry their own `id`: `writeId` keeps it on a write (the default drops it, see the todo)
    codec: { grammar: 'sidecars', primary: 'tags', params: { writeId: true, members: { path: 'groups/{id}.json', key: 'docs' }, ...extra } },
    onError: (e) => errors.push(e),
  });
  return { opened, errors };
};

describe("annals' own layout (#7): plain files, no index, read where they lie", () => {
  it('reads the live documents only: not the bin, not a document\'s earlier versions', async () => {
    await makeStore();
    const { opened, errors } = await open();
    expect(errors).toEqual([]);
    expect(opened.readOnly).toBe(false);
    const seed = opened.toSeed();
    expect(seed.records.map((r) => r.id).sort()).toEqual([IDS.bread, IDS.starfruit, IDS.untagged].sort());
    // the tags space: the live documents' tags only (the binned draft was tagged `bread` too)
    const edges = (seed.spaces.tags?.edges ?? []).map((e) => [e.parent, e.child]).sort();
    expect(edges).toEqual([['bread', IDS.bread], ['fruit', IDS.starfruit], ['notes', IDS.starfruit]].sort());
    // the documents in no tag: the untagged one is what a triage view would show
    const filed = new Set(edges.map(([, child]) => child));
    expect([IDS.bread, IDS.starfruit, IDS.untagged].filter((id) => !filed.has(id))).toEqual([IDS.untagged]);
    opened.destroy();
    await opened.flush();
  });

  it('reads the group files as ordered groups, in the order annals wrote', async () => {
    await makeStore();
    const { opened } = await open();
    const seed = opened.toSeed();
    const groups = Object.entries(seed.spaces).find(([name]) => name !== 'tags')?.[1];
    const morning = (groups?.edges ?? []).filter((e) => e.parent === 'morning');
    expect(morning.every((e) => typeof e.order === 'string' && e.order !== '')).toBe(true); // every edge carries a rank, or the sort below proves nothing
    morning.sort((a, b) => (a.order! < b.order! ? -1 : 1)); // ranks are plain strings: 'K' before 'f'
    expect(morning.map((e) => e.child)).toEqual([IDS.bread, IDS.starfruit]); // the order of `docs` in groups/morning.json
    expect((groups?.nodes ?? []).find((n) => n.id === 'morning')).toMatchObject({ payload: { title: 'Morning reading' } }); // a group file's other fields are the group's payload, verbatim
    opened.destroy();
    await opened.flush();
  });

  it('tags across documents and writes only the tags: every other field annals wrote, and every other file, is left as it was', async () => {
    await makeStore();
    const before = await snapshot();
    const { opened, errors } = await open();
    opened.model.dispatch('select', { ids: [IDS.bread, IDS.untagged] });
    opened.model.dispatch('tag-new', { name: 'urgent' });
    await opened.flush();
    opened.destroy();
    await opened.flush();
    expect(errors).toEqual([]);
    const after = await snapshot();
    expect(Object.keys(after)).toEqual(Object.keys(before)); // no file added or lost (no index, no sidecar of ours)
    const changed = Object.keys(after).filter((p) => after[p] !== before[p]).sort();
    expect(changed).toEqual([`docs/${IDS.bread}/meta.json`, `docs/${IDS.untagged}/meta.json`].sort());
    for (const id of [IDS.bread, IDS.untagged]) {
      const was = JSON.parse(before[`docs/${id}/meta.json`]!) as Meta;
      const now = JSON.parse(after[`docs/${id}/meta.json`]!) as Meta;
      expect(now).toEqual({ ...was, tags: [...was.tags, 'urgent'].sort() }); // `source` (an object), `sizes`, `files`... verbatim
    }
  });

  it.todo('a pending replacement folder (docs/<id>.r<stamp>-<hex>/, travelling through the outbox) does not stop the store from opening: i2mint/polytag#109');
  it.todo("a meta file that carries its own `id` keeps it on a write without `writeId: true` (the default drops it from every file when all of them carry it, and annals' store reads `meta['id']`): i2mint/polytag#107");
});
