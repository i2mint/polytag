/**
 * The board projection (i2mint/polytag#3, slice S5): a family's tags as columns, a card in the
 * column of its tag. Pure: rows and groups in, columns out; the DOM is `renderLayout`'s.
 *
 * `multiValue` says what a card with several of the family's tags does (the family is not
 * always exclusive, and a polyhierarchy makes it load-bearing): `primary` puts it in the first
 * tag's column only, `duplicate` in each (counted once in `distinct`), `forbid` sets it apart
 * in `conflicts` (shown, never hidden) so the one-tag rule is visible when it is broken.
 * Cards with none of the family's tags are in `none`. Only static memberships make a column.
 *
 * Tag-agnostic.
 */

import type { GroupInfo, ItemRow } from './model.js';

export interface BoardOptions {
  /** The family whose tags are the columns. */
  readonly family: string;
  readonly multiValue: 'duplicate' | 'primary' | 'forbid';
  /** Keep a column nobody is in. */
  readonly showEmpty: boolean;
}

export interface BoardColumn<R extends object = Record<string, unknown>> {
  readonly id: string;
  readonly label: string;
  readonly cards: readonly ItemRow<R>[];
}

export interface Board<R extends object = Record<string, unknown>> {
  readonly columns: readonly BoardColumn<R>[];
  /** Cards with none of the family's tags. */
  readonly none: readonly ItemRow<R>[];
  /** Cards with several of the family's tags under `multiValue: 'forbid'`. */
  readonly conflicts: readonly ItemRow<R>[];
  /** How many different cards there are (a duplicated card counts once). */
  readonly distinct: number;
}

/** Lay `rows` out in the columns of `family` over `groups` (in their order). */
export function boardOf<R extends object>(rows: readonly ItemRow<R>[], groups: readonly GroupInfo[], options: BoardOptions): Board<R> {
  // first of a repeated id wins; only static memberships place a card (an inherited or smart chip does not), which can differ from what a group scope shows
  const columnGroups = groups.filter((g, i) => g.family === options.family && !g.smart && groups.findIndex((x) => x.id === g.id) === i);
  const cards = new Map<string, ItemRow<R>[]>(columnGroups.map((g) => [g.id, []]));
  const none: ItemRow<R>[] = [];
  const conflicts: ItemRow<R>[] = [];
  for (const row of rows) {
    const tags = [...new Set(row.chips.filter((c) => c.kind === 'static' && cards.has(c.group)).map((c) => c.group))];
    if (tags.length === 0) none.push(row);
    else if (tags.length > 1 && options.multiValue === 'forbid') conflicts.push(row);
    else for (const g of options.multiValue === 'duplicate' ? tags : tags.slice(0, 1)) cards.get(g)!.push(row);
  }
  const columns = columnGroups
    .map((g): BoardColumn<R> => ({ id: g.id, label: g.label ?? g.id, cards: cards.get(g.id)! }))
    .filter((c) => options.showEmpty || c.cards.length > 0);
  return { columns, none, conflicts, distinct: rows.length };
}
