/**
 * The acceptance cases of the consumers (i2mint/polytag#7 annals, #8 citeget), as tests of
 * what polytag can do today: read their on-disk layouts into records and named spaces, put
 * them through the one call, and write them back with a loss report. What needs the
 * backends that are not built yet (the backend catalog) is `it.todo`, so the gap shows in the run.
 */
import { describe, expect, it } from 'vitest';
import { polytag, readText, roundTrip, toCollectionSeed } from '../src/index.js';
import { tagged } from '../src/tagged.js';

// ---- annals: docs/<id>/meta.json (tags) and groups/<gid>.json (an ordered docs list) ----

const ANNALS_META = JSON.stringify([
  { id: 'd1', tags: ['review', 'rust'], source: 'agent-a', kind: 'report', excerpt: 'A.' },
  { id: 'd2', tags: ['review'], source: 'agent-b', kind: 'note', excerpt: 'B.' },
  { id: 'd3', tags: [], source: 'agent-a', kind: 'note', excerpt: 'C.' },
]);
// one group file each, merged by the caller into the members map the grammar reads: the docs list is the order
const ANNALS_GROUPS = JSON.stringify({ morning: ['d2', 'd1'], later: ['d1'] });

describe('annals (#7): plain files, no index, two spaces over the same documents', () => {
  it('reads the meta files as the tags space and the group files as an ordered groups space', async () => {
    const meta = await readText(ANNALS_META, { filename: 'meta.json', format: 'json', grammar: 'tags-array' });
    const groups = await readText(ANNALS_GROUPS, { filename: 'groups.json', format: 'json', grammar: 'members-map' });
    expect(meta.ok && groups.ok).toBe(true);
    const seed = toCollectionSeed(meta, { primary: 'tags' });
    const app = await polytag({
      data: { seed: { records: seed.records, spaces: { tags: seed.spaces.tags!, groups: groups.space } } },
      spaces: { tags: { profile: 'flatTags' }, groups: { profile: 'polyhierarchy' } },
      backend: { name: 'bifurcated', options: { metadata: { name: 'http' }, content: { name: 'http' } } },
      view: 'three-pane',
    });
    expect(app.collection.records.map((r) => r.id)).toEqual(['d1', 'd2', 'd3']);
    expect(app.spaces.tags!.profile).toBe('flatTags');
    // the order within a group survives: d2 is before d1 in `morning`
    const morning = groups.space.edges.filter((e) => e.parent === 'morning').sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
    expect(morning.map((e) => e.child)).toEqual(['d2', 'd1']);
    // the facets the default view needs are there: tags (groups) and the untagged docs for the triage view
    const tagged = new Set(meta.space.edges.map((e) => e.child));
    expect(['d1', 'd2', 'd3'].filter((id) => !tagged.has(id))).toEqual(['d3']);
  });

  it('writes the tags back to meta.json with nothing lost and the same ids', async () => {
    const meta = await readText(ANNALS_META, { filename: 'meta.json', format: 'json', grammar: 'tags-array' });
    const trip = await roundTrip(meta.space, { format: 'json', grammar: 'tags-array' });
    expect(trip.ok).toBe(true);
    expect(trip.loss.losses.filter((l) => l.severity !== 'encode')).toEqual([]);
  });

  it('writes the ordered groups back to the members map in the same order', async () => {
    const groups = await readText(ANNALS_GROUPS, { filename: 'groups.json', format: 'json', grammar: 'members-map' });
    const trip = await roundTrip(groups.space, { format: 'json', grammar: 'members-map' });
    expect(trip.ok).toBe(true);
    expect(JSON.parse(trip.text)).toEqual(JSON.parse(ANNALS_GROUPS));
  });

  it('operations after publish, through zodal-groups\' commands: tag, untag, rename, merge, several groups, reorder, remove, bin, undo', async () => {
    const meta = await readText(ANNALS_META, { filename: 'meta.json', format: 'json', grammar: 'tags-array' });
    const groups = await readText(ANNALS_GROUPS, { filename: 'groups.json', format: 'json', grammar: 'members-map' });
    const seed = toCollectionSeed(meta, { primary: 'tags' });
    const app = await polytag({
      data: { seed: { records: seed.records, spaces: { tags: seed.spaces.tags!, groups: groups.space } } },
      spaces: { tags: { profile: 'flatTags' }, groups: { profile: 'polyhierarchy', ordered: true } },
    });
    const tc = await tagged(app, { embedded: { tags: 'tags' } });
    await tc.load();
    const tagsOf = (id: string) => [...tc.space('tags').edges.values()].filter((e) => e.child === id).map((e) => String(e.parent)).sort();
    const field = async (id: string) => ((await tc.provider.getOne(id)) as { tags: string[] }).tags.slice().sort();
    const members = (g: string) => [...tc.space('groups').edges.values()].filter((e) => e.parent === g).sort((a, b) => (a.order! < b.order! ? -1 : 1)).map((e) => String(e.child));

    // tag after publish, then undo it
    const done = await tc.tag(['d3'], 'urgent', { space: 'tags' });
    expect(done.ok).toBe(true);
    expect(tagsOf('d3')).toEqual(['urgent']);
    await tc.revert(done.inverse);
    expect(tagsOf('d3')).toEqual([]);
    // untag
    expect((await tc.untag(['d1'], 'rust', { space: 'tags' })).ok).toBe(true);
    expect(tagsOf('d1')).toEqual(['review']);
    // rename and merge a tag
    const rn = await tc.renameGroup('review', 'reviewed', { space: 'tags' });
    expect(rn.failed).toEqual([]);
    expect(rn.ok).toBe(true);
    expect(tagsOf('d2')).toEqual(['reviewed']);
    expect(await field('d2')).toEqual(['reviewed']); // the records carry it, not just the space
    expect((await tc.mergeGroups('reviewed', 'done', { space: 'tags' })).ok).toBe(true);
    expect(tagsOf('d1')).toEqual(['done']);
    expect(await field('d1')).toEqual(['done']);
    // a document in several groups, and its order within a group
    expect((await tc.tag(['d3'], 'morning', { space: 'groups' })).ok).toBe(true);
    expect(members('morning')).toEqual(expect.arrayContaining(['d1', 'd2', 'd3']));
    expect((await tc.moveInGroup('d3', 'morning', { space: 'groups', before: 'd2' })).ok).toBe(true);
    expect(members('morning').indexOf('d3')).toBeLessThan(members('morning').indexOf('d2'));
    // remove from a group keeps the document; the bin (delete) takes it out of the collection
    expect((await tc.removeFromGroup('d1', 'later', { space: 'groups' })).ok).toBe(true);
    expect(members('later')).toEqual([]);
    expect((await tc.provider.getOne('d1')).id).toBe('d1');
    const binned = await tc.deleteItem('d1');
    expect(binned.ok).toBe(true);
    await tc.revert(binned.inverse);
    expect((await tc.provider.getOne('d1')).id).toBe('d1');
    expect(tagsOf('d1')).toEqual(['done']); // undo brings its memberships back
    expect(members('morning')).toContain('d1');
    // the commands are the same operations, in acture's shape
    expect(tc.commands.map((c) => c.id)).toEqual(expect.arrayContaining(['groups.tag', 'groups.untag', 'groups.renameGroup', 'groups.mergeGroups']));
  });
});

// ---- citeget: a flat pool of references, topics and source documents, sidecars beside the PDFs ----

const CITEGET_POOL = JSON.stringify([
  { id: 'smith2019', title: 'On X', year: 2019, status: 'ok', topics: ['ml', 'nlp'], sources: ['reports/a'] },
  { id: 'lee2021', title: 'On Y', year: 2021, status: 'missed', topics: ['ml'], sources: ['reports/a', 'reports/b'] },
]);

describe('citeget (#8): one pool, many topics and source documents', () => {
  it('a reference cited by two reports is one record with two source memberships', async () => {
    const read = await readText(CITEGET_POOL, {
      filename: 'pool.json',
      format: 'json',
      grammar: 'tags-array',
      params: { tagsKey: 'topics', spaces: { sources: 'sources' } },
    });
    expect(read.ok).toBe(true);
    const app = await polytag({
      data: { seed: toCollectionSeed(read, { primary: 'topics' }) },
      spaces: { topics: { profile: 'polyhierarchy' }, sources: { profile: 'filesystem' } },
      view: 'faceted',
    });
    expect(Object.keys(app.spaces).sort()).toEqual(['sources', 'topics']);
    const lee = app.collection.spaces.sources!.edges.filter((e) => e.child === 'lee2021').map((e) => e.parent).sort();
    expect(lee).toEqual(['reports/a', 'reports/b']);
    expect(app.collection.records.filter((r) => r.id === 'lee2021')).toHaveLength(1);
    expect(app.viewMenu.find((m) => m.id === 'faceted')?.enabled).toBe(true);
  });

  it('the per-run folders import as a filesystem: nested source paths read as tag paths', async () => {
    const runs = JSON.stringify([
      { id: 'smith2019', tags: ['reports/a'] },
      { id: 'lee2021', tags: ['reports/b'] },
    ]);
    const read = await readText(runs, { filename: 'runs.json', format: 'json', grammar: 'tag-paths' });
    expect(read.ok).toBe(true);
    const app = await polytag({ data: { seed: toCollectionSeed(read) } });
    expect(app.spaces.groups!.profile).toBe('filesystem');
  });

  it('an embedded space refuses what a record field cannot hold (another edge kind; an ordered space)', async () => {
    const read = await readText(ANNALS_META, { filename: 'meta.json', format: 'json', grammar: 'tags-array' });
    const seed = toCollectionSeed(read, { primary: 'tags' });
    const app = await polytag({ data: { seed }, spaces: { tags: { profile: 'flatTags', ordered: true } } });
    await expect(tagged(app, { embedded: { tags: 'tags' } })).rejects.toThrow(/ordered/);
    const related = { ...seed, spaces: { tags: { ...seed.spaces.tags!, edges: [...seed.spaces.tags!.edges, { id: 'r', parent: 'review', child: 'd3', kind: 'related' }] } } };
    const app2 = await polytag({ data: { seed: related } });
    await expect(tagged(app2, { embedded: { tags: 'tags' } })).rejects.toThrow(/related/);
  });

  it('tag across runs, and smart groups ("missed", "this year") that follow the records, through zodal-groups', async () => {
    const read = await readText(CITEGET_POOL, {
      filename: 'pool.json',
      format: 'json',
      grammar: 'tags-array',
      params: { tagsKey: 'topics', spaces: { sources: 'sources' } },
    });
    const app = await polytag({
      data: { seed: toCollectionSeed(read, { primary: 'topics' }) },
      spaces: { topics: { profile: 'polyhierarchy' }, sources: { profile: 'filesystem' } },
    });
    const tc = await tagged(app);
    await tc.load();
    // one tag on references that came from different reports
    expect((await tc.tag(['smith2019', 'lee2021'], 'to-read', { space: 'topics' })).ok).toBe(true);
    expect(await tc.extent('to-read', { space: 'topics' })).toEqual(expect.arrayContaining(['smith2019', 'lee2021']));
    // a smart group is a rule on the records, not a list: it answers for what matches now
    expect((await tc.setRule('missed', { field: 'status', operator: 'eq', value: 'missed' }, { space: 'topics', label: 'Missed' })).ok).toBe(true);
    expect(await tc.extent('missed', { space: 'topics' })).toEqual(['lee2021']);
    expect((await tc.setRule('this-year', { field: 'year', operator: 'gte', value: 2021 }, { space: 'topics' })).ok).toBe(true);
    expect(await tc.extent('this-year', { space: 'topics' })).toEqual(['lee2021']);
    // the record changes (the download is retried and succeeds): the group follows
    await tc.provider.update('lee2021', { status: 'ok' });
    expect(await tc.extent('missed', { space: 'topics' })).toEqual([]);
  });

  it.todo("merge duplicates' memberships by ContentRef.hash: needs an item-level merge upstream (i2mint/zodal-groups#73); the sidecar grammar and an fs backend (codec phase 2, backend catalog #2) for the files themselves");
});

describe('tagged(app): what an embedded space keeps besides memberships', () => {
  it('group labels, family rules and group-to-group edges survive as its vocabulary', async () => {
    const seed = {
      records: [{ id: 'a' }, { id: 'b' }],
      spaces: {
        tags: {
          nodes: [{ id: 'a' }, { id: 'b' }, { id: 'lang', family: { maxPerItem: 1 } }, { id: 'rust', label: 'Rust' }, { id: 'go' }],
          edges: [
            { id: 'e1', parent: 'lang', child: 'rust', kind: 'contains' },
            { id: 'e2', parent: 'lang', child: 'go', kind: 'contains' },
            { id: 'e3', parent: 'rust', child: 'a', kind: 'contains' },
          ],
        },
      },
    };
    const app = await polytag({ data: { seed }, spaces: { tags: { profile: 'nestedTags' } } });
    const tc = await tagged(app, { embedded: { tags: 'tags' } });
    await tc.load();
    const space = tc.space('tags');
    expect(space.nodes.get('rust' as never)?.label).toBe('Rust');
    expect([...space.edges.values()].some((e) => e.parent === ('lang' as never) && e.child === ('rust' as never))).toBe(true);
    // the family limit holds: one language per item, so `a` (in rust) cannot also take go
    expect((await tc.tag(['a'], 'go', { space: 'tags' })).ok).toBe(false);
  });
});
