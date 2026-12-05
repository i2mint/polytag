/**
 * Importing a whole collection (records and every named space) into one the backend already
 * holds: `planSeedImport` is `planImport` over the records (as one list of nodes, planned once)
 * and over each named space (its structure: the space nodes of a seed are bare for records, so
 * an item's content is never planned twice), and `applySeedImport` writes the settled plan.
 * Additive like `planImport`: nothing the incoming data lacks is deleted. The playground shows
 * the plan before anything is written into a backend that is not empty.
 */

import { type ApplyResult, type ConflictResolution, type ImportAction, type ImportPlan, type PlanEntry, type PlanOptions, applyImport, planImport } from './import-plan.js';
import type { CollectionSeed } from './collection-seed.js';
import type { SpaceSnapshot } from './model/snapshot.js';

/** A plan for the records, one per space, and the counts over all of them. */
export interface SeedImportPlan {
  /** The items: one node each, content compared. */
  readonly records: ImportPlan;
  /** The structure of each named space (`Object.hasOwn` names only). */
  readonly spaces: Readonly<Record<string, ImportPlan>>;
  readonly summary: Readonly<Record<ImportAction, number>>;
}

const EMPTY: SpaceSnapshot = { nodes: [], edges: [] };
const own = <T>(o: Readonly<Record<string, T>>, k: string): T | undefined => (Object.hasOwn(o, k) ? o[k] : undefined);
const asSpace = (records: CollectionSeed['records']): SpaceSnapshot => ({ nodes: records, edges: [] });

/** Plan importing `incoming` into `existing`. Pure; nothing is written. */
export function planSeedImport(existing: CollectionSeed, incoming: CollectionSeed, options: PlanOptions = {}): SeedImportPlan {
  const names = [...new Set([...Object.keys(incoming.spaces), ...Object.keys(existing.spaces)])];
  const records = planImport(asSpace(existing.records), asSpace(incoming.records), options);
  const spaces = Object.fromEntries(names.map((name) => [name, planImport(own(existing.spaces, name) ?? EMPTY, own(incoming.spaces, name) ?? EMPTY, options)]));
  const summary = { create: 0, update: 0, skip: 0, conflict: 0 };
  for (const p of [records, ...Object.values(spaces)]) for (const k of Object.keys(summary) as ImportAction[]) summary[k] += p.summary[k];
  return { records, spaces, summary };
}

/** The outcome of {@link applySeedImport}. */
export type ApplySeedResult = { readonly ok: true; readonly seed: CollectionSeed } | { readonly ok: false; readonly conflicts: readonly PlanEntry[] };

/** Apply a plan made by {@link planSeedImport} to the `existing` it was made for; refuses (with the conflicts) while any is unresolved. */
export function applySeedImport(existing: CollectionSeed, plan: SeedImportPlan, { resolve }: { resolve?: ConflictResolution } = {}): ApplySeedResult {
  const conflicts: PlanEntry[] = [];
  const settle = (before: SpaceSnapshot, p: ImportPlan): SpaceSnapshot => {
    const r: ApplyResult = applyImport(before, p, { resolve });
    if (r.ok) return r.space;
    conflicts.push(...r.conflicts);
    return before;
  };
  const records = settle(asSpace(existing.records), plan.records).nodes;
  const spaces = Object.fromEntries(Object.entries(plan.spaces).map(([name, p]) => [name, settle(own(existing.spaces, name) ?? EMPTY, p)]));
  if (conflicts.length) return { ok: false, conflicts };
  return { ok: true, seed: { records, spaces } };
}
