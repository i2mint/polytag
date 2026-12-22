---
name: polytag
description: Use when an app needs create/read/update/delete over a collection of items organised by tags, folders, labels or categories, especially when an item can be in several folders at once. Triggers on "add CRUD over this data with this UI", "organise my files with tags and browse them in a web app", "file explorer UI for a folder of documents", "an item in several folders at once", "pick a backend and a UI for a collection", "tag these items", "nested tags", "folders that overlap", "a tag editor", "bulk tag a selection", "faceted filter over tagged items", "import this CSV / YAML / JSON of tagged items", "what would exporting this to CSV lose". Walks the decision flow (where the data lives, which grammar reads it, which profile, which backend, which view) over polytag, @zodal/groups-* and zodal, with menus generated from the registries.
metadata:
  audience: users
---

# polytag: CRUD over tagged collections

polytag is headless CRUD for collections whose items belong to groups: folders that overlap, tags that nest, labels, facets. It sits on [zodal-groups](https://github.com/i2mint/zodal-groups) (the membership model) and [zodal](https://github.com/i2mint/zodal) (records, stores, UI). Install: `npm install polytag @zodal/groups-core @zodal/core zod`.

**Availability (check before promising an API):** `polytag`, `@zodal/groups-collection` and `@zodal/groups-store-fs` are not on npm yet, and the npm `@zodal/groups-*` 0.1.0 releases predate `inferProfile`, `createMemoryGroupStore`, `renderTagMenu` and the tag input's `onWrite`. Until they publish, depend on the repos' workspace packages. Run `npm view <package> versions` when it matters.

**The one idea to keep:** membership is the data, a flat set of `(group, item)` edges. A folder tree, a tag cloud, a facet panel and a breadcrumb are views computed from those edges. So "folders or tags?" is not a data-model choice; it is a **profile** (how many parents an item may have) plus a **view**.

## The decision flow

Answer these in order. Each step has a default; ask the user only when the default clearly does not fit.

### 1. Where does the data live now?

A file or a text (JSON, YAML, TOML, CSV, Markdown frontmatter) → read it with `readText`, which detects the format and the grammar. Records already in a store (a database, an API, `localStorage`) → skip to step 3; their tags are usually a `string[]` field ("embedded" memberships).

```ts
import { readText, exportChoices, writeText, toCollectionSeed } from 'polytag';

const read = await readText(text, { filename: 'recipes.yaml' });
read.space;        // { nodes, edges }: the canonical relation
read.diagnostics;  // located problems; reading never throws on bad data
read.detection;    // ranked candidates with evidence, and whether to ask the user
```

Untrusted input: parse in a Web Worker (some parsers are super-linear on hostile text); `readText` caps size (`maxBytes`, default 32 MiB).

### 2. Which grammar reads it?

A **format** is the syntax (YAML); a **grammar** is how items, groups and memberships are laid out in it (nested folders, a tags column, a group → members map). Detection usually picks right; when `read.detection` says to ask, show the user the candidates' previews.

<!-- BEGIN generated:formats -->
| format | name | extensions | reads as | import default | export default |
|---|---|---|---|---|---|
| `json` | JSON | `.json` | value | `nested` | `node-link` |
| `jsonc` | JSON with comments | `.jsonc`, `.json5` | value | `nested` | `node-link` |
| `yaml` | YAML | `.yaml`, `.yml` | value | `nested` | `node-link` |
| `toml` | TOML | `.toml` | value | `tags-array` | `edge-rows` |
| `csv` | CSV | `.csv` | table | `delimited` | `edge-rows` |
| `tsv` | TSV | `.tsv`, `.tab` | table | `delimited` | `edge-rows` |
<!-- END generated:formats -->

What each grammar keeps, per format where the formats differ (`convention`: kept only by an encoding convention, such as a JSON item copied under each of its folders, and reported in the loss report; `yes`: native, such as YAML anchors):

<!-- BEGIN generated:grammars -->
| grammar | what it is | formats | item in several groups | nested groups | group in several groups | group metadata | typed edges |
|---|---|---|---|---|---|---|---|
| `nested` | Folders as nested objects with children arrays; array position is the order. Several parents: copies (JSON), anchors (YAML) or refs. | `json`, `jsonc`, `yaml`, `toml` | convention (json, jsonc, toml); yes (yaml) | yes | convention (json, jsonc, toml); yes (yaml) | yes | no |
| `tags-array` | Each item lists its groups. Flat: group → group edges, group metadata and group order are not written. | `json`, `jsonc`, `yaml`, `toml` | yes | no | no | no | no |
| `tag-paths` | Each item lists the paths of its groups (food/italian); prefixes give the nesting. Group metadata and group order are not written. | `json`, `jsonc`, `yaml`, `toml` | yes | yes | convention | no | no |
| `members-map` | Each group lists its members; a member that is also a key is a nested group. Node labels and payloads are not written. | `json`, `jsonc`, `yaml`, `toml` | yes | yes | yes | no | no |
| `edge-rows` | One row per membership (parent, child, kind, label, order) plus node rows: the canonical relation. Lossless. | `json`, `jsonc`, `yaml`, `toml`, `csv`, `tsv` | yes | yes | yes | yes | yes |
| `delimited` | A CSV row per item, its groups in one cell separated by a delimiter (optionally as paths). Flat unless paths are used. | `csv`, `tsv` | yes | no | no | no | no |
| `one-hot` | A CSV row per item and a boolean column per group. Flat; no order, labels or group metadata. | `csv`, `tsv` | yes | no | no | no | no |
| `node-link` | Nodes and edges as a graph: JSON Graph Format v2 (also reads d3 / NetworkX node-link and Cytoscape). Lossless. | `json`, `jsonc`, `yaml`, `toml` | yes | yes | yes | yes | yes |
| `sidecars` | A map of file path → record, one small file per item. Flat like a tags array: group → group edges, group metadata and group order are not written. | `json`, `jsonc`, `yaml` | yes | no | no | no | no |
<!-- END generated:grammars -->

**Before writing, show the loss.** `exportChoices(space, { format })` lists every grammar for that format with its loss report, best first; `writeText` returns the same report as `out.loss`. Never export silently to a lossy grammar: the grammars whose description above says *Lossless* keep everything, and are the export defaults.

### 3. Which profile?

The profile is the rule set over the one model. Pick the most restrictive that fits the user's words ("folders" → `filesystem`, "tags" → `flatTags`, "labels like Gmail" → `labels`, "an item in several folders" → `polyhierarchy`). Not sure? `inferProfile(createGroupSpace({ profile: 'polyhierarchy', ...read.space }))` from `@zodal/groups-core` returns the tightest dials the data already satisfies (`{ profile, violations, evidence }`); it takes a `GroupSpace`, not the raw read.

<!-- BEGIN generated:profiles -->
| profile | for | parents per item | parents per group | group depth | groups in groups | items in groups | ordered |
|---|---|---|---|---|---|---|---|
| `filesystem` | folders: an item, and a folder, in exactly one place | 1 | 1 | any | yes | yes | yes |
| `flatTags` | flat tags: many per item, no tags on tags | any | any | 0 | no | yes | no |
| `nestedTags` | nested tags (`a/b`): many per item, the tag tree is a tree | any | 1 | any | yes | yes | no |
| `labels` | Gmail labels: many per item, the label tree is a tree | any | 1 | any | yes | yes | no |
| `keyedTags` | tags with a key (`key:value`): each key is a family with its own per-item limit | any | 1 | 1 | yes | yes | no |
| `polyhierarchy` | the general case: items and groups in several groups | any | any | any | yes | yes | no |
| `thesaurus` | typed edges (`is_a`, `part_of`, `related`) with closure per kind | any | any | any | yes | yes | no |
| `folksonomy` | flat tags whose memberships are per user | any | any | 0 | no | yes | no |
<!-- END generated:profiles -->

### 4. Which backend?

`polytag/backends` has a catalog of **document stores**: where the collection's one JSON document lives (`load` / `save`). `listBackends(catalog, env)` says which the environment can run; `createBackend(catalog, name, options, env)` validates the options and names every problem. The environment (`storage`, `fetch`) is passed in, never reached for as a global. Credentials go in `headers` (marked secret), never in the `url`; the exported code carries them as `process.env` references.

<!-- BEGIN generated:backends -->
| backend | name | runtimes | options (* required) |
|---|---|---|---|
| `inMemory` | In memory (lost on reload) | `any` | — |
| `localStorage` | Browser storage (localStorage) | `browser` | `storageKey`* |
| `http` | Web address (GET and PUT one JSON document) | `any` | `url`* (secret), `headers` (secret), `maxBytes`, `timeoutMs` |
| `fs` | A file (Node; one JSON document; changes made between saves are detected, concurrent writers are not) | `node` | `path`* |
| `folder` | A folder of small JSON files, one per item (Node; changes made between saves are detected) | `node` | `root`*, `path`, `also`, `ignore`, `removed`, `nested`, `maxFiles` |
<!-- END generated:backends -->

`polytag({ backend: { name, options } })` takes one of these (`bifurcated` takes `metadata` and `content`: the metadata backend holds the document, and the content backend, from `defaultContentBackends()` or `OpenOptions.contentCatalog`, is the opened app's `content`, a store of item content by record id and field), and `app.open(el)` loads from it and saves after each change to the data: a document that is not a collection is reported and the view opens read-only (it never overwrites what it cannot read), and a change made elsewhere is a conflict, not a silent overwrite (`opened.conflicted` turns true and nothing more is saved: `destroy()` and `open` again). When the endpoint serves a **layout** (annals' `meta.json`: an array of records with `tags`) and not the app's own seed document, give `open` a codec: `app.open(el, { codec: { grammar: 'tags-array' } })` reads it through the grammar and writes the layout back through the same one (a JSON layout; other formats need a text backend, which the catalog does not have yet). The file's own shape is kept when it is written back, a file that reads only with warnings (a repeated id) is opened read-only, and a save that would lose something the layout cannot hold (a group's label, a rank) is refused and reported unless `onLoss(report)` returns `true` (the code `toCode()` writes does not carry the codec: it is an option of `open`). A zodal record provider (S3, Supabase: `@zodal/store-s3`, `@zodal/store-supabase` export a `ProviderDescriptor`) becomes a backend with `polytag/providers`: `catalog.register(fromProviderDescriptor(descriptor))`, then `open(el, { catalog, env: { live: { s3: { client } } } })`; the client is live, so it goes in `env.live`, never in the options (the exported code and links never see it), and the document is kept in one record (`documentId`, default `polytag`). Files already on disk, one small JSON file per item (Node), are the `folder` backend: `{ name: 'folder', options: { root, path: 'docs/{id}/meta.json' } }` with `app.open(el, { env: { fs }, codec: { grammar: 'sidecars' } })` (the backend's `path` is the codec's default). A save writes only the files that changed and does not delete a removed item's file unless `removed: 'delete'`; ids hold no `/` unless `nested: true`, and a folder that does not read is never saved over. Layouts with one file per group too (`groups/<gid>.json` with an ordered member list) add `also: ['groups/{id}.json']` to the backend and `members: { path: 'groups/{id}.json', key: 'docs' }` to the codec params. Folders another program keeps beside the live ones (a replacement not applied yet, a backup) are left alone with `ignore: ['docs/*.r*-*']` (`*` is any text but `/`; what a pattern names is not reported, so keep it narrow). Content files that already sit beside those JSON files stay where they are: `content: { name: 'fs', options: { root, paths: { pdf: 'references/{id}.pdf' } } }` in `bifurcated`; `content.headContent(id, 'pdf')` gives each file's SHA-256 as `hash`, so equal files show as duplicates (content that could name one of the metadata's files is refused by `open`, whatever `ignore` leaves out: give it an ending or a folder of its own). Records in a store you already have (a database, an API) are not a document: read them into a seed (`toCollectionSeed`) and use `collectionPortOf(seed)`, or implement the small `CollectionPort` of `polytag/views` over them.

For finer storage (item records in any zodal `DataProvider`, memberships as a `GroupStore`), compose it yourself: `defineTaggedCollection({ provider, spaces })` from `@zodal/groups-collection` gives `create`, `tag` / `untag` / `bulkTag`, `renameGroup`, `mergeGroups`, `deleteItem` / `deleteGroup` and `removeFromGroup`, each returning the inverse.

### 5. Which view?

The view menu is `polytag/views`: `availableViews(defaultViewMenu(), capabilities)` ranks the views for a collection and greys out the ones it cannot support, with the reason; `capabilitiesOf(spaces, { profile, roles })` derives the capabilities (families, the cap on groups per item) and `polytag()` does it for you.

<!-- BEGIN generated:views -->
| view | name | it repairs | needs from the collection | shell / layout |
|---|---|---|---|---|
| `three-pane` | Three-pane: groups, table, inspector | the default | nothing | `three-pane` / `table` |
| `file-manager` | Two-pane file manager: group sidebar and list | Lower learning cost: the folder model, with no inspector to learn. | nothing | `two-pane` / `list` |
| `gallery` | Gallery: sidebar and cards with tag chips | Items recognised by their image, not their title. | nothing | `two-pane` / `cards` |
| `faceted` | Faceted browse: facet panel and results | Large collections with many families: narrow by several at once. | nothing | `three-pane` / `table` |
| `triage` | Triage: the untagged items, one at a time | Items that arrive faster than they are filed are never lost among the filed ones. | nothing | `three-pane` / `triage` |
| `board` | Board by family | Lifecycle at a glance: one column per tag of a family, drag to change it. | `needs-family` | `two-pane` / `board` |
| `miller` | Miller columns: three-pane with a column navigator | Deep or polyhierarchical taxonomies: every path stays visible. | nothing | `three-pane` / `table` |
| `calendar` | Calendar | Dated records placed in time. | `needs-date-role` | `two-pane` / `calendar` |
| `timeline` | Timeline | Records with a duration, placed in time. | `needs-start-role` | `two-pane` / `timeline` |
<!-- END generated:views -->

Draw one with `app.mount(el)` (in memory) or `await app.open(el)` (over the backend): `renderShell` composes a filter box, a navigator over the scopes (All, Unfiled, each group, with counts), the layout (table, list, cards, board with move-to-column, timeline, one-at-a-time triage; the calendar is a month or week grid of days, with the items known only to the month or year in a strip above it) and an inspector with the tag buttons (`aria-pressed` mixed for some of the selection) and a new-tag box. Everything a user does is a **command** (`model.commands()`, `model.dispatch(id, args)`), with a reason when it is disabled; undo takes back the last change. To draw it yourself, run `createViewModel(port, lens)` and render `model.items()`, or use `renderLayout` / `renderShell` / `renderTimeline` directly. The 12-point contract every view meets is one parametrised test (`tests/contract/view-contract.ts`).

When the data has several group spaces (a document's `tags`, `source` and `kind`, read with the `tags-array` grammar's `spaces` param), the `faceted` view draws one panel per space: toggle buttons with counts, any value within a panel and every panel with a choice, AND-ed with the scope and the text filter. `navigator: { surface: 'facets', spaces: ['kind', 'source'] }` picks the panels and their order. The choices are `toggle-facet { space, value }` and `clear-facets { space? }`, they read back from `model.state().facets`, and they are saved in a saved view and its share link (ADR 0005).

The group projections of zodal-groups remain the way to draw a group space on its own:

| the user says | view | from |
|---|---|---|
| "a file explorer", "folders" | tree, or Miller columns for deep trees | `renderTree` / `renderColumns` (`@zodal/groups-ui-vanilla`) over `projectTree` / `projectColumns`; inside polytag's shell: `renderShell(el, model, { navigator: groupsNavigator() })` (the tree; `{ surface: 'columns' }` for Miller columns, pointer only until i2mint/zodal-groups#74), from `polytag/vanilla`, with `import '@zodal/groups-ui-vanilla/styles.css'` and the optional peers `@zodal/groups-ui` and `@zodal/groups-ui-vanilla` |
| "filter by tags", "facets", "a sidebar" | one facet panel per family (OR within, AND across) | `facetPanel` / `renderFacets`; one call per family is a single pass over the items |
| "tag this item" | chip input with full paths | `renderTagInput`; `onWrite(delta)` persists and rolls back on failure |
| "tag a selection", "bulk edit tags" | tri-state menu, staged, "Apply to N items" | `renderTagMenu` (`@zodal/groups-ui-vanilla`) |
| "where is this item?" | breadcrumbs plus "also in" | `renderBreadcrumbs`, `otherLocations` |
| "a table of the items" | zodal's collection UI, with a tags column | the `zodal-collection-ui` skill |

React and shadcn renderers are not shipped; the renderers above are framework-free DOM.

## 6. Changing the data after it is shown

`await tagged(app, { embedded: { tags: 'tags' } })` (`import { tagged } from 'polytag/tagged'`) gives zodal-groups' tagged collection over the same data: `tag`, `untag`, `bulkTag`, `renameGroup`, `mergeGroups`, `moveInGroup` (reorder; the space must be `ordered: true` in the `polytag()` config), `removeFromGroup` (the item stays), `deleteItem`, smart groups with `setRule` and `extent`, and `revert(result.inverse)` for undo; `tc.commands` are the same operations in acture's command shape, for a palette. A space is either **embedded** on a record field (`embedded: { spaceName: 'field' }`: memberships only, `contains` edges, no ranks) or a store space (the default: kinds, ranks, rules). It needs the optional peers `@zodal/groups-collection` and `@zodal/store`. It is a **separate copy** from `app.mount` and `app.open` unless you mount over it: `await mountTagged(app, el)` (also from `polytag/tagged`) builds the collection and its port and mounts the view on them, and `app.mount(el, { port })` does the same over a port you built (`taggedPort`); `open` takes no port (the collection's provider is its persistence). Otherwise `app.mount` and `app.open` run on polytag's own in-memory port. To show a view over the collection yourself, use `taggedPort`: `const port = await taggedPort(tc, { space })` (also from `polytag/tagged`), then `renderShell(el, createViewModel(port, view))` from `polytag/views`. The view and the collection then share one state: a change made in either shows in the other. Undo uses the collection's own inverses. A write command answers with a Promise, and `model.settled()` waits for every write in flight.

## Rules that save a rewrite

- **Drag means add; a modifier (Alt) means move.** A silent move would drop the item's other memberships. (Under single-parent profiles such as `filesystem`, `resolveDrop` currently refuses the drag of an item that already has a parent, even as a move: i2mint/zodal-groups#18.)
- **Remove from a group is not delete.** The item and its other memberships stay.
- **Counts are de-duplicated over the closure**, never a sum of child counts (an item under two subgroups counts once).
- **Expansion is keyed by path, selection by node id.** The same group can appear twice in a tree.
- **Load existing data as a seed** (`defineGroups({ edges })` or `createGroupSpace({ nodes, edges })`), never with `add()` in a loop.
- **An agent's edits are proposals**: keep them out of the human's undo stack, with their own origin.

## Where to read more

- polytag: [synthesis](https://github.com/i2mint/polytag/blob/main/docs/research/synthesis.md), [ADR 0001](https://github.com/i2mint/polytag/blob/main/docs/decisions/0001-placement-and-seams.md), [UI patterns](https://github.com/i2mint/polytag/blob/main/docs/research/ui-patterns.md), [formats and grammars](https://github.com/i2mint/polytag/blob/main/docs/research/formats-and-grammars.md).
- The model and its decisions: [zodal-groups](https://github.com/i2mint/zodal-groups) README and `docs/research/_reconciliation.md`.
- Records, stores and tables: the `zodal-collections` and `zodal-collection-ui` skills.

The tables above are generated from the registries by `scripts/gen-skill-tables.mjs`; CI fails when they drift.
