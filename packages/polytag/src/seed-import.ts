/**
 * Importing a whole collection (records and every named space) into one the backend already
 * holds: `planSeedImport` is `planImport` per space, with the records' content carried in the
 * space nodes (as `fromCollectionSeed` does), and `applySeedImport` writes the settled plan.
 * Additive like `planImport`: nothing the incoming data lacks is deleted; the playground shows
 * the plan before anything is written into a backend that is not empty.
 */

import { type ApplyResult, type ConflictResolution, type ImportAction, type ImportPlan, type PlanEntry, type PlanOptions, applyImport, planImport } from './import-plan.js';
import { type CollectionSeed, fromCollectionSeed, toCollectionSeed } from './collection-seed.js';
import type { SpaceSnapshot } from './model/snapshot.js';

/** A plan per space name, and the counts over all of them. */
export interface SeedImportPlan {
  readonly spaces: Readonly<Record<string, ImportPlan>>;
  readonly summary: Readonly<Record<ImportAction, number>>;
  /** Record ids that are in the incoming collection. */
  readonly incomingRecords: readonly string[];
}

/** Options of {@link planSeedImport}. */
export interface SeedImportOptions extends PlanOptions {
  /** The space that carries the records' content. Default: the first space of the incoming collection. */
  readonly primary?: string;
}

const EMPTY: SpaceSnapshot = { nodes: [], edges: [] };
const withContent = (seed: CollectionSeed, name: string): SpaceSnapshot => (seed.spaces[name] ? fromCollectionSeed(seed, { primary: name }).space : { nodes: [...seed.records], edges: [] });

/** Plan importing `incoming` into `existing`. Pure; nothing is written. */
export function planSeedImport(existing: CollectionSeed, incoming: CollectionSeed, options: SeedImportOptions = {}): SeedImportPlan {
  const names = [...new Set([...Object.keys(incoming.spaces), ...Object.keys(existing.spaces)])];
  const spaces: Record<string, ImportPlan> = {};
  const summary = { create: 0, update: 0, skip: 0, conflict: 0 };
  for (const name of names) {
    const inc = incoming.spaces[name] ? withContent(incoming, name) : EMPTY;
    const ex = existing.spaces[name] ? withContent(existing, name) : EMPTY;
    const plan = planImport(ex, inc, options);
    spaces[name] = plan;
    for (const k of Object.keys(summary) as ImportAction[]) summary[k] += plan.summary[k];
  }
  return { spaces, summary, incomingRecords: incoming.records.map((r) => r.id) };
}

/** The outcome of {@link applySeedImport}. */
export type ApplySeedResult = { readonly ok: true; readonly seed: CollectionSeed } | { readonly ok: false; readonly conflicts: readonly PlanEntry[] };

/** Apply a plan made by {@link planSeedImport} to `existing`; refuses (with the conflicts) while any is unresolved. */
export function applySeedImport(existing: CollectionSeed, plan: SeedImportPlan, { resolve, primary }: { resolve?: ConflictResolution; primary?: string } = {}): ApplySeedResult {
  const names = Object.keys(plan.spaces);
  const main = primary ?? names[0];
  const merged: Record<string, SpaceSnapshot> = {};
  const conflicts: PlanEntry[] = [];
  for (const name of names) {
    const r: ApplyResult = applyImport(existing.spaces[name] ? withContent(existing, name) : EMPTY, plan.spaces[name]!, { resolve });
    if (r.ok) merged[name] = r.space;
    else conflicts.push(...r.conflicts);
  }
  if (conflicts.length) return { ok: false, conflicts };
  const records = [...new Set([...existing.records.map((r) => r.id), ...plan.incomingRecords])];
  const { [main ?? '']: space = EMPTY, ...rest } = merged;
  return { ok: true, seed: toCollectionSeed({ space, spaces: rest, records }, { primary: main ?? 'groups' }) };
}
