/**
 * The one call (i2mint/polytag#4): `polytag({ data, backend, spaces, view })` composes what the
 * package already has, headless, and hands back an app object.
 *
 * ```ts
 * const app = await polytag({
 *   data: { text, format: 'auto', grammar: 'auto' },        // or { seed } for an existing collection
 *   backend: { name: 'bifurcated', options: { metadata: { name: 'localStorage' }, content: { name: 'inMemory' } } },
 *   spaces: { groups: { profile: 'auto' } },                // per space; suggested when absent
 *   view: 'three-pane',                                     // a menu id, or a full ViewConfig
 * });
 * app.collection; app.spaces; app.view; app.toCode();
 * ```
 *
 * Nothing here re-implements an upstream piece: the read is `readText`, the records and spaces
 * are `toCollectionSeed`, the menu is `availableViews(defaultViewMenu(), caps)`, the features
 * are `featuresOf`, the profile names and constraints are `@zodal/groups-core`'s. The facade
 * adds the composition, a profile *suggestion* (`suggestProfile`, which is zodal-groups'
 * `inferProfile`), shape validation of the backend
 * descriptor (the backend catalog, polytag#2, is not built yet: a backend is a descriptor
 * passed through, not resolved), and the code exporter.
 *
 * A full `ViewConfig` passed as `view` is an escape hatch: it is validated as a config but not
 * checked against what the data offers (a menu id is).
 *
 * The exporter writes the call that reproduces the app. Under `backend.options` it is
 * default-deny: every string leaf becomes a `process.env.POLYTAG_...` reference unless its key
 * is on a short list of plainly non-secret names, and a value that looks like a credential
 * (a URL with a password, `Bearer ...`, a JWT) is replaced wherever it sits. Numbers and
 * booleans are kept.
 */

import { PROFILES, createGroupSpace, inferProfile, resolveProfile, type Edge, type Node } from '@zodal/groups-core';
import { BackendConflictError, BackendRefusedError, createBackend, defaultBackends, defaultContentBackends, type BackendDescriptor, type BackendEnv, type ContentBackendDescriptor, type ContentStore } from './backends/index.js';
import { overlap } from './internal/id-template.js';
import type { Registry } from './internal/registry.js';
import { capabilitiesOf } from './capabilities.js';
import { collectionPortOf, type SeedPort } from './seed-port.js';
import { type CollectionSeed, fromCollectionSeed, toCollectionSeed } from './collection-seed.js';
import type { Diagnostic } from './grammar.js';
import { createGrammarRegistry } from './grammars/index.js';
import { readText, writeText, type ReadOptions } from './io.js';
import type { LossReport } from './loss.js';
import { featuresOf } from './model/features.js';
import type { SnapshotNode, SpaceSnapshot } from './model/snapshot.js';
import {
  type CollectionCapabilities,
  type MenuItem,
  type ViewConfig,
  type AsyncCollectionPort,
  type AsyncViewModel,
  type ViewModel,
  ViewConfigSchema,
  availableViews,
  createViewModel,
  defaultViewMenu,
  renderShell,
} from './views/index.js';

/** The profile of a group space: one of `@zodal/groups-core`'s `PROFILES`. */
export type SpaceProfile = keyof typeof PROFILES;

/** A backend descriptor: a name and options; `bifurcated` splits metadata from content. */
export interface BackendConfig {
  readonly name: string;
  readonly options?: Readonly<Record<string, unknown>>;
}

export interface PolytagData extends Pick<ReadOptions, 'formats' | 'grammars' | 'formatOptions' | 'maxBytes'> {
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
  /** A profile name, or `auto` (suggested from the space). */
  readonly profile?: SpaceProfile | 'auto';
  /** The memberships have an order (a group's documents in a sequence). Needed to reorder within a group in `tagged(app)` (`polytag/tagged`). */
  readonly ordered?: boolean;
}

export interface PolytagConfig {
  readonly data: PolytagData;
  readonly backend?: BackendConfig;
  readonly spaces?: Readonly<Record<string, SpaceConfig>>;
  /** A menu id (`three-pane`, `faceted`...) or a full {@link ViewConfig}. Default: the first suggested enabled view. */
  readonly view?: string | ViewConfig;
  /** What the collection offers the views beyond its groups: field roles (`date`, `start`, `cover`...). Merged over what is derived. */
  readonly capabilities?: Partial<CollectionCapabilities>;
}

export interface PolytagSpace {
  readonly snapshot: SpaceSnapshot;
  readonly profile: SpaceProfile;
  /** The caller named this profile (it is enforced when mounted); a suggested one is only a guess and is not. */
  readonly declared?: boolean;
  /** Members of a group have an order that is kept. */
  readonly ordered?: boolean;
}

/** What `app.mount` returns: the model behind the drawing, the data as it is now, and how to stop. */
export interface MountedApp {
  readonly model: ViewModel<SnapshotNode>;
  readonly port: SeedPort;
  /** The collection with what was done in the view. The app's own `collection` is not touched. */
  toSeed(): CollectionSeed;
  destroy(): void;
}

/**
 * A view-model port the caller built and owns, to `mount` over instead of polytag's own in-memory one:
 * `taggedPort(collection)` of `polytag/tagged` is one (the view then shares its state with the collection and with every
 * other view over the port). It reads and writes asynchronously and gives the data back as a seed.
 */
export interface ExternalPort extends AsyncCollectionPort<SnapshotNode> {
  /** The group space the port shows and writes. `mount` draws that space's profile and refuses a different `space`. Default: the app's primary space. */
  readonly space?: string;
  toSeed(): CollectionSeed;
}

/** What `app.mount(el, { port })` returns: like {@link MountedApp}, over a port the caller owns (`destroy` leaves the port alone). */
export interface MountedPortApp {
  readonly model: AsyncViewModel<SnapshotNode>;
  readonly port: ExternalPort;
  /** The data as the port has it. */
  toSeed(): CollectionSeed;
  destroy(): void;
}

/** What `app.open` returns: a mounted app that saves to its backend. */
export interface OpenedApp extends MountedApp {
  /** True when what the backend holds could not be used: the view shows the app's own data and does not save (so nothing of theirs is overwritten). */
  readonly readOnly: boolean;
  /** The content store of a `bifurcated` backend (its `content` half), by record id and field; absent otherwise. */
  readonly content?: ContentStore;
  /**
   * True once a save was refused because the stored document changed elsewhere (`onError` got the
   * `BackendConflictError`). Nothing is saved from then on, whatever the view shows: `destroy()` and
   * `open` again to read what is there now. Here, as when `readOnly`, the view's commands that write
   * are off, with the reason. Edits made while the refused save was running are on screen and not
   * saved, and writing to `port` directly is never saved in either state.
   */
  readonly conflicted: boolean;
  /** Resolves when the saves asked for so far are done (a failed save is in `onError`, not thrown). */
  flush(): Promise<void>;
}

/**
 * The layout a backend's document is in, when it is not the app's own seed: `open` reads it
 * with this grammar and writes it back with the same one (the codec is the one place that knows
 * the layout; the backend stays a document store). The document is JSON, so the format is
 * `json`: a layout in another format needs a text backend, which the catalog does not have yet.
 */
export interface OpenCodec {
  /** A grammar id: `tags-array` for a `meta.json` of records with tags, `members-map` for ordered member lists... */
  readonly grammar: string;
  readonly params?: Readonly<Record<string, unknown>>;
  /** The name the layout's primary space takes in the app (`space` of `open`, default `groups`). */
  readonly primary?: string;
}

export interface OpenOptions {
  readonly codec?: OpenCodec;
  /**
   * Asked before a save through `codec` that loses something the layout cannot hold (a rank,
   * a label...), with the loss report; return `true` to save anyway. Default: refuse, and
   * report the loss as an error, so nothing is silently dropped from someone's files.
   */
  readonly onLoss?: (loss: LossReport) => boolean | Promise<boolean>;
  readonly space?: string;
  /** What the backend may use: a `storage`, a `fetch`. Default: the page's `localStorage` and `fetch`. */
  readonly env?: BackendEnv;
  /** Backends to choose from. Default `defaultBackends()`. */
  readonly catalog?: Registry<BackendDescriptor<any>>;
  /** Content backends to choose from, for the `content` half of a `bifurcated` backend. Default `defaultContentBackends()`. */
  readonly contentCatalog?: Registry<ContentBackendDescriptor<any>>;
  /** What to do when the stored document is not a usable collection: `readonly` (default) shows the app's own data and never saves; `replace` saves the app's data over it. */
  readonly onInvalidStored?: 'readonly' | 'replace';
  /** More records than this are not drawn (reported, read-only). Default 20000. */
  readonly maxRecords?: number;
  /** Called with a backend problem (a stored document that is not a collection, a failed save). */
  readonly onError?: (error: Error) => void;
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
  /** Draw the view over the data, in memory (a copy: `app.collection` is not changed by what is done there). `space` picks the group space whose edges are the memberships (default `groups`). */
  mount(el: Element, options?: { readonly space?: string; readonly port?: undefined }): MountedApp;
  /**
   * Draw the view over a port the caller built (`taggedPort(collection)` of `polytag/tagged`, or `mountTagged(app, el)`
   * which builds one), so the view, the collection and its commands share one state. The port is the caller's: `destroy`
   * stops the view and leaves it alone. `open` takes no port: a tagged collection's provider is its own persistence.
   */
  mount(el: Element, options: { readonly space?: string; readonly port: ExternalPort }): MountedPortApp;
  /** Like `mount`, over the data the configured backend holds (the app's own when it holds none), saving what is done there. */
  open(el: Element, options?: OpenOptions): Promise<OpenedApp>;
  /** The code that reproduces this app: secrets as `process.env` references, never values. It describes the configuration, not how the view was mounted: a view mounted over a tagged collection (`mountTagged` with `embedded` or a `provider`) is not rebuilt from it. */
  toCode(): string;
}

/**
 * The tightest profile a space's shape fits: `@zodal/groups-core`'s `inferProfile` over the
 * snapshot (it picks `folksonomy`, `thesaurus` and the rest too; data `createGroupSpace`
 * refuses, such as a cycle, is `polyhierarchy`). Kept as polytag's name for the suggestion.
 */
export function suggestProfile(space: SpaceSnapshot): SpaceProfile {
  // Nothing filed yet: flat tags (there is nothing to infer from).
  if (space.edges.length === 0) return 'flatTags';
  try {
    // The ids are plain strings in a snapshot; zodal-groups brands them (compile-time only).
    const groupSpace = createGroupSpace({ nodes: space.nodes as unknown as Node[], edges: space.edges as unknown as Edge[] });
    return inferProfile(groupSpace).profile.name as SpaceProfile;
  } catch {
    // `createGroupSpace` refuses what no profile allows (a cycle, a duplicate edge, a family over its limit):
    // the data is still readable, and `polyhierarchy` is the loosest shape.
    return 'polyhierarchy';
  }
}

const PROFILE_NAMES = Object.keys(PROFILES) as SpaceProfile[];

/** The ways a space breaks a profile's constraints, as messages. */
function violationsOf(space: SpaceSnapshot, profile: SpaceProfile): string[] {
  const p = resolveProfile(profile);
  const f = featuresOf(space);
  const found: string[] = [];
  if (p.maxDepth === 0 && f.groupEdges.length > 0) found.push('it has nested groups');
  if (!p.groupsMayContainGroups && f.groupEdges.length > 0) found.push('groups contain groups');
  if (p.maxParentsPerGroup === 1 && f.multiParentGroups.length > 0) found.push('a group has several parents');
  if (p.maxParentsPerItem === 1 && f.multiParentItems.length > 0) found.push('an item is in several groups');
  if (f.cycles.length > 0) found.push('its groups form a cycle');
  return [...new Set(found)];
}

// ---- validation ---------------------------------------------------------------------------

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

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Throws an Error naming what is wrong with a collection seed. */
function checkSeed(seed: unknown): asserts seed is CollectionSeed {
  if (!isObject(seed) || !Array.isArray(seed.records) || !seed.records.every((r) => isObject(r) && typeof r.id === 'string')) {
    throw new Error('data.seed needs `records`: an array of { id, ... }');
  }
  if (!isObject(seed.spaces)) throw new Error('data.seed needs `spaces`: an object of named group spaces');
  for (const [name, space] of Object.entries(seed.spaces)) {
    if (!isObject(space) || !Array.isArray(space.nodes) || !Array.isArray(space.edges)) {
      throw new Error(`data.seed: space '${name}' needs \`nodes\` and \`edges\` arrays`);
    }
    if (!space.nodes.every((n) => isObject(n) && typeof n.id === 'string' && (n.family === undefined || (isObject(n.family) && typeof n.family.maxPerItem === 'number' && n.family.maxPerItem >= 1)))) {
      throw new Error(`data.seed: the nodes of space '${name}' must be { id, ... } (a family needs maxPerItem of at least 1)`);
    }
    if (!space.edges.every((e) => isObject(e) && typeof e.parent === 'string' && typeof e.child === 'string')) {
      throw new Error(`data.seed: the edges of space '${name}' must be { parent, child, ... }`);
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

/** The page's storage and fetch, read only when the backend needs them (a blocked storage must not stop another backend). */
function defaultEnv(backend: string): BackendEnv {
  const g = globalThis as { localStorage?: BackendEnv['storage']; fetch?: unknown };
  let storage: BackendEnv['storage'];
  if (backend === 'localStorage') {
    try {
      storage = g.localStorage;
    } catch {
      storage = undefined;
    }
  }
  return { ...(storage ? { storage } : {}), ...(typeof g.fetch === 'function' ? { fetch: g.fetch.bind(globalThis) as never } : {}) };
}

const omitLabel = ({ label: _label, ...rest }: SnapshotNode): SnapshotNode => rest;

/** The one call. Rejects (with the diagnostics) when the data does not read, and on a config that does not fit. */
export async function polytag(config: PolytagConfig): Promise<PolytagApp> {
  const data = config?.data;
  if (!data) throw new Error('polytag needs `data`: { text } or { seed }');
  if (data.seed !== undefined && data.text !== undefined) throw new Error('data: give `text` or `seed`, not both');
  if (config.backend) checkBackend(config.backend);

  let collection: CollectionSeed;
  const diagnostics: Diagnostic[] = [];
  let format: string | undefined;
  let grammar: string | undefined;
  let params: Readonly<Record<string, unknown>> | undefined;
  if (data.seed !== undefined) {
    checkSeed(data.seed);
    collection = data.seed;
  } else if (typeof data.text === 'string') {
    const auto = (v: string | undefined) => (v === undefined || v === 'auto' ? undefined : v);
    const read = await readText(data.text, {
      filename: data.filename,
      format: auto(data.format),
      grammar: auto(data.grammar),
      params: data.params,
      formats: data.formats,
      grammars: data.grammars,
      formatOptions: data.formatOptions,
      maxBytes: data.maxBytes,
    });
    diagnostics.push(...read.diagnostics);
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
    if (wanted && wanted !== 'auto' && !PROFILE_NAMES.includes(wanted)) {
      throw new Error(`space '${name}': unknown profile '${String(wanted)}'; the profiles are: ${PROFILE_NAMES.join(', ')}`);
    }
    const profile: SpaceProfile = wanted && wanted !== 'auto' ? wanted : suggestProfile(snapshot);
    if (wanted && wanted !== 'auto') {
      for (const why of violationsOf(snapshot, profile)) {
        diagnostics.push({ severity: 'warning', code: 'shape', message: `space '${name}' is declared ${profile}, but ${why}` });
      }
    }
    Object.defineProperty(spaces, name, { value: { snapshot, profile, declared: Boolean(wanted && wanted !== 'auto'), ...(config.spaces?.[name]?.ordered ? { ordered: true } : {}) }, enumerable: true, writable: true, configurable: true });
  }

  const primary = spaces.groups ?? spaces[names[0]!];
  const caps: CollectionCapabilities = {
    ...capabilitiesOf(Object.fromEntries(names.map((n) => [n, spaces[n]!.snapshot])), { profile: primary?.profile }),
    ...config.capabilities,
  };
  const viewMenu = availableViews(defaultViewMenu(), caps);
  const { view, viewId } = resolveView(config.view, viewMenu);

  const spaceOf = (wanted?: string): { space: string; entry: PolytagSpace } => {
    const space = wanted ?? (spaces.groups ? 'groups' : names[0]);
    const entry = space !== undefined ? spaces[space] : undefined;
    if (space === undefined || !entry) throw new Error(`space ${JSON.stringify(wanted ?? '')} is not in the data; the data has: ${names.join(', ') || '(none)'}`);
    return { space, entry };
  };
  /** The view over a model and its profile; the model is disposed if drawing throws. */
  const draw = <M extends { dispose(): void }>(el: Element, model: M, profile: SpaceProfile): { destroy(): void } => {
    let shell;
    try {
      shell = renderShell(el, model as never, { profile });
    } catch (error) {
      model.dispose();
      throw error;
    }
    return {
      destroy() {
        shell.destroy();
        model.dispose();
      },
    };
  };
  const mountSeed = (seed: CollectionSeed, el: Element, wantedSpace?: string, locked?: () => string | undefined): MountedApp => {
    const { space, entry } = spaceOf(wantedSpace);
    const port = collectionPortOf(seed, { space, ...(entry.declared ? { profile: entry.profile } : {}) });
    const model = createViewModel(port, view, locked ? { locked } : {});
    return { model, port, toSeed: () => port.toSeed(), ...draw(el, model, entry.profile) };
  };
  const mountPort = (port: ExternalPort, el: Element, wantedSpace?: string): MountedPortApp => {
    if (wantedSpace !== undefined && port.space !== undefined && wantedSpace !== port.space) throw new Error(`the port shows the space ${JSON.stringify(port.space)}, not ${JSON.stringify(wantedSpace)}`);
    const { entry } = spaceOf(wantedSpace ?? port.space);
    const model = createViewModel(port, view);
    return { model, port, toSeed: () => port.toSeed(), ...draw(el, model, entry.profile) };
  };

  return {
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
    mount(el: Element, mountOptions: { readonly space?: string; readonly port?: ExternalPort } = {}) {
      return (mountOptions.port ? mountPort(mountOptions.port, el, mountOptions.space) : mountSeed(collection, el, mountOptions.space)) as never; // the overloads of PolytagApp.mount say which
    },
    async open(el, openOptions = {}) {
      if (!config.backend) throw new Error('open needs a backend in the configuration (polytag({ backend: { name, options } })); use mount for an in-memory view');
      let chosen: BackendConfig = config.backend;
      let contentConfig: BackendConfig | undefined;
      if (chosen.name === 'bifurcated') {
        const parts = chosen.options as { metadata: BackendConfig; content: BackendConfig };
        chosen = parts.metadata; // the document is the metadata
        contentConfig = parts.content;
      }
      const env: BackendEnv = openOptions.env ?? defaultEnv(chosen.name);
      const report = (error: unknown): void => {
        const e = error instanceof Error ? error : new Error(String(error));
        try {
          (openOptions.onError ?? ((x: Error) => console.error('polytag:', x.message)))(e);
        } catch {
          /* a throwing handler must not stop saving */
        }
      };
      const store = await createBackend(openOptions.catalog ?? defaultBackends(), chosen.name, chosen.options, env);
      const content = contentConfig ? await createBackend(openOptions.contentCatalog ?? defaultContentBackends(), contentConfig.name, contentConfig.options, openOptions.env ?? defaultEnv(contentConfig.name)) : undefined;
      const [clash] = (content?.files ?? []).filter((file) => store.files?.some((other) => overlap(file, other)));
      if (clash) throw new Error(`bifurcated: the content's file ${JSON.stringify(clash.path)} can be one of the metadata's files (${store.files!.map((f) => JSON.stringify(f.path)).join(', ')}): give each an ending or a folder of its own`);
      const wanted = openOptions.space ?? (spaces.groups ? 'groups' : names[0]);
      const maxRecords = openOptions.maxRecords ?? 20_000;
      let seed = collection;
      let readOnly = false;
      const mayReplace = openOptions.onInvalidStored === 'replace' && store.replaceable !== false;
      let stored: unknown;
      const codec = openOptions.codec;
      const primary = codec?.primary ?? wanted ?? 'groups'; // by default the space being viewed is the layout's own
      let readParams: Readonly<Record<string, unknown>> | undefined; // what the read detected (the file's shape), written back the same
      /** The stored document as a collection: the app's own seed, or the layout read through the codec. */
      const decode = async (doc: unknown): Promise<CollectionSeed> => {
        if (!codec) {
          checkSeed(doc);
          return doc;
        }
        const given = { ...codec.params, ...store.codecParams };
        const read = await readText(JSON.stringify(doc), { format: 'json', grammar: codec.grammar, ...(Object.keys(given).length ? { params: given } : {}) });
        if (!read.ok) throw new Error(read.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message).join('; ') || 'it does not read');
        // a read that had to guess (a repeated id, a coerced value) would be saved as the guess: not without a person looking at the file
        const warned = read.diagnostics.filter((d) => d.severity === 'warning');
        if (warned.length) throw new Error(`it reads only with warnings (${warned.map((d) => d.message).join('; ')}); fix the file first`);
        readParams = read.params;
        return toCollectionSeed(read, { primary });
      };
      /** The seed written through the codec, with what that would lose. */
      const writeLayout = async (codec: OpenCodec, seed: CollectionSeed) => {
        const parts = fromCollectionSeed(seed, { primary });
        // a group made in the app with the name typed for it ("Brand New" -> brand-new) has a label that is only its id spelt out: nothing to lose
        const plain = (n: SnapshotNode): SnapshotNode => (typeof n.label === 'string' && (n.label.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') === n.id || n.label.trim().toLowerCase().replace(/\s+/g, '-') === n.id) ? omitLabel(n) : n);
        const items = new Set(seed.records.map((r) => r.id)); // an item's label is its own, whatever it says
        const space: SpaceSnapshot = { nodes: parts.space.nodes.map((n) => (items.has(n.id) ? n : plain(n))), edges: parts.space.edges };
        const params = readParams ?? { ...codec.params, ...store.codecParams }; // the read had both
        return writeText(space, { format: 'json', grammar: codec.grammar, ...(Object.keys(params).length ? { params } : {}), spaces: parts.spaces });
      };
      const lost = (loss: LossReport): string => loss.losses.filter((l) => l.severity !== 'encode').map((l) => `${l.count} (${l.kind})`).join(', ');
      /** What is saved: the seed, or the layout written through the codec (refused when it would lose something nobody agreed to lose). */
      const encode = async (seed: CollectionSeed): Promise<unknown> => {
        if (!codec) return seed;
        const written = await writeLayout(codec, seed);
        if (!written.loss.lossless && !(await (openOptions.onLoss ?? (() => false))(written.loss))) {
          throw new Error(`not saved: writing this layout would lose ${lost(written.loss)}; undo the change to go on saving, or pass onLoss to agree to it`);
        }
        return JSON.parse(written.text) as unknown;
      };
      try {
        stored = await store.load();
      } catch (error) {
        // a document that cannot even be read is not overwritten either
        report(error);
        readOnly = !mayReplace;
      }
      if (stored !== undefined) {
        let problem: string | undefined;
        let decoded: CollectionSeed | undefined;
        try {
          decoded = await decode(stored);
          if (wanted !== undefined && !Object.hasOwn(decoded.spaces, wanted)) problem = `it has no space ${JSON.stringify(wanted)} (it has: ${Object.keys(decoded.spaces).join(', ') || 'none'})`;
          else if (decoded.records.length > maxRecords) problem = `it has more than ${maxRecords} records`;
        } catch (error) {
          problem = error instanceof Error ? error.message : String(error);
        }
        if (problem || !decoded) {
          report(new Error(`the stored document is not a collection this view can use (${problem})`));
          readOnly = !mayReplace;
        } else {
          seed = decoded;
          // A document that cannot be written back as it is would refuse every save: say so now.
          if (codec && !openOptions.onLoss) {
            try {
              const { loss } = await writeLayout(codec, decoded);
              if (!loss.lossless) throw new Error(`writing it back would lose ${lost(loss)}; pass onLoss to agree to it`);
            } catch (error) {
              report(new Error(`opened read-only: ${error instanceof Error ? error.message : String(error)}`));
              readOnly = true;
            }
          }
        }
      }
      let mounted: MountedApp;
      let conflicted = false;
      let refusal: string | undefined;
      /** An edit that would never be saved is not taken. */
      const locked = (): string | undefined => (refusal !== undefined ? `your last changes were not saved (${refusal}): open it again` : conflicted ? 'it changed elsewhere, so your last changes were not saved: open it again' : readOnly ? 'opened read-only: edits would not be saved' : undefined);
      try {
        mounted = mountSeed(seed, el, openOptions.space, locked);
      } catch (error) {
        if (seed === collection) throw error;
        report(error);
        seed = collection;
        readOnly = !mayReplace;
        mounted = mountSeed(seed, el, openOptions.space, locked);
      }
      // a name the layout has nowhere to put would be shown and never saved: refuse it up front
      const rename = mounted.port.renameGroup;
      if (codec && !openOptions.onLoss && rename && (openOptions.space ?? wanted ?? 'groups') === primary && createGrammarRegistry().get(codec.grammar)?.capabilities.groupMeta === 'no') {
        mounted.port.renameGroup = (group, name, options) =>
          options.by === 'label'
            ? { ok: false, succeeded: [], failed: [{ id: group, code: 'violation', message: 'this layout stores no separate name for a group: rename it by id' }] }
            : rename(group, name, options);
      }
      // a delete the store will not do would be shown and never saved: refuse it up front
      if (store.refusesRemovals) {
        const kept = (ids: readonly string[], what: string) => ({ ok: false, succeeded: [], failed: ids.map((id) => ({ id, code: 'violation', message: `${what} would remove a file, which this folder is opened not to do (removed: 'refuse')` })) });
        if (mounted.port.deleteItems) mounted.port.deleteItems = (ids) => kept(ids, 'deleting');
        if (codec?.params?.['members'] !== undefined) {
          if (mounted.port.mergeGroups) mounted.port.mergeGroups = (from) => kept([from], 'merging');
          const renameTo = mounted.port.renameGroup;
          if (renameTo) mounted.port.renameGroup = (group, name, options) => (options.by === 'label' ? renameTo(group, name, options) : kept([group], 'renaming by id'));
        }
      }
      let alive = true;
      let queued = false;
      let chain: Promise<void> = Promise.resolve();
      let lastSaved = readOnly ? undefined : JSON.stringify(mounted.toSeed());
      const write = (): void => {
        const text = JSON.stringify(mounted.toSeed());
        if (conflicted || text === lastSaved) return; // looking is not a change: do not write (and do not erase another writer's)
        const snapshot = JSON.parse(text) as CollectionSeed;
        lastSaved = text;
        chain = chain.then(async () => {
          if (!conflicted) await store.save(await encode(snapshot));
        }).catch((error) => {
          if (error instanceof BackendRefusedError) refusal = error.message;
          // our copy is stale, or holds what the store refuses: no later save can succeed
          conflicted ||= error instanceof BackendConflictError || error instanceof BackendRefusedError;
          lastSaved = undefined; // the next change tries again with the whole state
          report(error);
          if (conflicted && alive) mounted.model.refresh(); // redraw with the commands off
        });
      };
      const save = (): void => {
        if (queued || !alive) return;
        queued = true;
        queueMicrotask(() => {
          queued = false;
          if (alive) write();
        });
      };
      const off = readOnly ? () => {} : mounted.model.subscribe(save);
      return {
        ...mounted,
        readOnly,
        get conflicted() {
          return conflicted;
        },
        ...(content ? { content } : {}),
        flush: async () => {
          await Promise.resolve();
          await chain;
        },
        destroy() {
          off();
          if (alive && !readOnly) write(); // the last change is not lost to a pending microtask
          alive = false;
          mounted.destroy();
        },
      };
    },
    toCode: () => exportCode({ data, format, grammar, params, spaces, backend: config.backend, view, viewId }),
  };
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
}

const IDENT = /^[A-Za-z_$][\w$]*$/;
const quote = (s: string): string => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')}'`;

/** Keys whose value is a secret by name (used where options are not default-deny, e.g. grammar params). */
const SECRET_KEY = /(secret|token|passw|pwd|api[-_]?key|private|signing|credential|authorization|cookie|bearer|jwt|dsn|session|salt|signature)/i;
/** Keys of backend options that are plainly not secret (lower-cased); every other string under `backend.options` is replaced. */
const SAFE_KEYS = new Set(['name', 'storagekey', 'baseurl', 'bucket', 'region', 'table', 'prefix', 'path', 'mode', 'namespace', 'database', 'collection', 'schema', 'kind', 'type', 'format', 'id']);
/** A value that is a credential whatever its key. */
const SECRET_VALUE = [/^[a-z][\w+.-]*:\/\/[^/@\s:]+:[^/@\s]*@/i, /^(bearer|basic)\s/i, /^eyJ[\w-]+\.[\w-]+\./, /[?&][^=&]*(token|secret|sig|signature|key|password|passwd|auth)[^=&]*=/i];

class Env {
  private readonly names = new Map<string, string>();
  ref(path: readonly string[]): string {
    const base = `POLYTAG_${path.join('_').replace(/[^A-Za-z0-9]+/g, '_').toUpperCase()}`;
    const id = path.join('\u0000');
    const taken = (candidate: string) => [...this.names].some(([k, v]) => v === candidate && k !== id);
    let name = base;
    for (let n = 2; taken(name); n++) name = `${base}_${n}`;
    this.names.set(id, name);
    return `process.env.${name}`;
  }
  list(): string[] {
    return [...new Set(this.names.values())].sort();
  }
}

interface LiteralOptions {
  /** Every string leaf is replaced unless its nearest key is in {@link SAFE_KEYS}. */
  readonly denyByDefault: boolean;
  readonly env: Env;
}

/** A JS literal for a JSON-like value; secrets become `process.env` references. */
function literal(value: unknown, path: readonly string[], indent: number, o: LiteralOptions, nearestKey = '', forced = false): string {
  const pad = '  '.repeat(indent + 1);
  const end = '  '.repeat(indent);
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'string') {
    const secret = forced || SECRET_VALUE.some((r) => r.test(value)) || (o.denyByDefault && !SAFE_KEYS.has(nearestKey.toLowerCase()));
    return secret ? o.env.ref(path) : quote(value);
  }
  if (Array.isArray(value)) {
    return value.length === 0 ? '[]' : `[\n${value.map((v, i) => `${pad}${literal(v, [...path, String(i)], indent + 1, o, nearestKey, forced)}`).join(',\n')},\n${end}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return '{}';
    const lines = entries.map(([k, v]) => {
      const key = k === '__proto__' ? '["__proto__"]' : IDENT.test(k) ? k : quote(k);
      return `${pad}${key}: ${literal(v, [...path, k], indent + 1, o, k, forced || SECRET_KEY.test(k))}`;
    });
    return `{\n${lines.join(',\n')},\n${end}}`;
  }
  return 'undefined';
}

/** The code that reproduces an app (see {@link PolytagApp.toCode}). */
function exportCode(x: ExportInput): string {
  const env = new Env();
  const open: LiteralOptions = { denyByDefault: false, env };
  const closed: LiteralOptions = { denyByDefault: true, env };
  const hasSeed = x.data.seed !== undefined;
  const dataLines = hasSeed
    ? ['  data: { seed },']
    : [
        `  data: {`,
        `    text,`,
        ...(x.format ? [`    format: ${quote(x.format)},`] : []),
        ...(x.grammar ? [`    grammar: ${quote(x.grammar)},`] : []),
        ...(x.params && Object.keys(x.params).length ? [`    params: ${literal(x.params, ['params'], 2, open)},`] : []),
        `  },`,
      ];
  const spaces = Object.fromEntries(Object.entries(x.spaces).map(([k, s]) => [k, { profile: s.profile, ...(s.ordered ? { ordered: true } : {}) }]));
  const parts = [
    ...dataLines,
    ...(x.backend ? [`  backend: ${literal(x.backend, ['backend'], 1, closed)},`] : []),
    `  spaces: ${literal(spaces, ['spaces'], 1, open, 'spaces')},`,
    `  view: ${x.viewId ? quote(x.viewId) : literal(x.view, ['view'], 1, open, 'view')},`,
  ];
  const vars = env.list();
  const documents = new Set(defaultBackends().list().map((d) => d.name));
  const contents = new Set(defaultContentBackends().list().map((d) => d.name));
  const halves = x.backend?.name === 'bifurcated' ? (x.backend.options as { metadata?: BackendConfig; content?: BackendConfig } | undefined) : undefined;
  const named: [string | undefined, Set<string>][] = !x.backend ? [] : halves ? [[halves.metadata?.name, documents], [halves.content?.name, contents]] : [[x.backend.name, documents]];
  const extra = [...new Set(named.filter((e): e is [string, Set<string>] => typeof e[0] === 'string' && !e[1].has(e[0])).map(([n]) => n))];
  return [
    `import { polytag } from 'polytag';`,
    `import { readFile } from 'node:fs/promises';`,
    ``,
    hasSeed
      ? `const seed = JSON.parse(await readFile('seed.json', 'utf8')); // your CollectionSeed: records and named spaces`
      : `const text = await readFile('data.txt', 'utf8'); // the text that was read`,
    ...(vars.length ? [``, `// Set these environment variables before running: ${vars.join(', ')}`] : []),
    ...(extra.length ? [``, `// ${extra.map((n) => `'${n}'`).join(', ')} ${extra.length > 1 ? 'are not default backends' : 'is not a default backend'}: register ${extra.length > 1 ? 'their descriptors' : 'its descriptor'} in a catalog (polytag/providers: fromProviderDescriptor, contentFromProviderDescriptor) and pass it, with any live client as env.live, to app.open(el, { catalog, contentCatalog, env })`] : []),
    ``,
    `const app = await polytag({`,
    ...parts,
    `});`,
    ``,
  ].join('\n');
}
