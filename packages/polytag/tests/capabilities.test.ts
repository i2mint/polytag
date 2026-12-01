import { describe, expect, it } from 'vitest';
import { capabilitiesOf, polytag, type SpaceSnapshot } from '../src/index.js';
import { availableViews, defaultViewMenu } from '../src/views/index.js';

const edge = (i: number, parent: string, child: string) => ({ id: `e${i}`, parent, child, kind: 'contains' });
const status: SpaceSnapshot = {
  nodes: [{ id: 'status', family: { maxPerItem: 1 } }, { id: 'todo' }, { id: 'done' }, { id: 'a' }],
  edges: [edge(0, 'status', 'todo'), edge(1, 'status', 'done'), edge(2, 'todo', 'a')],
};
const labels: SpaceSnapshot = { nodes: [{ id: 'x' }, { id: 'a' }], edges: [edge(0, 'x', 'a')] };

describe('capabilitiesOf: what a collection offers the view menu', () => {
  it('families come from every space, and an exclusive one says so', () => {
    const caps = capabilitiesOf({ groups: labels, workflow: status }, { profile: 'flatTags' });
    expect(caps.families).toEqual([{ name: 'status', exclusive: true }]);
  });

  it('a family with no one-tag limit is not exclusive; the same family in two spaces is exclusive only if both say so', () => {
    const loose: SpaceSnapshot = { nodes: [{ id: 'status', family: { maxPerItem: 3 } }, { id: 'a' }], edges: [edge(0, 'status', 'a')] };
    expect(capabilitiesOf({ s: loose }, {}).families).toEqual([{ name: 'status', exclusive: false }]);
    expect(capabilitiesOf({ s: loose, t: status }, {}).families).toEqual([{ name: 'status', exclusive: false }]);
  });

  it('no family is no `families` key; the profile gives the cap on groups per item', () => {
    const caps = capabilitiesOf({ groups: labels }, { profile: 'folksonomy' });
    expect(caps.families).toBeUndefined();
    expect(caps.maxGroupsPerItem).toBeNull();
  });

  it('roles the caller knows are carried, and win over nothing', () => {
    expect(capabilitiesOf({ groups: labels }, { roles: { date: 'when' } }).roles).toEqual({ date: 'when' });
  });

  it('a space in a second position enables the board in the menu', () => {
    const board = availableViews(defaultViewMenu(), capabilitiesOf({ groups: labels, workflow: status }, {})).find((m) => m.id === 'board')!;
    expect(board.enabled).toBe(true);
  });

  it('the facade uses it: a family in a secondary space offers the board', async () => {
    const app = await polytag({ data: { seed: { records: [{ id: 'a' }], spaces: { groups: labels, workflow: status } } }, view: 'board' });
    expect(app.viewId).toBe('board');
  });
});
