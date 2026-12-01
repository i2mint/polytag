import { makeShareLink, wrap } from 'holdall';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VIEWS,
  SavedViewRecordSchema,
  VIEW_ENVELOPE,
  VIEW_LINK_KEY,
  ViewConfigSchema,
  createViewModel,
  inlineSavedViews,
  parseViewConfig,
  viewFromLink,
  viewToLink,
  type SavedView,
  type SavedViewRecord,
  type ViewConfig,
} from '../src/views/index.js';
import { GROUPS, type Item, memoryPort } from './support/memory-port.js';

const base = DEFAULT_VIEWS.find((v) => v.id === 'triage')!.config({ roles: {}, maxGroupsPerItem: null });
const withSource = (source: unknown): ViewConfig => ({ ...base, layout: { kind: 'triage', source } as never });
const ITEMS: Item[] = [
  { id: 'u1', title: 'Apple tart', groups: [] },
  { id: 'u2', title: 'Banana split', groups: [] },
  { id: 'u3', title: 'Apple pie', groups: [] },
  { id: 'f', title: 'Filed', groups: ['x'] },
];
const record = (id: string, text: string, viewConfig: ViewConfig = base): SavedViewRecord => ({ id, name: `view ${id}`, viewConfig, filter: { text } });
const model = (source: unknown, views: SavedViewRecord[] = []) =>
  createViewModel(memoryPort(structuredClone(ITEMS), structuredClone(GROUPS)), withSource(source), { savedViews: (id) => views.find((v) => v.id === id) });

describe('the triage source: untagged, a query, or a saved view of this app', () => {
  it('parses the three forms and refuses anything else', () => {
    expect(parseViewConfig(withSource('untagged')).layout).toMatchObject({ source: 'untagged' });
    expect(parseViewConfig(withSource({ query: { filter: { text: 'a' } } })).layout).toMatchObject({ source: { query: { filter: { text: 'a' } } } });
    expect(parseViewConfig(withSource({ savedView: 'v1' })).layout).toMatchObject({ source: { savedView: 'v1' } });
    expect(() => parseViewConfig(withSource({ savedView: 'v1', extra: 1 }))).toThrow();
    expect(() => parseViewConfig(withSource('everything'))).toThrow();
  });

  it('a saved view record is a saved view with an id of its own; the shareable schema refuses the id', () => {
    const rec = record('v1', 'apple');
    expect(SavedViewRecordSchema.parse(rec).id).toBe('v1');
    const { id: _id, ...bare } = rec;
    expect(() => viewToLink({ ...bare, id: 'v1' } as unknown as SavedView, 'https://example.org/app')).toThrow();
  });

  it('the queue of a query or of a saved view is the unfiled items its filter matches', () => {
    expect(model({ query: { filter: { text: 'apple' } } }).triage().queue.map((r) => r.id)).toEqual(['u1', 'u3']);
    expect(model({ savedView: 'v1' }, [record('v1', 'banana')]).triage().queue.map((r) => r.id)).toEqual(['u2']);
    expect(model('untagged').triage().queue.map((r) => r.id)).toEqual(['u1', 'u2', 'u3']);
  });

  it('an unknown saved view gives an empty queue and says why; so does a cycle', () => {
    const missing = model({ savedView: 'gone' });
    expect(missing.triage()).toMatchObject({ queue: [], problem: expect.stringMatching(/gone/) });
    const cmd = missing.commands().find((c) => c.id === 'triage-assign')!;
    expect(cmd.enabled).toBe(false);
    expect(cmd.reason).toMatch(/gone/);
    const a = record('a', '', withSource({ savedView: 'b' }));
    const b = record('b', '', withSource({ savedView: 'a' }));
    expect(model({ savedView: 'a' }, [a, b]).triage().problem).toMatch(/cycle/);
  });

  it('a saved view that is a plain lens (no triage source) still gives its filter', () => {
    const lens = DEFAULT_VIEWS.find((v) => v.id === 'three-pane')!.config({ roles: {}, maxGroupsPerItem: null });
    expect(model({ savedView: 'v' }, [record('v', 'pie', lens)]).triage().queue.map((r) => r.id)).toEqual(['u3']);
  });
});

describe('links never carry a local id', () => {
  const saved = (view: ViewConfig): SavedView => ({ name: 'v', viewConfig: view });

  it('a link of a view that names a saved view by id is refused, and says to inline it', () => {
    expect(() => viewToLink(saved(withSource({ savedView: 'v1' })), 'https://example.org/app')).toThrow(/inline/i);
  });

  it('inlining turns the reference into the query it stands for, and refuses a missing one', () => {
    const inlined = inlineSavedViews(withSource({ savedView: 'v1' }), (id) => (id === 'v1' ? record('v1', 'apple') : undefined));
    expect(inlined.layout).toMatchObject({ source: { query: { filter: { text: 'apple' } } } });
    expect(JSON.stringify(inlined)).not.toContain('v1');
    expect(() => inlineSavedViews(withSource({ savedView: 'nope' }), () => undefined)).toThrow(/nope/);
    const link = viewToLink(saved(inlined), 'https://example.org/app');
    expect(viewFromLink(link.url)!.viewConfig.layout).toMatchObject({ source: { query: { filter: { text: 'apple' } } } });
  });

  it('a link that arrives naming a saved view is refused on read (it would name an id of someone else)', () => {
    const forged = ViewConfigSchema.parse(withSource({ savedView: 'v1' }));
    const good = viewToLink(saved(withSource('untagged')), 'https://example.org/app');
    expect(viewFromLink(good.url)).not.toBeNull();
    // viewToLink will not build it, so build the envelope by hand, as another app (or an attacker) could
    const { savedAt: _omit, ...envelope } = wrap({ name: 'v', viewConfig: forged }, VIEW_ENVELOPE);
    const evil = makeShareLink(envelope, 'https://example.org/app', { key: VIEW_LINK_KEY, part: 'hash' });
    expect(() => viewFromLink(evil.url)).toThrow(/saved view/);
  });

  it('the model\'s shareable view inlines a reference through its resolver, and fails clearly without one', () => {
    const m = model({ savedView: 'v1' }, [record('v1', 'apple')]);
    expect(JSON.stringify(m.toShareableView('x'))).not.toContain('v1');
    expect(m.toSavedView('x').viewConfig.layout).toEqual({ kind: 'triage', source: { savedView: 'v1' } }); // saved locally, the reference stays
    const lost = model({ savedView: 'v1' });
    expect(() => lost.toSavedView('x')).not.toThrow();
    expect(() => lost.toShareableView('x')).toThrow(/v1/);
  });

  it('old links still read: a view with the plain source round-trips', () => {
    const link = viewToLink(saved(withSource('untagged')), 'https://example.org/app');
    expect(viewFromLink(link.url)!.viewConfig.layout).toMatchObject({ kind: 'triage', source: 'untagged' });
  });
});

describe('review fixes', () => {
  const rec2 = (id: string, filter: unknown, viewConfig: ViewConfig = base): SavedViewRecord => ({ id, name: 'Private name', viewConfig, filter: filter as never });
  const viaLink = (m: ReturnType<typeof model>) => {
    const v = viewFromLink(viewToLink(m.toShareableView('s'), 'https://example.org/app').url)!;
    return { json: JSON.stringify(v), q: createViewModel(memoryPort(structuredClone(ITEMS), structuredClone(GROUPS)), v.viewConfig).triage().queue.map((r) => r.id) };
  };

  it('the queue through a link is the queue the sender saw, for a chain and for a record whose lens is a query', () => {
    const chain = model({ savedView: 'v1' }, [rec2('v1', { text: 'secret-of-v1' }, withSource({ savedView: 'v2' })), rec2('v2', { text: 'banana' })]);
    const s = viaLink(chain);
    expect(s.q).toEqual(chain.triage().queue.map((r) => r.id));
    expect(s.json).not.toContain('secret-of-v1');
    const q = model({ savedView: 'v1' }, [rec2('v1', { text: 'banana' }, withSource({ query: { filter: { text: 'apple' } } }))]);
    expect(viaLink(q).q).toEqual(q.triage().queue.map((r) => r.id));
  });

  it('only the text filter of another saved view is shared: no other key, no id, no name', () => {
    const m = model({ savedView: 'local-7f3' }, [rec2('local-7f3', { text: 'apple', owner: 'alice@example.org', note: 'private note' })]);
    const json = viaLink(m).json;
    for (const leak of ['alice@example.org', 'private note', 'local-7f3', 'Private name']) expect(json).not.toContain(leak);
    expect(json).toContain('apple');
  });

  it('a cycle cannot be shared, and its message gives the path; a deep chain and a throwing resolver are problems, not crashes', () => {
    const m = model({ savedView: 'a' }, [rec2('a', { text: 'apple' }, withSource({ savedView: 'b' })), rec2('b', { text: 'x' }, withSource({ savedView: 'a' }))]);
    expect(m.triage().problem).toMatch(/a → b → a/);
    expect(() => m.toShareableView('x')).toThrow(/cycle/);
    const chain = Array.from({ length: 5000 }, (_, i) => rec2(`s${i}`, { text: '' }, withSource({ savedView: `s${i + 1}` })));
    const deep = model({ savedView: 's0' }, chain);
    expect(() => deep.items()).not.toThrow();
    expect(deep.triage().problem).toMatch(/nested more than/);
    const boom = createViewModel(memoryPort(structuredClone(ITEMS), structuredClone(GROUPS)), withSource({ savedView: 'v' }), { savedViews: () => { throw new Error('store offline'); } });
    expect(() => boom.items()).not.toThrow();
    expect(boom.triage().problem).toMatch(/store offline/);
  });
});
