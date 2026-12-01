# ADR 0002 — The view model, the collection port and the view contract

*Status: accepted · 2026-12-01 · issue: [i2mint/polytag#3](https://github.com/i2mint/polytag/issues/3), slice S1*

## Context

Eight default views (three-pane, file manager, gallery, faceted, triage, board, Miller columns, calendar and timeline) share one set of behaviours: memberships are shown, selection has a header and a count, tagging is tri-state, violations are messages, create happens in scope, remove is not delete, undo works, every gesture is a command, the unfiled items are reachable, and the lens round-trips through a link. Writing that once per renderer would let the renderers drift.

## Decision

1. **One headless `ViewModel`** (`polytag/views`, tag-agnostic) holds what a lens does not: scope, text filter, selection, messages. The layouts differ only in how they project the model's rows (table, list and cards are the same rows; board, calendar, timeline and triage are later projections).
2. **A tag-agnostic `CollectionPort`** is the model's whole view of the data: items, memberships as chips, groups (with an optional family and a smart flag), and writes that return what succeeded, what failed and why (worded for a person, with a fix when there is one), and an opaque inverse. A groups-collection adapter, an in-memory port and anything else fill it. The model never imports `@zodal/groups-*`.
3. **Everything a user does is a command** shaped like acture's `CommandRecord` (`id`, `label`, `enabled`, `reason`, `destructive`, `shortcut`), run with `dispatch(id, args)`. Undo is the app's history running the `revert` command on the inverse a command returned. The model keeps one level only (the last change), so `revert` with no argument takes it back and the Undo button has something to be enabled for; any more is the app's history. An inverse is a **capability**: `revert` takes only an inverse this model handed out (or one the port vouches for with `isInverse`), so a caller that can run commands cannot make the port restore an arbitrary state. A port notification or `refresh()` drops the one level, because a snapshot inverse would wipe what someone else wrote. `remove-from-scope` (enabled only inside a static group) and `delete` (destructive) are different commands.
4. **Scopes**: everything, Unfiled (always present) and each group. The two non-group scopes have ids `(all)` and `(unfiled)`.
5. **Selection** is an id set or "everything matching" (a query that follows the scope and filter), with a header over the rows shown, a count, and text for a screen reader. The lens's `selectionAcrossFilter` decides whether a filter that hides selected items drops them (`drop`) or keeps and counts them (`keep-visible`). A scope change clears the selection.
6. **The lens round-trips through a link** as a `SavedView` (the lens, the scope group and the text filter), never with a local record id.
7. **The 12-point contract is one parametrised test** (`tests/contract/view-contract.ts`): a driver turns "do this gesture, read that state" into model calls or DOM events. A point a driver does not meet yet is listed as `pending` and runs as an expected failure, so a renderer cannot claim a point it does not meet, and the run goes red when a pending point starts to pass.

## Consequences

- Later slices add layouts (board, calendar, timeline, triage), the layout DOM, the tag-aware derivation of capabilities and a `polytag/vanilla` subpath, each run through the same contract.
- The port is the extraction candidate for zodal: it is small, tag-agnostic and has no dependency.

## Addendum: lenses that are not a list of everything in scope

The board (`boardOf`, `move-to-column`) runs the same contract as the list layouts (primary `multiValue`, so a card is in one column). **Triage** shows the unfiled items one at a time: its rows, selection and commands are the queue whatever the scope, so the generic contract's dataset (which needs filed items on screen) does not apply; `tests/triage.test.ts` runs the points that do (the queue is the unfiled items, filing is one command with a message on refusal, undo brings the item back and the count down, every gesture is a command with a reason when disabled, labels are text, keys ignored in text fields, focus kept, the next item announced). The **timeline** layout (`renderLayout` with `layout.kind: 'timeline'`, over `timelineModel`) runs the generic contract (a record without a date is undated, still a row); a calendar will be added the same way.

## Addendum: the shell

`renderShell(el, model, { profile? })` composes the panes the lens asks for (`single`, `two-pane`, `three-pane`; `inspector: false` drops the inspector): a filter box, a navigator over `model.scopes()` (surfaces tree, columns, facets and chips; `auto` follows the profile), the layout, and an inspector with one tag button per assignable tag (`aria-pressed` true, false or mixed, with what a press does) and a box to make a new tag. It is dependency-free and tag-agnostic, so it does not use `@zodal/groups-ui-vanilla` (whose navigators need a live group space and groups-core 0.2); a host that wants those draws them and sends `set-scope` itself. The shell runs the whole 12-point contract with no pending point (`tests/shell.test.ts`), through its real controls.

### Addendum: the calendar layout

The calendar reads the same placement as the timeline (`model.timeline()`, from the layout's `dateField`), so `after x` relations and the unparseable-date reasons come for free. The layout draws one month or week (UTC, weeks from Monday) as a table of days; an item with a day or instant precision is in its day's cell, and one with only a month or year is in a strip above the grid when it overlaps the period shown. Whatever the grid cannot place (another month, a date outside the padding days) is listed under "Other dates", and what has no date under "Undated": every item is drawn once. Previous and next move by a month or a week and keep the focus on the button; the first period is the newest dated item unless `renderLayout(el, model, { calendar: { anchor } })` says otherwise. It is checked by the generic layout contract and its own tests, not a bespoke contract.
