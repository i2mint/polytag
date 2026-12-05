# ADR 0006 — Navigators: real Miller columns in the shell, and a seam for other navigators

*Status: accepted · 2026-12-05 · issue: [i2mint/polytag#3](https://github.com/i2mint/polytag/issues/3) (what remains of it) · decided as recommended; reopen the issue to override · amends [ADR 0002](0002-view-model-port-and-contract.md)*

## Context

The shell (`renderShell`) draws its own navigator. Its `columns` surface was drawn as the tree, nesting groups only by `/` in their ids, so a polyhierarchy (a group inside a group, a tag under its family, a group under two parents) did not nest at all. zodal-groups ships navigators of its own (`@zodal/groups-ui-vanilla`: `renderColumns`, `renderTree` over a `Groups` facade), but they are tag-aware and the shell is tag-agnostic. And the layout decided whether to redraw its rows from a key built by walking every row's id, label and chips on every change.

## Decision

1. **The port may say which groups a group is in**: `GroupInfo.parents?` (optional). The seed port gives them (the groups containing the group in its space: a sub-group's parent, a tag's family), and `taggedPort` passes them through. The shell's tree and Miller columns nest by them when the port gives any group a parent (the tree shows each group once, under its first parent), and by `/` in ids otherwise. The hierarchy and the trail are pure functions (`views/navigation.ts`), so a navigator other than the shell's own can reuse them.
2. **The `columns` surface is Miller columns**: the first column is All, Unfiled and the top groups; then one column per group of the *trail*, the groups clicked through. A group with several parents is shown under the one it was reached through (the column to its left says which). A click in an earlier column cuts the trail there. A scope set from elsewhere (a command, a saved view) rebuilds the trail as the shortest path from a top group to it. Groups in a cycle with nothing above them are listed in the first column, so every group is reachable, and a hierarchy thousands deep is walked without recursion. Up and Down move within a column, Right opens the group and moves into its column, Left goes back to the parent; an arrow with a modifier is left to the browser. The trail is the renderer's state, not the model's: the model's scope stays one group (ADR 0005).
3. **`ViewModel.itemsKey()`**: a key that changes whenever `items()` would answer differently, apart from the selection (the data's epoch, the scope, the facets' choices, the text filter; for triage, its queue's own state). The layout compares it instead of walking every row, so a selection change or a keystroke in another pane costs no row walk.
4. **Next (same issue): a navigator seam in the shell.** `renderShell(el, model, { navigator })`, one option taking a function that draws a navigator into the shell's navigator pane and redraws it on every change; the default is the shell's own. Its replacement exists: an adapter over `@zodal/groups-ui-vanilla` in a tag-aware subpath, over a tagged collection's live space.

## Consequences

- No caller changes: `parents` is optional, and a port without it nests by `/` as before. The tree surface is unchanged.
- `ViewModelOf.itemsKey()` is a new required member: a hand-written implementation of the model's interface must add it.
- A renderer that draws rows from anything the key does not cover (a field read from the record that changes without the port saying so) must call `model.refresh()`, as before: the key is only as fresh as `items()`.
