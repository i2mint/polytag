# polytag playground: design brief

*Written 2026-12-05 with the design-lead skill (i2mint/polytag#63). This file is the app's design contract: the builder follows it, the design critic reviews against it, and a change of look is a change here first.*

## 1. What it is, and for whom

- **Kind:** devtool (developer tool, log or config viewer).
- **Who uses it, where:** a developer deciding whether polytag fits their tagged data, usually at a desk on a laptop or a wide screen, sometimes on a phone from a link someone shared.
- **Top three tasks:** 1. paste or upload their data and see how it is read; 2. try it in a view (pick a layout, select, tag, delete); 3. take it away (an export in another shape, the code, a share link). Everything else (the backend, the import plan, the event log) is secondary.
- **Mode:** productive. **Personality in one word:** competent.

## 2. Look and feel

- **Direction:** Quiet pro (`quiet-pro`). Near-neutral surfaces, hairline borders, one restrained accent.
- **Chosen by:** the lead, not the owner. The kind's first pick is `terminal`, but this page is mostly prose and forms; monospace prose reads worse, and the data itself is already shown in a mono face. Reopen to override.
- **What makes it this app's and not the template's:** the polytag green (`#2f5d50`, `#7fc4ad` in dark) as the one accent, the same colour as the page's `theme-color`, instead of the direction's indigo.
- **Default mode:** follows the system. `src/main.ts` puts `.dark` on `<html>` from `prefers-color-scheme`, and follows its changes.

```yaml
# tokens as chosen. theme.css is generated: design_kb.py css quiet-pro --overrides design-overrides.json --out src/theme.css --force
direction: quiet-pro
fonts: {heading: "Geist Sans", body: "Geist Sans", mono: "Geist Mono", heading_weight: 600}  # self-hosted with Fontsource
colour: {background: "#fbfbfb", foreground: "#18181b", brand: "#2f5d50 (dark #7fc4ad)"}
shape: {radius: "7px", border: "1px", shadow: "0 1px 2px rgb(0 0 0 / .05)"}
density: comfortable
motion: "100-150 ms eases, no bounce; none under reduced motion"
icons: none yet (every control is labelled; see section 4)
```

## 3. Layout

- **Archetype:** one step at a time (`flow`), as a single page of numbered steps: 1. Your data, 2. How it was read, 3. Where it lives, 4. How it looks, 5. Try it, 6. Take it away, 7. The code, 8. Share. The steps that are only empty (the import plan, the backend's log) take no room.
- **The first step is the content.** On a phone the textarea holding the data is the main content of the first screen. The probe counts it as a control, so its "content starts at" figure measures the second step and is not the acceptance number here. What must hold is that the data is visible on the first phone screen.
- **Wide window:** from 840 px the live view puts groups, items and inspector side by side (the three-pane lens), and from 1200 px the page widens to 92 rem. The view menu, the live view, the export and the code take the width; the other steps stay a readable 56 rem column; prose is capped at 70 characters.

## 4. Actions

| Action | Where | Shown as |
|---|---|---|
| Paste data | step 1 | the textarea, first |
| Upload | step 1 | one `Upload` control: *A file or a zip…* or *A folder…* (a browser asks for one or the other) |
| Start from a sample | step 1 | a select beside Upload |
| Pick a layout | step 4 | a list of buttons, the chosen one filled with the accent; the unavailable ones last, with their reason as a muted caption |
| Select, tag, create in the live view | step 5 | the layout's toolbar (select all, new item, undo) |
| Clear selection, Remove from the group, Delete | step 5 | **the selection bar**, in the toolbar row in place of the new-item box while something is selected; Delete names its count ("Delete 2 items") and is drawn in the destructive colour |
| Copy link | step 8 | the primary button, first, saying *Copied* on itself for two seconds |

No icons yet: every control has a visible label, so nothing needs a name it does not show.

## 5. Information architecture

- **Navigation model:** a single scrolling page of numbered steps; no navigation chrome.
- **Where the top three tasks start:** paste on the first screen; try it at step 5; take it away at steps 6 to 8.

## 6. Interaction rules

The behaviour rules are `tw-frontend-ux`. Specific here:

- **Selection replaces the bar's creating part:** while something is selected, the toolbar row shows Clear selection, Remove from the group (in a group edited by hand only) and Delete in place of the new-item box, so the rows below do not move under the finger. When the selection goes, the focus moves to the items, never to the page.
- **Feedback on the thing pressed:** Copy link and Copy say so on themselves, and the status line says so too.

## 7. Components

- **Reused:** polytag's own DOM renderers (`renderShell`, `renderLayout`), styled here through their `data-*` hooks; nothing visual lives in the library.
- **New here:** the Upload control (a `details` menu), because a file picker cannot pick a file or a folder in one dialog.

## 8. Do and do not

- Do: one accent, for the chosen and the primary only; the data in the mono face; hairline borders, not cards in cards.
- Do not: add a permanent row of controls for a new feature; put a colour or a font in a component instead of a token.

## 9. Acceptance checks

`python3 ~/.claude/skills/design-lead/scripts/ui_probe.py <url>` (and `--dark`), then the `design-critic` agent against this file.

- [ ] The data is visible on the first phone screen; no horizontal overflow.
- [ ] Geist Sans and Geist Mono render (no fallback face); every colour is a token.
- [ ] At 1440 px the live view shows groups, items and inspector side by side.
- [ ] Nothing is selected: no Clear selection, Remove or Delete on screen; selecting does not move the rows.
- [ ] Checkboxes at least 24 px.

## 10. Decisions

| Date | Decision | Why |
|---|---|---|
| 2026-12-05 | Direction `quiet-pro`, layout `flow` | a page of steps, mostly prose and forms; `terminal` would put the prose in monospace |
| 2026-12-05 | The polytag green as the accent | the one deliberate thing; it was already the page's theme colour |
| 2026-12-05 | A selection bar in polytag's layout renderer, not only in the playground | the toolbar crowding is the library's; every app drawing `renderLayout` gets it |
