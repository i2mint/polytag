# polytag

Headless CRUD for tag-based collections, on top of [zodal](https://github.com/i2mint/zodal) and [zodal-groups](https://github.com/i2mint/zodal-groups). Pre-release: data in (formats × grammars, detection, the loss report) works; see the [repository](https://github.com/i2mint/polytag) for the plan.

Entry points: `polytag` (tag-aware: grammars, `readText` / `writeText`, the loss report, import plans), `polytag/formats` (tag-agnostic: json, jsonc, yaml, toml, csv, tsv), `polytag/backends`, `polytag/views` (tag-agnostic).

```bash
npm install polytag @zodal/core zod
```

```ts
import { readText, exportChoices, writeText } from 'polytag';

const read = await readText(text, { filename: 'recipes.yaml' }); // format + grammar detected
exportChoices(read.space, { format: 'csv' });                    // every CSV grammar, with what it would lose
const { text: csv, loss } = await writeText(read.space, { format: 'csv', grammar: 'edge-rows' });
```

The one call composes those pieces (nothing removed from the API above):

```ts
import { polytag } from 'polytag';

const app = await polytag({
  data: { text, format: 'auto', grammar: 'auto' },   // or { seed } for an existing collection
  backend: { name: 'localStorage', options: { storageKey: 'notes' } },
  spaces: { groups: { profile: 'auto' } },           // inferred from the data when absent
  view: 'three-pane',                                // a menu id, or a full ViewConfig
});
app.collection; app.spaces; app.view; app.viewMenu;  // headless: records, spaces with profiles, the lens, the ranked menu
app.mount(el);                                       // draw it in memory
await app.open(el);                                  // draw it over what the backend holds, saving what is done (localStorage, http, inMemory): filter, navigator, layout, inspector over a copy in memory
app.toCode();                                        // the call that reproduces this; secrets as process.env references
```

The shell draws its own navigator (tree, Miller columns, facets, chips); `renderShell(el, model, { navigator: groupsNavigator() })` from `polytag/vanilla` draws zodal-groups' tree (or `{ surface: 'columns' }`, its Miller columns) there instead; import `@zodal/groups-ui-vanilla/styles.css` with it. The view model takes a synchronous port (every command answers in the same tick) or an asynchronous one (`AsyncCollectionPort`, whose writes return a Promise; ADR 0004). With an asynchronous port, writes run one at a time, each on what was selected when it was asked for; `model.busy()` says one is in flight and `model.settled()` waits for them. `taggedPort(tc)` from `polytag/tagged` is such a port over zodal-groups' tagged collection, so a view over it and the collection share one state. `mountTagged(app, el)` (also `polytag/tagged`) builds the tagged collection and its port and mounts the view on them, and `app.mount(el, { port })` mounts over a port you built, so the view, the collection and its commands share one state (it returns `{ model, port, toSeed(), destroy() }`; `destroy` leaves your port alone; `open` takes no port). `app.mount(el)` draws the chosen view (`renderShell` over a view model over `collectionPortOf(app.collection)`) and returns `{ model, port, toSeed(), destroy() }`: what is done there is in `toSeed()`, never in `app.collection`. `polytag()` rejects, with the diagnostics, when the data does not read. The backend is a descriptor checked for shape (`bifurcated` needs `metadata` and `content`). `polytag/backends` has a catalog of document stores (`defaultBackends()`: `inMemory`, `localStorage`, `http`; `listBackends(catalog, env)` says which the environment can run, with their option fields and which are secret; `createBackend(catalog, name, options, env)`), and `app.open(el)` uses it: the collection is loaded from the backend (for `bifurcated`, its metadata backend) and saved after each change. Content lives in a second catalog (`defaultContentBackends()`: `inMemory`, and `fs` in Node: a folder, one file per record id and field with a sidecar of its mime type, hash and SHA-256 digest (`headContent` checks the file against the digest; `verifyContent: false` skips that), ids percent-encoded so none steps outside the folder, writes beside-then-rename, `ifAbsent` by a hard link; the environment passes `fs: promises`), by record id and field, with zodal's `setContent` / `getContent` signatures: a `bifurcated` backend's opened app carries it as `content`. `polytag/providers` brings zodal's record providers in through their `ProviderDescriptor`s (S3, Supabase, in memory): `catalog.register(fromProviderDescriptor(descriptor))`, with a live client passed in code as `env.live[name]` (never in the options); the collection's document is kept in one record, written with the provider's conditional writes when it has them (ADR 0003). `contentFromProviderDescriptor` does the same for a zodal blob store. The profile inference is a stand-in until zodal-groups publishes its own.

The `timeline` view has a renderer in `polytag/views` (framework-free DOM, tag-agnostic): `timelineModel(items, { startField, endField?, laneOf? })` places items on the axis (times are intervals with a precision: `2019`, `2019-05`, `around 2019`, `after <id>`; what cannot be placed goes to `undated` with the reason), and `renderTimeline(el, items, { startField, labelField, onSelect })` draws a newest-first list grouped by year, with group filter chips, an undated section and an approximate marker (`layout: 'lanes'` draws one lane per group).

Grammars: `nested`, `tags-array`, `tag-paths`, `members-map`, `edge-rows`, `delimited`, `one-hot`, `node-link`. Reading never throws on bad data (problems are `diagnostics`); the loss report lists every dropped id before anything is written.
