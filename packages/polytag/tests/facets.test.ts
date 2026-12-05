// @vitest-environment jsdom
/**
 * Facets across spaces (i2mint/polytag#56, ADR 0005): the view model narrows by a conjunction of
 * spaces (any value within a space, every space with a choice), AND-ed with the scope and the text
 * filter; counts leave out the panel's own choice; the choices ride in a saved view and a link; the
 * shell's `facets` surface draws one panel per space. Data shaped like a document store's meta
 * (tags, source, kind), as the `tags-array` grammar reads it with `spaces: { source, kind }`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { CollectionSeed } from '../src/collection-seed.js';
import { polytag } from '../src/index.js';
import { collectionPortOf } from '../src/seed-port.js';
import { tagged, taggedPort } from '../src/tagged.js';
import { DEFAULT_VIEWS, createViewModel, renderShell, viewFromLink, viewToLink, type ViewConfig } from '../src/views/index.js';

const docs = ['d1', 'd2', 'd3', 'd4'];
const space = (groups: Record<string, string[]>, labels: Record<string, string> = {}) => ({
  nodes: [...docs.map((id) => ({ id })), ...Object.keys(groups).map((id) => ({ id, ...(labels[id] ? { label: labels[id] } : {}) }))],
  edges: Object.entries(groups).flatMap(([g, kids]) => kids.map((c) => ({ id: `contains:${g}/${c}`, parent: g, child: c, kind: 'contains' }))),
});
const SEED: CollectionSeed = {
  records: [
    { id: 'd1', label: 'Alpha report' },
    { id: 'd2', label: 'Beta notes' },
    { id: 'd3', label: 'Gamma report' },
    { id: 'd4', label: 'Delta notes' },
  ],
  spaces: {
    tags: space({ a: ['d1', 'd3'], b: ['d2'] }, { a: 'Urgent', b: 'Later' }),
    source: space({ web: ['d1', 'd2'], mail: ['d3', 'd4'] }, { web: 'Web', mail: 'Mail' }),
    kind: space({ pdf: ['d1', 'd3'], note: ['d2', 'd4'] }),
  },
};
const caps = { roles: {}, families: [], maxGroupsPerItem: null };
const faceted = (spaces?: string[]): ViewConfig => {
  const v = DEFAULT_VIEWS.find((x) => x.id === 'faceted')!.config(caps);
  return spaces ? { ...v, navigator: { surface: 'facets', spaces } } : v;
};
const make = (view = faceted()) => createViewModel(collectionPortOf(structuredClone(SEED), { space: 'tags' }), view);
const ids = (m: ReturnType<typeof make>) => m.items().map((r) => r.id);
const counts = (m: ReturnType<typeof make>, s: string) => Object.fromEntries(m.facets().find((p) => p.space === s)!.values.map((v) => [v.id, v.count]));

describe('the view model: facets across spaces', () => {
  it('one panel per space, with labels and counts', () => {
    const m = make();
    expect(m.facets().map((p) => p.space)).toEqual(['tags', 'source', 'kind']);
    expect(m.facets()[1]!.values).toEqual([
      { id: 'web', label: 'Web', count: 2, selected: false },
      { id: 'mail', label: 'Mail', count: 2, selected: false },
    ]);
  });

  it('any value within a space, every space with a choice', () => {
    const m = make();
    m.dispatch('toggle-facet', { space: 'source', value: 'web' });
    expect(ids(m)).toEqual(['d1', 'd2']);
    m.dispatch('toggle-facet', { space: 'source', value: 'mail' }); // OR within source
    expect(ids(m)).toEqual(docs);
    m.dispatch('toggle-facet', { space: 'kind', value: 'pdf' }); // AND across
    expect(ids(m)).toEqual(['d1', 'd3']);
    expect(m.state().facets).toEqual({ source: ['web', 'mail'], kind: ['pdf'] });
    m.dispatch('toggle-facet', { space: 'source', value: 'web' }); // off again
    expect(ids(m)).toEqual(['d3']);
  });

  it('a panel counts as if its own choice were not made; the others narrow it', () => {
    const m = make();
    m.dispatch('toggle-facet', { space: 'source', value: 'web' });
    expect(counts(m, 'source')).toEqual({ web: 2, mail: 2 }); // its own choice does not narrow it
    expect(counts(m, 'kind')).toEqual({ pdf: 1, note: 1 });
    expect(counts(m, 'tags')).toEqual({ a: 1, b: 1 });
    expect(m.facets().find((p) => p.space === 'source')!.active).toBe(true);
  });

  it('facets AND the scope and the text filter', () => {
    const m = make();
    m.dispatch('set-scope', { group: 'a' });
    m.dispatch('toggle-facet', { space: 'source', value: 'mail' });
    expect(ids(m)).toEqual(['d3']);
    m.dispatch('set-scope', { group: '(all)' });
    m.dispatch('set-filter', { text: 'notes' });
    expect(ids(m)).toEqual(['d4']);
    expect(counts(m, 'source')).toEqual({ web: 1, mail: 1 }); // the text filter narrows the counts too
  });

  it('clear-facets clears one space or all; it is disabled with nothing chosen', () => {
    const m = make();
    expect(m.commands().find((c) => c.id === 'clear-facets')).toMatchObject({ enabled: false, reason: 'no facet value is chosen' });
    m.dispatch('toggle-facet', { space: 'source', value: 'web' });
    m.dispatch('toggle-facet', { space: 'kind', value: 'note' });
    m.dispatch('clear-facets', { space: 'kind' });
    expect(m.state().facets).toEqual({ source: ['web'] });
    m.dispatch('clear-facets');
    expect(m.state().facets).toEqual({});
    expect(ids(m)).toEqual(docs);
  });

  it('an unknown facet or value is refused, with what is wrong', () => {
    const m = make();
    expect(m.dispatch('toggle-facet', { space: 'colour', value: 'red' })).toMatchObject({ ok: false, messages: [{ text: 'there is no facet "colour"' }] });
    expect(m.dispatch('toggle-facet', { space: 'kind', value: 'video' })).toMatchObject({ ok: false, messages: [{ text: '"video" is not a value of kind' }] });
  });

  it('navigator.spaces picks the panels and their order', () => {
    const m = make(faceted(['kind', 'source']));
    expect(m.facets().map((p) => p.space)).toEqual(['kind', 'source']);
    expect(m.dispatch('toggle-facet', { space: 'tags', value: 'a' })).toMatchObject({ ok: false });
  });

  it('a port without facets has none, and no facet commands', () => {
    const m = createViewModel({ ...collectionPortOf(structuredClone(SEED), { space: 'tags' }), facets: undefined }, faceted());
    expect(m.facets()).toEqual([]);
    expect(m.commands().some((c) => c.id === 'toggle-facet')).toBe(false);
  });

  it('the choices ride in a saved view and a share link, and come back', () => {
    const m = make();
    m.dispatch('toggle-facet', { space: 'source', value: 'mail' });
    m.dispatch('toggle-facet', { space: 'kind', value: 'note' });
    const saved = m.toSavedView('mail notes');
    expect(saved.facets).toEqual({ source: ['mail'], kind: ['note'] });
    const back = viewFromLink(viewToLink(saved, 'https://example.org/app').url)!;
    const other = make();
    other.applySavedView(back);
    expect(ids(other)).toEqual(['d4']);
    expect(other.state().facets).toEqual({ source: ['mail'], kind: ['note'] });
    expect(other.state().messages.map((x) => x.text).join(' ')).not.toMatch(/no longer in the data/);
  });

  it('a saved choice the data no longer has is dropped, and said', () => {
    const m = make();
    m.applySavedView({ ...m.toSavedView('v'), facets: { source: ['web', 'fax'], colour: ['red'] } });
    expect(m.state().facets).toEqual({ source: ['web'] });
    expect(m.state().messages[0]!.text).toBe('no longer in the data, so not applied: "fax" of source, the facet "colour"');
  });

  it('a write is seen by the facets: counts follow the data', () => {
    const m = make();
    m.dispatch('select', { ids: ['d4'] });
    m.dispatch('toggle-tag', { group: 'b' });
    expect(counts(m, 'tags')).toEqual({ a: 2, b: 2 });
  });
});

describe('the shell: the facets surface draws one panel per space', () => {
  const mounted: HTMLElement[] = [];
  afterEach(() => mounted.splice(0).forEach((e) => e.remove()));
  const mount = (view = faceted()) => {
    const model = make(view);
    const el = document.createElement('div');
    document.body.append(el);
    mounted.push(el);
    renderShell(el, model);
    return { el, model };
  };
  const rowIds = (el: Element) => [...el.querySelectorAll('[data-layout] [data-id]')].map((n) => n.getAttribute('data-id'));
  const value = (el: Element, s: string, v: string) => el.querySelector(`[data-navigator] button[data-facet-space="${s}"][data-facet-value="${v}"]`) as HTMLButtonElement;

  it('panels with labels, toggle buttons and counts; a press narrows, and is shown pressed', () => {
    const { el } = mount();
    expect([...el.querySelectorAll('[data-navigator] [data-facet]')].map((n) => n.getAttribute('aria-label'))).toEqual(['tags', 'source', 'kind']);
    expect(value(el, 'source', 'web').textContent).toBe('Web (2)');
    value(el, 'source', 'web').click();
    expect(rowIds(el)).toEqual(['d1', 'd2']);
    expect(value(el, 'source', 'web').getAttribute('aria-pressed')).toBe('true');
    value(el, 'kind', 'note').click();
    expect(rowIds(el)).toEqual(['d2']);
  });

  it('a value with nothing to show is disabled; Clear clears its panel and keeps focus in it', () => {
    const { el } = mount();
    value(el, 'source', 'web').click();
    value(el, 'tags', 'b').click(); // d2 only
    expect(value(el, 'kind', 'pdf').disabled).toBe(true);
    const clear = el.querySelector('[data-navigator] button[data-facet-clear="tags"]') as HTMLButtonElement;
    clear.focus();
    clear.click();
    expect(rowIds(el)).toEqual(['d1', 'd2']);
    expect(el.querySelector('[data-facet-clear="tags"]')).toBeNull();
    expect(document.activeElement?.getAttribute('data-facet-space')).toBe('tags');
  });

  it('All items and Unfiled stay at the top', () => {
    const { el } = mount();
    expect([...el.querySelectorAll('[data-navigator] [data-scope]')].map((n) => n.getAttribute('data-scope'))).toEqual(['(all)', '(unfiled)']);
  });

  it('with one space and no named spaces, the facets surface is the flat list it was', () => {
    const seed: CollectionSeed = { records: SEED.records, spaces: { tags: SEED.spaces.tags! } };
    const model = createViewModel(collectionPortOf(structuredClone(seed), { space: 'tags' }), faceted());
    const el = document.createElement('div');
    document.body.append(el);
    mounted.push(el);
    renderShell(el, model);
    expect(el.querySelector('[data-facet]')).toBeNull();
    expect([...el.querySelectorAll('[data-navigator] [data-scope]')].map((n) => n.getAttribute('data-scope'))).toEqual(['(all)', '(unfiled)', 'a', 'b']);
  });
});

describe('facets through the facade and over a tagged collection', () => {
  it('app.mount with the faceted view draws a panel for every space', async () => {
    const app = await polytag({ data: { seed: structuredClone(SEED) }, view: 'faceted', spaces: { tags: { profile: 'flatTags' }, source: { profile: 'flatTags' }, kind: { profile: 'flatTags' } } });
    const el = document.createElement('div');
    document.body.append(el);
    app.mount(el, { space: 'tags' });
    expect([...el.querySelectorAll('[data-facet]')].map((n) => n.getAttribute('data-facet'))).toEqual(['tags', 'source', 'kind']);
    el.remove();
  });

  it('taggedPort offers the same facets, read from the collection', async () => {
    const app = await polytag({ data: { seed: structuredClone(SEED) }, spaces: { tags: { profile: 'flatTags' }, source: { profile: 'flatTags' }, kind: { profile: 'flatTags' } } });
    const port = await taggedPort(await tagged(app), { space: 'tags' });
    const m = createViewModel(port, faceted());
    m.dispatch('toggle-facet', { space: 'kind', value: 'pdf' });
    expect(m.items().map((r) => r.id)).toEqual(['d1', 'd3']);
  });
});

describe('review regressions (PR for #56)', () => {
  const lens = (id: string): ViewConfig => DEFAULT_VIEWS.find((x) => x.id === id)!.config(caps);
  const mountWith = (view: ViewConfig) => {
    const model = make(view);
    const el = document.createElement('div');
    document.body.append(el);
    renderShell(el, model);
    return { el, model, done: () => el.remove() };
  };

  it('an auto navigator on several spaces keeps the group scopes: only a lens that asks for facets gets panels', () => {
    const { el, done } = mountWith(lens('three-pane'));
    expect(el.querySelector('[data-facet]')).toBeNull();
    expect([...el.querySelectorAll('[data-navigator] [data-scope]')].map((n) => n.getAttribute('data-scope'))).toEqual(['(all)', '(unfiled)', 'a', 'b']);
    done();
  });

  it('a group scope set while the facets surface shows is shown, pressed', () => {
    const { el, model, done } = mountWith(faceted());
    model.dispatch('set-scope', { group: 'a' });
    const current = el.querySelector('[data-navigator] [aria-current="true"]');
    expect(current?.getAttribute('data-scope')).toBe('a');
    done();
  });

  it('a choice the data no longer has is dropped, and said, instead of emptying the list', () => {
    const m = make();
    m.dispatch('select', { ids: ['d4'] });
    m.dispatch('tag-new', { name: 'zz' });
    m.dispatch('toggle-facet', { space: 'tags', value: 'zz' });
    expect(ids(m)).toEqual(['d4']);
    m.dispatch('revert');
    expect(ids(m)).toEqual(docs);
    expect(m.state().facets).toEqual({});
    expect(m.state().messages.map((x) => x.text).join(' ')).toMatch(/no longer in the data, so no longer narrowing: "zz" of tags/);
  });

  it('a facet hides selected items like the text filter: they are counted as hidden, and come back', () => {
    const m = make();
    m.dispatch('select', { ids: ['d1', 'd2'] });
    m.dispatch('toggle-facet', { space: 'kind', value: 'pdf' });
    expect(m.selection().hiddenSelectedCount).toBe(1);
    m.dispatch('clear-facets');
    expect(m.selection().ids).toEqual(['d1', 'd2']);
  });

  it('focus stays in the panel when the value pressed off becomes disabled', () => {
    const { el, done } = mountWith(faceted());
    const value = (s: string, v: string) => el.querySelector(`button[data-facet-space="${s}"][data-facet-value="${v}"]`) as HTMLButtonElement;
    value('tags', 'a').click();
    value('tags', 'b').click();
    value('source', 'mail').click(); // b (d2, web) now shows 0
    value('tags', 'b').focus();
    value('tags', 'b').click();
    expect(value('tags', 'b').disabled).toBe(true);
    expect(document.activeElement?.getAttribute('data-facet-space')).toBe('tags');
    done();
  });

  it('a saved facet the lens does not show is said so, and bad input does not throw', () => {
    const m = make(faceted(['kind']));
    m.applySavedView({ ...m.toSavedView('v'), facets: { source: ['web'] } });
    expect(m.state().messages.map((x) => x.text).join(' ')).toMatch(/not a facet of this lens, so not applied: "source"/);
    expect(() => m.applySavedView({ ...m.toSavedView('v'), facets: { kind: 'pdf' } as never })).not.toThrow();
  });

  it('a view toggled off and on again, or saved with an empty facets, is not dirty', async () => {
    const { isDirty } = await import('../src/views/index.js');
    const m = make();
    m.dispatch('toggle-facet', { space: 'source', value: 'web' });
    m.dispatch('toggle-facet', { space: 'source', value: 'mail' });
    const before = m.toSavedView('v');
    m.dispatch('toggle-facet', { space: 'source', value: 'web' });
    m.dispatch('toggle-facet', { space: 'source', value: 'web' });
    expect(isDirty(before, m.toSavedView('v'))).toBe(false);
    const plain = make().toSavedView('v');
    expect(isDirty({ ...plain, facets: {} }, plain)).toBe(false);
  });

  it('triage has no facets: its queue is its own', () => {
    const m = make({ ...lens('triage'), navigator: { surface: 'facets' } }); // even a triage lens that asks for facets
    expect(m.facets()).toEqual([]);
    expect(m.commands().find((c) => c.id === 'toggle-facet')).toMatchObject({ enabled: false, reason: 'triage takes its own queue' });
  });

  it('a family root is not a value; a group known only as an edge parent is', () => {
    const seed: CollectionSeed = {
      records: [{ id: 'd1' }, { id: 'd2' }],
      spaces: {
        tags: { nodes: [{ id: 'd1' }, { id: 'd2' }, { id: 'status', family: { maxPerItem: 1 } }, { id: 'todo' }], edges: [{ id: 'e1', parent: 'status', child: 'todo', kind: 'contains' }, { id: 'e2', parent: 'todo', child: 'd1', kind: 'contains' }] },
        source: { nodes: [{ id: 'd1' }, { id: 'd2' }], edges: [{ id: 'e3', parent: 'web', child: 'd2', kind: 'contains' }] },
      },
    };
    const facets = collectionPortOf(seed, { space: 'tags' }).facets();
    expect(facets.find((f) => f.space === 'tags')!.values.map((v) => v.id)).toEqual(['todo']);
    expect(facets.find((f) => f.space === 'source')!.values.map((v) => v.id)).toEqual(['web']);
  });
});

describe('review regressions, round 2', () => {
  it('the dropped-choice notice is part of the change a subscriber hears', () => {
    const m = make();
    m.dispatch('select', { ids: ['d4'] });
    m.dispatch('tag-new', { name: 'zz' });
    m.dispatch('toggle-facet', { space: 'tags', value: 'zz' });
    let heard = '';
    m.subscribe(() => (heard = m.state().messages.map((x) => x.text).join(' ')));
    m.dispatch('revert');
    expect(heard).toMatch(/no longer narrowing: "zz" of tags/);
    expect(m.state().facets).toEqual({});
  });

  it('a lens that does not ask for facets has none: no commands, and a saved choice is said not to apply', () => {
    const m = make(DEFAULT_VIEWS.find((x) => x.id === 'three-pane')!.config(caps));
    expect(m.facets()).toEqual([]);
    expect(m.commands().some((c) => c.id === 'toggle-facet')).toBe(false);
    m.applySavedView({ ...m.toSavedView('v'), facets: { kind: ['pdf'] } });
    expect(m.items().map((r) => r.id)).toEqual(docs);
    expect(m.state().messages.map((x) => x.text).join(' ')).toMatch(/not a facet of this lens, so not applied: "kind"/);
  });
});
