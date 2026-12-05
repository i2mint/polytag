/**
 * `ViewConfig`: the lens through which a collection is shown, as one plain, serialisable object.
 *
 * Four slots (ui-patterns §1.1, §3.3, revised in ADR 0001 §Revision 1): a **shell** (how many
 * panes), a **navigator** (how a group scope is picked), an item **layout** (how the items in
 * scope are drawn, a discriminated union on `kind`) and an **inspector**, plus the
 * **interaction** defaults. Selection, filter, sort and scope are *not* here: they live once in
 * the collection state, so switching layout keeps them. A named snapshot of a lens plus that
 * state is a {@link SavedView}.
 *
 * Every schema is strict: an unknown key is an error, not a silently kept extra, so nothing
 * that is not part of the lens (a token, a local id) can ride along into a share link. The
 * one opaque part is a saved view's `filter` (any JSON until zodal publishes a schema for its
 * filter expressions): what a filter holds goes into the link as it is.
 *
 * Tag-agnostic: families and navigator surfaces are named by string here; resolving them
 * against a group space is the tag-aware root's job.
 */

import { z } from 'zod';
import { stableStringify } from '../model/snapshot.js';

/** Slot 1: how many panes, and what lives in each. */
export const ShellSchema = z.enum(['single', 'two-pane', 'three-pane']);
export type Shell = z.infer<typeof ShellSchema>;

/**
 * Slot 2: how the user picks a group scope: `auto`, or one of `@zodal/groups-ui`'s navigator
 * surfaces (`tree`, `columns` for Miller columns, `facets`, `groupChips` for the phone
 * browser). `auto` lets the app choose by the space's profile (groups-ui's `(surface,
 * profile)` scores: filesystem -> tree, polyhierarchy/thesaurus -> columns, flat tags -> facets).
 */
export const NavigatorSurfaceSchema = z.enum(['auto', 'tree', 'columns', 'facets', 'groupChips']);
export type NavigatorSurface = z.infer<typeof NavigatorSurfaceSchema>;

/**
 * `spaces`: the group spaces the `facets` surface shows, one panel each, in this order (ADR 0005).
 * Default: every space the data has, when it has more than one.
 */
export const NavigatorConfigSchema = z.strictObject({ surface: NavigatorSurfaceSchema, spaces: z.array(z.string().min(1)).min(1).optional() });
export type NavigatorConfig = z.infer<typeof NavigatorConfigSchema>;

/** A family (a set of sibling tags, such as `status`) named by its key in the group space. */
export const FamilyRefSchema = z.strictObject({ family: z.string().min(1) });
export type FamilyRef = z.infer<typeof FamilyRefSchema>;

/**
 * Which items a triage view works through: the `untagged` ones, those a `query` matches (a text
 * `filter`, as a saved view's), or those matched by the text filter of a saved view of THIS app (`savedView: id`; only its text filter counts, not its scope, sort or group). A
 * saved view's id is local: it is never put in a share link (`inlineSavedViews` first turns it into
 * the `query` it stands for, and a link that arrives naming one is refused).
 */
export const TriageSourceSchema = z.union([
  z.literal('untagged'),
  z.strictObject({ savedView: z.string().min(1) }),
  z.strictObject({ query: z.strictObject({ filter: z.json().optional() }) }),
]);
export type TriageSource = z.infer<typeof TriageSourceSchema>;

/** Slot 3: how the items in scope are drawn. Type-specific settings are required where the layout needs them. */
export const LayoutConfigSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('table'), tagColumn: z.string().optional() }),
  z.strictObject({ kind: z.literal('list') }),
  z.strictObject({
    kind: z.literal('cards'),
    cover: z.string().optional(),
    size: z.enum(['sm', 'md', 'lg']).optional(),
    masonry: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal('board'),
    groupBy: FamilyRefSchema,
    subGroupBy: FamilyRefSchema.optional(),
    /** What a card in several columns' tags does. Explicit, because polyhierarchy makes it load-bearing. */
    multiValue: z.enum(['duplicate', 'primary', 'forbid']),
    showEmpty: z.boolean(),
  }),
  z.strictObject({ kind: z.literal('calendar'), dateField: z.string().min(1), range: z.enum(['month', 'week']) }),
  z.strictObject({ kind: z.literal('timeline'), startField: z.string().min(1), endField: z.string().optional() }),
  z.strictObject({ kind: z.literal('triage'), source: TriageSourceSchema }),
]);
export type LayoutConfig = z.infer<typeof LayoutConfigSchema>;
export type LayoutKind = LayoutConfig['kind'];

/** Slot 4: what is shown for the selected item(s), or `false` for no inspector. */
export const InspectorConfigSchema = z.union([
  z.literal(false),
  z.strictObject({ sections: z.array(z.enum(['fields', 'memberships', 'notes', 'preview'])).min(1) }),
]);
export type InspectorConfig = z.infer<typeof InspectorConfigSchema>;

/** Which fields a layout shows (columns, or card fields), and in what order. */
export const FieldsConfigSchema = z.strictObject({
  order: z.array(z.string()),
  hidden: z.array(z.string()).optional(),
});
export type FieldsConfig = z.infer<typeof FieldsConfigSchema>;

/** Interaction defaults (ui-patterns §3.3). */
export const InteractionConfigSchema = z.strictObject({
  tagCommit: z.enum(['immediate', 'staged']),
  /** A drop onto a group adds the membership by default (decision D15); `move` also removes the source one. */
  dragDefault: z.enum(['add', 'move']),
  /** Whether a selection survives a filter change that hides some of it. */
  selectionAcrossFilter: z.enum(['keep-visible', 'drop']),
});
export type InteractionConfig = z.infer<typeof InteractionConfigSchema>;

/** The interaction defaults every view starts from. */
export const DEFAULT_INTERACTION: InteractionConfig = Object.freeze({
  tagCommit: 'immediate',
  dragDefault: 'add',
  selectionAcrossFilter: 'keep-visible',
});

/** The lens: shell, navigator, layout, inspector, fields and interaction. */
export const ViewConfigSchema = z.strictObject({
  shell: ShellSchema,
  navigator: NavigatorConfigSchema.optional(),
  layout: LayoutConfigSchema,
  inspector: InspectorConfigSchema.optional(),
  fields: FieldsConfigSchema.optional(),
  interaction: InteractionConfigSchema,
});
export type ViewConfig = z.infer<typeof ViewConfigSchema>;

/**
 * A named snapshot: a lens plus the collection state it was saved with. No autosave: the app
 * compares the live state with the snapshot (see {@link isDirty}) and offers to save.
 *
 * `filter` is the collection's filter expression (zodal core's), kept opaque here; it must be
 * plain JSON data. `group` groups the items of a list or table layout; a board's columns come
 * from its own `layout.groupBy`, which wins for that layout.
 */
export const SavedViewSchema = z.strictObject({
  name: z.string().min(1),
  viewConfig: ViewConfigSchema,
  filter: z.json().optional(),
  sort: z.array(z.strictObject({ field: z.string().min(1), direction: z.enum(['asc', 'desc']) })).optional(),
  group: FamilyRefSchema.optional(),
  scope: z
    .strictObject({ group: z.string().optional(), descendants: z.boolean(), includeSmart: z.boolean() })
    .optional(),
  /** The facets' choices (ADR 0005): for each space, the values chosen; ANY value within a space, EVERY space. */
  facets: z.record(z.string().min(1), z.array(z.string()).min(1)).optional(),
});
export type SavedView = z.infer<typeof SavedViewSchema>;

/** A saved view with an id of its own, as an app keeps it. The id is local: it is never part of a `SavedView` (and so never in a link). */
export const SavedViewRecordSchema = z.strictObject({ id: z.string().min(1), ...SavedViewSchema.shape });
export type SavedViewRecord = z.infer<typeof SavedViewRecordSchema>;

/** Does this lens name a saved view by its local id? */
export function namesSavedView(view: ViewConfig): boolean {
  const l = view.layout;
  return l.kind === 'triage' && typeof l.source === 'object' && 'savedView' in l.source;
}

/** Longest chain of saved views followed (a source can name a saved view whose source names another...). */
export const MAX_SAVED_VIEW_DEPTH = 32;

/**
 * What a triage source asks for: the text filter that narrows the unfiled items (`{}` for all of
 * them), or why it cannot be read (a saved view that is not found, that could not be looked up, that
 * loops back on itself, or that is nested too deeply). Only the text filter of a saved view is used:
 * its scope, sort and group are not part of a queue of unfiled items. One definition, used by the
 * model and by `inlineSavedViews`, so a shared link means the queue the sender saw.
 */
export function resolveTriageSource(
  source: TriageSource,
  resolve: (id: string) => SavedViewRecord | undefined,
): { readonly text?: string } | { readonly problem: string } {
  const textOf = (f: unknown): string | undefined => (typeof f === 'object' && f !== null && !Array.isArray(f) && typeof (f as { text?: unknown }).text === 'string' ? (f as { text: string }).text : undefined);
  const seen: string[] = [];
  let current: TriageSource = source;
  for (;;) {
    if (current === 'untagged') return {};
    if ('query' in current) return { text: textOf(current.query.filter) };
    const id: string = current.savedView;
    if (seen.includes(id)) return { problem: `the saved views loop back on themselves (${[...seen, id].join(' → ')}): a cycle` };
    if (seen.length >= MAX_SAVED_VIEW_DEPTH) return { problem: `saved views nested more than ${MAX_SAVED_VIEW_DEPTH} deep: ${seen.slice(0, 3).join(' → ')} → …` };
    seen.push(id);
    let rec: SavedViewRecord | undefined;
    try {
      rec = resolve(id);
    } catch (error) {
      return { problem: `the saved view ${JSON.stringify(id)} could not be read: ${error instanceof Error ? error.message : String(error)}` };
    }
    if (!rec) return { problem: `there is no saved view ${JSON.stringify(id)}` };
    const l: LayoutConfig = rec.viewConfig.layout;
    if (l.kind === 'triage' && l.source !== 'untagged') {
      current = l.source;
      continue;
    }
    return { text: textOf(rec.filter) };
  }
}

/**
 * The lens with a saved-view reference replaced by the query it stands for (the saved view's text
 * filter and nothing else of it), so it can go into a link. Throws when the reference cannot be
 * resolved (not found, a cycle, too deep).
 */
export function inlineSavedViews(view: ViewConfig, resolve: (id: string) => SavedViewRecord | undefined): ViewConfig {
  const l = view.layout;
  if (l.kind !== 'triage' || typeof l.source !== 'object' || !('savedView' in l.source)) return view;
  const r = resolveTriageSource(l.source, resolve);
  if ('problem' in r) throw new Error(`${r.problem}: it cannot be put in a link`);
  return { ...view, layout: { kind: 'triage', source: { query: r.text !== undefined ? { filter: { text: r.text } } : {} } } };
}

/** Parse and validate a view config; throws a `ZodError` naming every problem. */
export const parseViewConfig = (raw: unknown): ViewConfig => ViewConfigSchema.parse(raw);

/** Parse and validate a saved view; throws a `ZodError` naming every problem. */
export const parseSavedView = (raw: unknown): SavedView => SavedViewSchema.parse(raw);

/** Structural dirty marker: does the live view differ from its saved snapshot? */
export function isDirty(saved: SavedView, live: SavedView): boolean {
  // the facets' choices compare as sets, and no choice is the same as an empty `facets`
  const norm = (v: SavedView): SavedView => {
    const entries = Object.entries(v.facets ?? {}).filter(([, xs]) => xs.length > 0).map(([k, xs]) => [k, [...new Set(xs)].sort()] as const);
    const { facets: _drop, ...rest } = v;
    return entries.length ? { ...rest, facets: Object.fromEntries(entries) } : rest;
  };
  return stableStringify(norm(saved)) !== stableStringify(norm(live));
}
