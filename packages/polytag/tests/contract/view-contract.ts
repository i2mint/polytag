/**
 * The 12-point view contract (i2mint/polytag#3, ui-patterns §4), written once. A renderer or a
 * model supplies a `ContractDriver` ("do this gesture, read that state") over a fresh dataset
 * (`ITEMS`, `GROUPS` of tests/support/memory-port.ts); `describeViewContract` runs every point.
 *
 * `pending` lists points a driver does not honour yet. They run as `it.fails`: the run is
 * green while the point fails, and RED the moment it starts to pass, so the entry must then be
 * removed. A renderer cannot quietly claim a point it does not meet.
 *
 * A gesture may answer with a Promise (a driver over an asynchronous port, ADR 0004): every
 * gesture is awaited, so the same points run over both.
 */
import { describe, expect, it } from 'vitest';

export type Point = 'M1' | 'M1b' | 'M2' | 'M2b' | 'M3' | 'M4' | 'M5' | 'M6' | 'M7' | 'M8' | 'M9' | 'M10' | 'M11' | 'M12';

export interface ContractRow {
  id: string;
  label: string;
  chips: string[]; // group labels
  selected: boolean;
}

export interface ContractDriver {
  rows(): ContractRow[];
  scopeIds(): string[];
  goTo(scope: string): void | Promise<void>;
  /** Select exactly these ids (a click, a shift-click: whatever the driver does). */
  select(ids: string[]): void | Promise<void>;
  selectAllMatching(): void | Promise<void>;
  header(): 'none' | 'some' | 'all';
  /** What a screen reader hears about the selection. */
  liveText(): string;
  inspectedIds(): string[];
  tagState(group: string): 'none' | 'some' | 'all';
  tagDelta(group: string): string;
  toggleTag(group: string): void | Promise<void>;
  tagNew(name: string): void | Promise<void>;
  createItem(title: string): void | Promise<void>;
  removeFromScope(): void | Promise<void>;
  deleteSelected(): void | Promise<void>;
  /** Undo the last change (the app's history running the inverse). */
  undo(): void | Promise<void>;
  messages(): string[];
  /** The ids of the commands that are enabled, and why a disabled one is not. */
  enabledCommands(): string[];
  disabledReason(command: string): string | undefined;
  isDestructive(command: string): boolean;
  setFilter(text: string): void | Promise<void>;
  /** The scope and filter after going through a share link and back. */
  roundTrip(): { scope: string; filter: string };
  currentScope(): string;
}

export interface ContractOptions {
  pending?: readonly Point[];
}

const ids = (rows: ContractRow[]) => rows.map((r) => r.id).sort();

export function describeViewContract(name: string, makeDriver: () => ContractDriver | Promise<ContractDriver>, { pending = [] }: ContractOptions = {}): void {
  const point = (p: Point, title: string, body: (d: ContractDriver) => void | Promise<void>) => {
    if (!pending.includes(p)) {
      it(`${p} ${title}`, async () => body(await makeDriver()));
      return;
    }
    // pending: an assertion must fail (any other error is a bug in the driver, not a missing feature),
    // and when the point passes the run goes red until the entry is removed
    it(`${p} ${title} (pending)`, async () => {
      try {
        await body(await makeDriver());
      } catch (error) {
        if (error instanceof Error && error.name === 'AssertionError') return;
        throw error;
      }
      throw new Error(`${p} now passes: remove it from \`pending\``);
    });
  };

  describe(`view contract: ${name}`, () => {
    point('M1', 'memberships are shown on every item', async (d) => {
      const a = d.rows().find((r) => r.id === 'a')!;
      expect(a.chips.sort()).toEqual(['Baking', 'To do']);
      expect(d.rows().find((r) => r.id === 'c')!.chips).toEqual([]);
    });

    point('M2', 'select none, some, all, with a header and a count heard aloud', async (d) => {
      expect(d.header()).toBe('none');
      await d.select(['a']);
      expect(d.header()).toBe('some');
      expect(d.liveText()).toMatch(/1 item selected/);
      await d.select(d.rows().map((r) => r.id));
      expect(d.header()).toBe('all');
      await d.select([]);
      expect(d.header()).toBe('none');
    });

    point('M2b', 'select-all means all matching, and says how many', async (d) => {
      await d.setFilter('cake');
      await d.selectAllMatching();
      expect(d.liveText()).toMatch(/All 1 matching item selected/);
      await d.setFilter('');
      await d.selectAllMatching();
      expect(d.liveText()).toMatch(/All 4 matching items selected/);
    });

    point('M3', 'the inspector shows what is selected', async (d) => {
      await d.select(['b', 'c']);
      expect(d.inspectedIds().sort()).toEqual(['b', 'c']);
    });

    point('M4', 'a tag can be added, removed and created without a pointer', async (d) => {
      await d.select(['c']);
      await d.toggleTag('x');
      expect(d.rows().find((r) => r.id === 'c')!.chips).toEqual(['Baking']);
      await d.toggleTag('x');
      expect(d.rows().find((r) => r.id === 'c')!.chips).toEqual([]);
      await d.tagNew('Weeknight');
      expect(d.rows().find((r) => r.id === 'c')!.chips).toEqual(['Weeknight']);
    });

    point('M5', 'bulk tagging is tri-state, and says what choosing does', async (d) => {
      await d.select(['a', 'b']); // a is in x, b is not
      expect(d.tagState('x')).toBe('some');
      expect(d.tagDelta('x')).toBe('add Baking to 1 item');
      await d.toggleTag('x');
      expect(d.tagState('x')).toBe('all');
      expect(d.tagDelta('x')).toBe('remove Baking from 2 items');
      await d.toggleTag('x');
      expect(d.tagState('x')).toBe('none');
    });

    point('M6', 'a new item is created in the scope', async (d) => {
      await d.goTo('x');
      await d.createItem('Eclair');
      const eclair = d.rows().find((r) => r.label === 'Eclair');
      expect(eclair?.chips).toEqual(['Baking']);
    });

    point('M7', 'removing from a group is not deleting; delete is marked destructive and works from anywhere', async (d) => {
      await d.goTo('x');
      await d.select(['a']);
      await d.removeFromScope();
      expect(d.rows().map((r) => r.id)).not.toContain('a');
      await d.goTo('(all)');
      expect(ids(d.rows())).toEqual(['a', 'b', 'c', 'd']);
      expect(d.isDestructive('delete')).toBe(true);
      expect(d.isDestructive('remove-from-scope')).toBe(false);
      expect(d.disabledReason('remove-from-scope')).toMatch(/group/);
      await d.select(['a']);
      await d.deleteSelected();
      expect(ids(d.rows())).toEqual(['b', 'c', 'd']);
    });

    point('M8', 'undo takes back a tag and a delete', async (d) => {
      await d.select(['c']);
      await d.toggleTag('x');
      await d.undo();
      expect(d.rows().find((r) => r.id === 'c')!.chips).toEqual([]);
      await d.select(['c']);
      await d.deleteSelected();
      expect(ids(d.rows())).not.toContain('c');
      await d.undo();
      expect(ids(d.rows())).toContain('c');
    });

    point('M9', 'a rule violation is a message that says what to do, and nothing is applied', async (d) => {
      await d.select(['a']); // a is already "To do": one status tag only
      await d.toggleTag('done');
      expect(d.rows().find((r) => r.id === 'a')!.chips.sort()).toEqual(['Baking', 'To do']);
      const text = d.messages().join(' ');
      expect(text).toMatch(/only one status/);
      expect(text).toMatch(/remove To do first/);
    });

    point('M10', 'the unfiled items are reachable', async (d) => {
      expect(d.scopeIds()).toContain('(unfiled)');
      await d.goTo('(unfiled)');
      expect(ids(d.rows())).toEqual(['c']);
    });

    point('M11', 'every gesture is a command, enabled or disabled with its reason', async (d) => {
      const need = ['select', 'select-all', 'clear-selection', 'set-scope', 'set-filter', 'tag', 'untag', 'toggle-tag', 'tag-new', 'create-item', 'remove-from-scope', 'delete', 'revert'];
      await d.select(['a']);
      expect(need.filter((c) => d.enabledCommands().includes(c) || d.disabledReason(c) !== undefined)).toEqual(need);
      await d.select([]);
      expect(d.enabledCommands()).not.toContain('delete');
      expect(d.disabledReason('delete')).toMatch(/select items/);
    });

    point('M12', 'the scope and the filter survive a share link, with no local record in it', async (d) => {
      await d.goTo('x');
      await d.setFilter('apple');
      expect(d.roundTrip()).toEqual({ scope: 'x', filter: 'apple' });
      await d.goTo('(unfiled)');
      expect(d.roundTrip().scope).toBe('(unfiled)');
    });

    point('M1b', 'labels come out as text, never as markup', async (d) => {
      const evil = d.rows().find((r) => r.id === 'd')!;
      expect(evil.label).toContain('<img');
    });
  });
}
