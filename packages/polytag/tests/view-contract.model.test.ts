import { describe, expect, it } from 'vitest';
import { DEFAULT_VIEWS, createViewModel, viewFromLink, viewToLink, type ViewConfig } from '../src/views/index.js';
import { type ContractDriver, describeViewContract } from './contract/view-contract.js';
import { GROUPS, ITEMS, memoryPort } from './support/memory-port.js';

/** The lens of each default view that is a shell + navigator + table, list or cards. */
const caps = { roles: {}, families: [{ name: 'status', exclusive: true }], maxGroupsPerItem: null };
const lensOf = (id: string): ViewConfig => DEFAULT_VIEWS.find((v) => v.id === id)!.config(caps);

export function modelDriver(view: ViewConfig): ContractDriver {
  const port = memoryPort(structuredClone(ITEMS), structuredClone(GROUPS));
  const model = createViewModel(port, view);
  let last: unknown;
  const run = (id: string, args?: Record<string, unknown>) => {
    const r = model.dispatch(id, args);
    if (r.inverse !== undefined) last = r.inverse;
    return r;
  };
  return {
    rows: () => model.items().map((r) => ({ id: r.id, label: r.label, chips: r.chips.map((c) => c.label), selected: r.selected })),
    scopeIds: () => model.scopes().map((s) => s.id),
    goTo: (scope) => void run('set-scope', { group: scope }),
    select: (ids) => void run('select', { ids }),
    selectAllMatching: () => void run('select-all'),
    header: () => model.selection().header,
    liveText: () => model.selection().liveText,
    inspectedIds: () => model.inspected().map((r) => r.id),
    tagState: (g) => model.tagging().find((t) => t.group === g)!.state,
    tagDelta: (g) => model.tagging().find((t) => t.group === g)!.delta,
    toggleTag: (g) => void run('toggle-tag', { group: g }),
    tagNew: (name) => void run('tag-new', { name }),
    createItem: (title) => void run('create-item', { record: { title } }),
    removeFromScope: () => void run('remove-from-scope'),
    deleteSelected: () => void run('delete'),
    undo: () => void run('revert', { inverse: last }),
    messages: () => model.state().messages.flatMap((m) => [m.text, m.fix ?? '']),
    enabledCommands: () => model.commands().filter((c) => c.enabled).map((c) => c.id),
    disabledReason: (c) => model.commands().find((x) => x.id === c)?.reason,
    isDestructive: (c) => model.commands().find((x) => x.id === c)?.destructive === true,
    setFilter: (text) => void run('set-filter', { text }),
    roundTrip: () => {
      const link = viewToLink(model.toSavedView('v'), 'https://example.org/app');
      const back = viewFromLink(link.url);
      if (!back) throw new Error('the link did not read back');
      model.applySavedView(back);
      const s = model.state();
      return { scope: s.scope.kind === 'group' ? s.scope.group : s.scope.kind === 'unfiled' ? '(unfiled)' : '(all)', filter: s.filterText };
    },
    currentScope: () => {
      const s = model.state().scope;
      return s.kind === 'group' ? s.group : s.kind === 'unfiled' ? '(unfiled)' : '(all)';
    },
  };
}

for (const id of ['three-pane', 'file-manager', 'gallery', 'faceted', 'miller']) {
  describeViewContract(`model, ${id}`, () => modelDriver(lensOf(id)));
}

describe('selection across a filter follows the lens', () => {
  const drive = (policy: 'keep-visible' | 'drop') => {
    const view = { ...lensOf('three-pane'), interaction: { ...lensOf('three-pane').interaction, selectionAcrossFilter: policy } };
    const model = createViewModel(memoryPort(structuredClone(ITEMS), structuredClone(GROUPS)), view);
    model.dispatch('select', { ids: ['a', 'b'] });
    model.dispatch('set-filter', { text: 'apple' });
    return model.selection();
  };
  it('keep-visible keeps the hidden selection and counts it', () => {
    expect(drive('keep-visible')).toMatchObject({ count: 2, hiddenSelectedCount: 1 });
  });
  it('drop forgets what the filter hides', () => {
    expect(drive('drop')).toMatchObject({ count: 1, hiddenSelectedCount: 0 });
  });
});

describe('the model refuses what it cannot do, with a reason', () => {
  it('an unknown command, and a disabled one, come back as a message and change nothing', () => {
    const model = createViewModel(memoryPort(structuredClone(ITEMS), structuredClone(GROUPS)), lensOf('three-pane'));
    expect(model.dispatch('nope').ok).toBe(false);
    const r = model.dispatch('delete');
    expect(r.ok).toBe(false);
    expect(r.messages[0]!.text).toMatch(/select items/);
    expect(model.items()).toHaveLength(4);
  });

  it('a smart group chip is shown but cannot be assigned or removed by hand', () => {
    const port = memoryPort(structuredClone(ITEMS), structuredClone(GROUPS), { smartMembers: { recent: ['b'] } });
    const model = createViewModel(port, lensOf('three-pane'));
    expect(model.items().find((r) => r.id === 'b')!.chips.find((c) => c.group === 'recent')).toMatchObject({ kind: 'smart', removable: false });
    model.dispatch('select', { ids: ['c'] });
    const r = model.dispatch('toggle-tag', { group: 'recent' });
    expect(r.ok).toBe(false);
    expect(r.messages[0]!.text).toMatch(/computed/);
  });

  it('an update notifies subscribers, and unsubscribing stops it', () => {
    const model = createViewModel(memoryPort(structuredClone(ITEMS), structuredClone(GROUPS)), lensOf('three-pane'));
    let calls = 0;
    const off = model.subscribe(() => calls++);
    model.dispatch('select', { ids: ['a'] });
    off();
    model.dispatch('select', { ids: ['b'] });
    expect(calls).toBe(1);
  });
});
