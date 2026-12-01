/**
 * The one call (i2mint/polytag#4): `polytag({ data, backend, spaces, view })` composes what the
 * package already has, headless, and hands back an app object.
 *
 * ```ts
 * const app = await polytag({
 *   data: { text, format: 'auto', grammar: 'auto' },        // or { seed } for an existing collection
 *   backend: { name: 'bifurcated', options: { metadata: { name: 'localStorage' }, content: { name: 'inMemory' } } },
 *   spaces: { groups: { profile: 'auto' } },                // per space; inferred when absent
 *   view: 'three-pane',                                     // a menu id, or a full ViewConfig
 * });
 * app.collection; app.spaces; app.view; app.toCode();
 * ```
 *
 * Nothing here re-implements an upstream piece: the read is `readText`, the records and spaces
 * are `toCollectionSeed`, the menu is `availableViews(defaultViewMenu(), caps)`, the features
 * are `featuresOf`. The facade adds the composition, a stand-in profile inference (until
 * zodal-groups publishes `inferProfile`, i2mint/zodal-groups#4), shape validation of the
 * backend descriptor (the backend catalog, polytag#2, is not built yet, so a backend is a
 * descriptor passed through, not resolved), and the code exporter.
 *
 * The exporter writes the call that reproduces the app. A value under a key that names a
 * secret (`apiKey`, `token`, `password`, `authorization`...) never appears: the code carries a
 * `process.env.POLYTAG_...` reference in its place.
 */

import type { Diagnostic } from './grammar.js';
import { readText } from './io.js';
import { type CollectionSeed, toCollectionSeed } from './collection-seed.js';
import { featuresOf } from './model/features.js';
import type { SpaceSnapshot } from './model/snapshot.js';
import {
  type CollectionCapabilities,
  type MenuItem,
  type ViewConfig,
  ViewConfigSchema,
  availableViews,
  defaultViewMenu,
} from './views/index.js';

/** The profile of a group space: how its groups relate (the zodal-groups vocabulary). */
export type SpaceProfile = 'flatTags' | 'polyhierarchy' | 'filesystem' | (string & {});

/** A backend descriptor: a name and options; `bifurcated` splits metadata from content. */
export interface BackendConfig {
  readonly name: string;
  readonly options?: Readonly<Record<string, unknown>>;
}

export interface PolytagData {
  /** Text to read (format and grammar are detected unless given). */
  readonly text?: string;
  readonly filename?: string;
  /** A format id, or `auto`. */
  readonly format?: string;
  /** A grammar id, or `auto`. */
  readonly grammar?: string;
  readonly params?: Readonly<Record<string, unknown>>;
  /** An existing collection (records and named spaces), instead of text. */
  readonly seed?: CollectionSeed;
}

export interface SpaceConfig {
  /** A profile id, or `auto` (inferred from the space). */
  readonly profile?: SpaceProfile | 'auto';
}

export interface PolytagConfig {
  readonly data: PolytagData;
  readonly backend?: BackendConfig;
  readonly spaces?: Readonly<Record<string, SpaceConfig>>;
  /** A menu id (`three-pane`, `faceted`...) or a full {@link ViewConfig}. Default: the first suggested enabled view. */
  readonly view?: string | ViewConfig;
}

export interface PolytagSpace {
  readonly snapshot: SpaceSnapshot;
  readonly profile: SpaceProfile;
}

export interface PolytagApp {
  readonly collection: CollectionSeed;
  readonly spaces: Readonly<Record<string, PolytagSpace>>;
  readonly diagnostics: readonly Diagnostic[];
  readonly format?: string;
  readonly grammar?: string;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly backend?: BackendConfig;
  readonly view: ViewConfig;
  /** The menu id of `view`, when it came from the menu. */
  readonly viewId?: string;
  /** The ranked view menu for this collection, with what greys an entry out. */
  readonly viewMenu: readonly MenuItem[];
  /** The code that reproduces this app: secrets as `process.env` references, never values. */
  toCode(): string;
}

/** The profile a space's shape suggests: no nested groups is flat tags; nested with sharing is a polyhierarchy; nested without, a filesystem. */
export function inferProfile(space: SpaceSnapshot): SpaceProfile {
  const f = featuresOf(space);
  if (f.groupEdges.length === 0) return 'flatTags';
  return f.multiParentItems.length > 0 || f.multiParentGroups.length > 0 ? 'polyhierarchy' : 'filesystem';
}

const SECRET_KEY = /(secret|token|password|passwd|pwd|api[-_]?key|authorization|credential|private[-_]?key)/i;

/** Throws an Error naming what is wrong with a backend descriptor. */
function checkBackend(backend: BackendConfig, where = 'backend'): void {
  if (!backend || typeof backend.name !== 'string' || backend.name.trim() === '') {
    throw new Error(`${where}: a backend needs a non-empty name (e.g. { name: 'localStorage' })`);
  }
  if (backend.name === 'bifurcated') {
    const o = (backend.options ?? {}) as Record<string, unknown>;
    for (const part of ['metadata', 'content'] as const) {
      const sub = o[part] as BackendConfig | undefined;
      if (!sub) throw new Error(`${where}: 'bifurcated' needs options.${part} (a backend for the ${part})`);
      checkBackend(sub, `${where}.${part}`);
    }
  }
}

/** The view config for `view` (a menu id or a full config), or the default. */
function resolveView(view: PolytagConfig['view'], menu: readonly MenuItem[]): { view: ViewConfig; viewId?: string } {
  if (view !== undefined && typeof view !== 'string') return { view: ViewConfigSchema.parse(view) };
  if (typeof view === 'string') {
    const item = menu.find((m) => m.id === view);
    if (!item) throw new Error(`unknown view '${view}'; the menu has: ${menu.map((m) => m.id).join(', ')}`);
    if (!item.enabled || !item.config) {
      throw new Error(`view '${view}' is not available for this collection: ${item.gaps.map((g) => g.code).join(', ') || 'no config'}`);
    }
    return { view: item.config, viewId: item.id };
  }
  const first = menu.find((m) => m.enabled && m.suggested && m.config) ?? menu.find((m) => m.enabled && m.config);
  if (!first?.config) throw new Error('no view of the menu is available for this collection');
  return { view: first.config, viewId: first.id };
}

/** The one call. Rejects (with the diagnostics) when the data does not read, and on a config that does not fit. */
export async function polytag(config: PolytagConfig): Promise<PolytagApp> {
  const { data } = config;
  if (config.backend) checkBackend(config.backend);

  let collection: CollectionSeed;
  let diagnostics: readonly Diagnostic[] = [];
  let format: string | undefined;
  let grammar: string | undefined;
  let params: Readonly<Record<string, unknown>> | undefined;
  if (data.seed) {
    collection = data.seed;
  } else if (typeof data.text === 'string') {
    const auto = (v: string | undefined) => (v === undefined || v === 'auto' ? undefined : v);
    const read = await readText(data.text, {
      filename: data.filename,
      format: auto(data.format),
      grammar: auto(data.grammar),
      params: data.params,
    });
    diagnostics = read.diagnostics;
    if (!read.ok) {
      throw new Error(`the data does not read: ${read.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message).join('; ')}`);
    }
    collection = toCollectionSeed(read);
    format = read.format;
    grammar = read.grammar;
    params = read.params;
  } else {
    throw new Error('data needs `text` or `seed`');
  }

  const names = Object.keys(collection.spaces);
  for (const name of Object.keys(config.spaces ?? {})) {
    if (!names.includes(name)) throw new Error(`space '${name}' is not in the data; the data has: ${names.join(', ') || '(none)'}`);
  }
  const spaces: Record<string, PolytagSpace> = {};
  for (const name of names) {
    const snapshot = collection.spaces[name]!;
    const wanted = config.spaces?.[name]?.profile;
    spaces[name] = { snapshot, profile: wanted && wanted !== 'auto' ? wanted : inferProfile(snapshot) };
  }

  const primary = spaces.groups ?? spaces[names[0]!];
  const caps: CollectionCapabilities = { maxGroupsPerItem: primary?.profile === 'filesystem' ? 1 : null };
  const viewMenu = availableViews(defaultViewMenu(), caps);
  const { view, viewId } = resolveView(config.view, viewMenu);

  const app: PolytagApp = {
    collection,
    spaces,
    diagnostics,
    format,
    grammar,
    params,
    backend: config.backend,
    view,
    viewId,
    viewMenu,
    toCode: () => exportCode({ data, format, grammar, params, spaces, backend: config.backend, view, viewId, hasSeed: Boolean(data.seed) }),
  };
  return app;
}

// ---- the code exporter -------------------------------------------------------------------

interface ExportInput {
  readonly data: PolytagData;
  readonly format?: string;
  readonly grammar?: string;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly spaces: Readonly<Record<string, PolytagSpace>>;
  readonly backend?: BackendConfig;
  readonly view: ViewConfig;
  readonly viewId?: string;
  readonly hasSeed: boolean;
}

const IDENT = /^[A-Za-z_$][\w$]*$/;
const quote = (s: string): string => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')}'`;

/** A JS literal for a JSON-like value; a value under a secret-looking key becomes `process.env.POLYTAG_<PATH>`. */
function literal(value: unknown, path: readonly string[], indent: number): string {
  const pad = '  '.repeat(indent + 1);
  const end = '  '.repeat(indent);
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'string') return quote(value);
  if (Array.isArray(value)) {
    return value.length === 0 ? '[]' : `[\n${value.map((v, i) => `${pad}${literal(v, [...path, String(i)], indent + 1)}`).join(',\n')},\n${end}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return '{}';
    const lines = entries.map(([k, v]) => {
      const key = IDENT.test(k) ? k : quote(k);
      const rendered = SECRET_KEY.test(k) ? envRef([...path, k]) : literal(v, [...path, k], indent + 1);
      return `${pad}${key}: ${rendered}`;
    });
    return `{\n${lines.join(',\n')},\n${end}}`;
  }
  return 'undefined';
}

const envRef = (path: readonly string[]): string => `process.env.POLYTAG_${path.join('_').replace(/[^A-Za-z0-9]+/g, '_').toUpperCase()}`;

/** The code that reproduces an app (see {@link PolytagApp.toCode}). */
function exportCode(x: ExportInput): string {
  const dataLines = x.hasSeed
    ? ['  data: { seed }, // your CollectionSeed: records and named spaces']
    : [
        `  data: {`,
        `    text, // your data`,
        ...(x.format ? [`    format: ${quote(x.format)},`] : []),
        ...(x.grammar ? [`    grammar: ${quote(x.grammar)},`] : []),
        ...(x.params && Object.keys(x.params).length ? [`    params: ${literal(x.params, ['params'], 2)},`] : []),
        `  },`,
      ];
  const spaces = Object.fromEntries(Object.entries(x.spaces).map(([k, s]) => [k, { profile: s.profile }]));
  const parts = [
    ...dataLines,
    ...(x.backend ? [`  backend: ${literal(x.backend, ['backend'], 1)},`] : []),
    `  spaces: ${literal(spaces, ['spaces'], 1)},`,
    `  view: ${x.viewId ? quote(x.viewId) : literal(x.view, ['view'], 1)},`,
  ];
  return [
    `import { polytag } from 'polytag';`,
    ...(x.hasSeed ? [] : [`import { readFile } from 'node:fs/promises';`, ``, `const text = await readFile('data.txt', 'utf8'); // the text that was read`]),
    ``,
    `const app = await polytag({`,
    ...parts,
    `});`,
    ``,
  ].join('\n');
}
