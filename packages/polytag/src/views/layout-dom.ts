/**
 * `renderLayout`: the layout DOM of a view model (i2mint/polytag#3, slice S2): the items in
 * scope as a table, a list, or cards, with the chips of each item, a tri-state header
 * checkbox, "select all matching", a live region for the selection, a message region, and a
 * bar of the commands that need no argument (new item, remove from group, delete, undo).
 *
 * It draws and reports, nothing more: the navigator, the tag widgets and the inspector belong
 * to the shell (slice S4). Everything the data supplies goes in as text, never markup.
 *
 * What is redrawn: the two live regions and the command bar persist (so a screen reader hears
 * their changes, and typed text survives); the rows are rebuilt only when the items, their
 * chips, the scope or the filter change, and a selection change only updates the checkboxes in
 * place. The control that has focus keeps it (or the row at its place, if it is gone).
 * Only one row checkbox is a tab stop; ArrowUp/ArrowDown/Home/End move between them.
 * Mod+A selects all matching, Escape clears, Mod+Z undoes: none of them when the key is
 * typed into a text field, while composing, or when there is nothing to do.
 *
 * ```ts
 * const model = createViewModel(port, lens);
 * const layout = renderLayout(el, model);   // redraws when the model changes
 * layout.destroy();
 * ```
 *
 * One layout per element: a second `renderLayout` on the same element replaces the first.
 *
 * Tag-agnostic: no `@zodal/groups-*` import.
 */

import { boardOf } from './board.js';
import { datetimeAttr, formatTime, timelineModel } from './timeline.js';
import type { ItemRow, ViewModel } from './model.js';

export interface RenderLayoutOptions<R extends object = Record<string, unknown>> {
  /** Chips shown on an item before `+N`. Default 3. */
  readonly maxChips?: number;
  /** The record to create from the title typed in the new-item box. Default `{ title }`. */
  readonly newRecord?: (title: string) => Partial<R>;
}

export interface LayoutHandle {
  destroy(): void;
}

/** The commands the layout gives a button; the rest need an argument (a group, a tag, text) a shell supplies. */
export const LAYOUT_COMMANDS = ['select-all', 'clear-selection', 'create-item', 'remove-from-scope', 'delete', 'revert'] as const;

const mounted = new WeakMap<Element, LayoutHandle>();

const isTextTarget = (t: EventTarget | null): boolean => {
  const n = t as HTMLElement | null;
  if (!n || typeof n.tagName !== 'string') return false;
  const tag = n.tagName.toLowerCase();
  return tag === 'textarea' || n.isContentEditable === true || (tag === 'input' && !['checkbox', 'radio', 'button'].includes((n as HTMLInputElement).type));
};

/** Draw the layout of `model` into `el`. */
export function renderLayout<R extends object>(el: Element, model: ViewModel<R>, options: RenderLayoutOptions<R> = {}): LayoutHandle {
  mounted.get(el)?.destroy();
  const doc = el.ownerDocument;
  const maxChips = options.maxChips ?? 3;
  const newRecord = options.newRecord ?? ((title: string) => ({ title }) as unknown as Partial<R>);
  let alive = true;
  const closedYears = new Set<string>();
  let typedTitle = '';

  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (text !== undefined) node.textContent = text;
    return node;
  };

  // the parts that persist
  const root = make('section', { class: 'polytag-layout' });
  const live = make('div', { role: 'status', 'aria-live': 'polite', 'data-live': '' });
  const bar = make('div', { role: 'group', 'aria-label': 'Selection and item commands', 'data-toolbar': '' });
  const header = make('input', { type: 'checkbox', 'data-select-header': '', 'aria-label': 'Select all shown' });
  const titleInput = make('input', { type: 'text', 'data-new-title': '', 'aria-label': 'Title of the new item', placeholder: 'New item title' });
  const buttons = make('span', { 'data-commands': '' });
  const messagesEl = make('div', { role: 'alert', 'data-messages': '' });
  const content = make('div', { 'data-content': '' });
  bar.append(header, titleInput, buttons);
  root.append(live, bar, messagesEl, content);

  const chips = (row: ItemRow<R>): HTMLElement => {
    const wrap = make('span', { 'data-chips': '' });
    for (const c of row.chips.slice(0, maxChips)) wrap.append(make('span', { 'data-chip': c.group, 'data-kind': c.kind }, c.label));
    const rest = row.chips.slice(maxChips);
    if (rest.length) wrap.append(make('span', { 'data-chips-more': '', title: rest.map((c) => c.label).join(', ') }, `+${rest.length}`));
    return wrap;
  };
  const checkbox = (row: ItemRow<R>): HTMLInputElement => {
    const box = make('input', { type: 'checkbox', 'data-row-select': row.id, 'aria-label': `Select ${row.label}`, tabindex: '-1' });
    box.checked = row.selected;
    return box;
  };
  const boxes = (): HTMLInputElement[] => [...content.querySelectorAll<HTMLInputElement>('input[data-row-select]')];

  const enabled = (id: string): boolean => model.commands().some((c) => c.id === id && c.enabled);

  let structure = '';
  let messageSig = '';
  let commandSig = '';

  const syncTabStop = (preferred?: Element | null): void => {
    const all = boxes();
    const stop = (preferred && all.includes(preferred as HTMLInputElement) ? (preferred as HTMLInputElement) : undefined) ?? all.find((b) => b.tabIndex === 0) ?? all[0];
    for (const b of all) b.tabIndex = b === stop ? 0 : -1;
  };

  const draw = (): void => {
    if (!alive) return;
    for (const d of content.querySelectorAll<HTMLDetailsElement>('details[data-year]')) {
      if (d.open) closedYears.delete(d.getAttribute('data-year')!);
      else closedYears.add(d.getAttribute('data-year')!);
    }
    const rows = model.items();
    const selection = model.selection();
    const kind = model.view.layout.kind;
    const layout = kind === 'table' || kind === 'cards' || kind === 'board' || kind === 'triage' || kind === 'timeline' ? kind : 'list';
    root.setAttribute('data-layout', layout);
    bar.hidden = layout === 'triage'; // one item at a time: no select-all, no new-item box (Undo is on the card)

    // live region: text only when it changes
    const triageNow = layout === 'triage' ? model.triage() : undefined;
    const liveText = triageNow ? (triageNow.current ? `${triageNow.current.label}. ${triageNow.done} done, ${triageNow.remaining} left` : 'All filed. Nothing left to triage.') : selection.liveText;
    if (live.textContent !== liveText) live.textContent = liveText;
    header.checked = selection.header === 'all';
    header.indeterminate = selection.header === 'some';

    // command buttons, rebuilt only when what they say or allow changes (the title box persists)
    const commands = layout === 'triage' ? [] : model.commands().filter((c) => (LAYOUT_COMMANDS as readonly string[]).includes(c.id)); // triage keeps its commands on the card
    const sig = JSON.stringify([commands.map((c) => [c.id, c.label, c.enabled, c.reason ?? '']), rows.length]);
    const focused = doc.activeElement;
    const focusedCommand = focused && buttons.contains(focused) ? focused.getAttribute('data-command') : null;
    if (sig !== commandSig) {
      commandSig = sig;
      buttons.replaceChildren(
        ...commands.map((cmd) => {
          const label = cmd.id === 'select-all' ? `Select all matching (${rows.length})` : cmd.label;
          const b = make('button', { type: 'button', ...(cmd.id === 'select-all' ? { 'data-select-all': '' } : {}), 'data-command': cmd.id, ...(cmd.destructive ? { 'data-destructive': 'true' } : {}) }, label);
          b.disabled = !cmd.enabled;
          if (!cmd.enabled && cmd.reason) b.title = cmd.reason;
          return b;
        }),
      );
    }

    // messages: rebuilt (and so re-announced) only when they differ
    const ms = model.state().messages;
    const msig = JSON.stringify(ms.map((m) => [m.kind, m.text, m.fix ?? '']));
    if (msig !== messageSig) {
      messageSig = msig;
      messagesEl.replaceChildren(...ms.map((m) => make('p', { 'data-message': m.kind }, m.fix ? `${m.text} (${m.fix})` : m.text)));
    }

    // rows: rebuilt only when the items, their chips, the layout or the order change
    const tri = layout === 'triage' ? model.triage() : undefined;
    const dateKey = layout === 'timeline' && model.view.layout.kind === 'timeline' ? rows.map((r) => `${String((r.record as Record<string, unknown>)[(model.view.layout as { startField: string }).startField])}~${String((r.record as Record<string, unknown>)[(model.view.layout as { endField?: string }).endField ?? ''])}`).join(',') : '';
    const key = `${layout}|${dateKey}|${tri ? `${tri.current?.id ?? ''}\u0000${tri.current?.label ?? ''}|${tri.remaining}|${tri.done}|${model.commands().find((c) => c.id === 'revert')?.enabled}` : ''}|${model.groups().map((g) => `${g.id}:${g.family ?? ''}:${g.label ?? ''}`).join(',')}|${rows.map((r) => `${r.id}\u0000${r.label}\u0000${r.chips.map((c) => `${c.group}:${c.kind}:${c.label}`).join(',')}`).join('\u0001')}`;
    const active = doc.activeElement;
    const focusAttr = active && content.contains(active) ? (['data-triage-assign', 'data-triage-skip', 'data-move-to'] as const).map((a) => [a, active.getAttribute(a)] as const).find(([, v]) => v !== null) : undefined;
    const focusId = active && content.contains(active) ? active.getAttribute('data-row-select') : null;
    const focusIndex = focusId === null ? -1 : boxes().findIndex((b) => b === active);
    // a card drawn twice (a board in `duplicate` mode): which copy had the focus
    const focusCopy = focusId === null ? 0 : boxes().filter((b) => b.getAttribute('data-row-select') === focusId).indexOf(active as HTMLInputElement);
    if (key !== structure) {
      structure = key;
      if (tri) {
        if (!tri.current) content.replaceChildren(make('p', { 'data-empty': '', tabindex: '-1' }, 'All filed. Nothing left to triage.'));
        else {
          const card = make('article', { 'data-triage-current': '', 'data-id': tri.current.id, tabindex: '-1' });
          card.append(make('h3', { 'data-title': '' }, tri.current.label));
          const tags = make('div', { role: 'group', 'aria-label': 'File under' });
          model.groups().filter((g) => !g.smart).forEach((g, i) => tags.append(make('button', { type: 'button', 'data-triage-assign': g.id, ...(i < 9 ? { 'aria-keyshortcuts': String(i + 1) } : {}) }, i < 9 ? `${i + 1} ${g.label ?? g.id}` : (g.label ?? g.id))));
          const skipCmd = model.commands().find((c) => c.id === 'triage-skip')!;
          const skip = make('button', { type: 'button', 'data-triage-skip': '', 'aria-keyshortcuts': 's ArrowRight' }, 'Skip (s)');
          skip.disabled = !skipCmd.enabled;
          if (!skipCmd.enabled && skipCmd.reason) skip.title = skipCmd.reason;
          const revertCmd = model.commands().find((c) => c.id === 'revert')!;
          const undo = make('button', { type: 'button', 'data-command': 'revert', 'aria-keyshortcuts': 'Control+Z Meta+Z' }, 'Undo');
          undo.disabled = !revertCmd.enabled;
          if (!revertCmd.enabled && revertCmd.reason) undo.title = revertCmd.reason;
          card.append(tags, skip, undo, make('p', { 'data-triage-progress': '' }, `${tri.done} done, ${tri.remaining} left`));
          content.replaceChildren(card);
        }
      } else if (rows.length === 0) {
        content.replaceChildren(make('p', { 'data-empty': '' }, 'Nothing to show here.'));
      } else if (layout === 'timeline' && model.view.layout.kind === 'timeline') {
        const cfg = model.view.layout;
        const byId = new Map(rows.map((r) => [r.id, r] as const));
        let model2;
        try {
          model2 = timelineModel(
            rows.map((r) => ({ id: r.id, [cfg.startField]: (r.record as Record<string, unknown>)[cfg.startField], ...(cfg.endField ? { [cfg.endField]: (r.record as Record<string, unknown>)[cfg.endField] } : {}) })),
            { startField: cfg.startField, endField: cfg.endField },
          );
        } catch (error) {
          model2 = undefined;
          content.replaceChildren(make('p', { 'data-error': '' }, `The timeline cannot be drawn: ${error instanceof Error ? error.message : String(error)}`));
        }
        if (model2) {
          const li = (id: string, when?: (typeof model2.entries)[number], reason?: string): HTMLElement => {
            const row = byId.get(id)!;
            const item = make('li', { 'data-id': id, ...(when?.approximate ? { 'data-approximate': 'true' } : {}), ...(reason ? { title: reason } : {}) });
            item.append(checkbox(row));
            if (when) {
              const dt = datetimeAttr(when);
              item.append(make('time', dt ? { datetime: dt } : {}, formatTime(when)));
              if (when.approximate) item.append(make('span', { 'data-approx-marker': '', title: 'approximate time' }, '≈'));
            }
            item.append(make('span', { 'data-title': '' }, row.label), chips(row));
            return item;
          };
          const wrap = make('div', { 'data-layout-timeline': '' });
          const placed = make('div', { 'data-timeline': 'placed' });
          const years = new Map<string, HTMLElement[]>();
          for (const entry of model2.entries) {
            const year = String(new Date(entry.start).getUTCFullYear());
            const list = years.get(year);
            const node = li(entry.id, entry);
            if (list) list.push(node);
            else years.set(year, [node]);
          }
          for (const [year, nodes] of years) {
            const details = make('details', { 'data-year': year });
            if (!closedYears.has(year)) details.setAttribute('open', '');
            details.append(make('summary', {}, `${year} (${nodes.length})`));
            const ul = make('ul');
            ul.append(...nodes);
            details.append(ul);
            placed.append(details);
          }
          wrap.append(placed);
          if (model2.undated.length) {
            const section = make('section', { 'data-bucket': 'undated' });
            section.append(make('h3', {}, `Undated (${model2.undated.length})`));
            const ul = make('ul');
            for (const u of model2.undated) ul.append(li(u.id, undefined, u.reason));
            section.append(ul);
            wrap.append(section);
          }
          content.replaceChildren(wrap);
        }
      } else if (layout === 'board' && model.view.layout.kind === 'board') {
        const cfg = model.view.layout;
        const board = boardOf(rows, model.groups(), { family: cfg.groupBy.family, multiValue: cfg.multiValue, showEmpty: cfg.showEmpty });
        const wrap = make('div', { 'data-layout-board': '' });
        const column = (attr: Record<string, string>, title: string, cards: readonly ItemRow<R>[], movable?: string): HTMLElement => {
          const col = make('section', attr);
          col.append(make('h3', {}, `${title} (${cards.length})`));
          if (movable !== undefined) col.append(make('button', { type: 'button', 'data-move-to': movable, 'aria-label': `Move selected to ${title}` }, 'Move selected here'));
          const ul = make('ul');
          for (const row of cards) {
            const li = make('li', { 'data-id': row.id });
            li.append(checkbox(row), make('span', { 'data-title': '' }, row.label), chips(row));
            ul.append(li);
          }
          col.append(ul);
          return col;
        };
        for (const c of board.columns) wrap.append(column({ 'data-column': c.id }, c.label, c.cards, c.id));
        wrap.append(column({ 'data-bucket': 'none' }, `No ${cfg.groupBy.family}`, board.none));
        if (board.conflicts.length) wrap.append(column({ 'data-bucket': 'conflict' }, `Several ${cfg.groupBy.family} tags`, board.conflicts));
        content.replaceChildren(wrap);
      } else if (layout === 'table') {
        const table = make('table', { 'data-layout-table': '', 'aria-label': 'Items' });
        const head = make('thead');
        const hr = make('tr');
        for (const h of ['Select', 'Item', 'Tags']) hr.append(make('th', { scope: 'col' }, h));
        head.append(hr);
        const body = make('tbody');
        for (const row of rows) {
          const tr = make('tr', { 'data-id': row.id });
          const c1 = make('td');
          c1.append(checkbox(row));
          const c3 = make('td');
          c3.append(chips(row));
          tr.append(c1, make('td', { 'data-title': '' }, row.label), c3);
          body.append(tr);
        }
        table.append(head, body);
        content.replaceChildren(table);
      } else {
        const list = make('ul', layout === 'cards' ? { 'data-layout-cards': '' } : { 'data-layout-list': '' });
        for (const row of rows) {
          const li = make('li', { 'data-id': row.id });
          li.append(checkbox(row), make('span', { 'data-title': '' }, row.label), chips(row));
          list.append(li);
        }
        content.replaceChildren(list);
      }
    }
    // selection state, in place (a card may be on the board more than once)
    const byId = new Map(rows.map((r) => [r.id, r] as const));
    for (const node of content.querySelectorAll('[data-id]')) {
      const row = byId.get(node.getAttribute('data-id')!);
      if (!row) continue;
      const b = node.querySelector('input[data-row-select]') as HTMLInputElement | null;
      if (b && b.checked !== row.selected) b.checked = row.selected;
      if (row.selected) node.setAttribute('data-selected', 'true');
      else node.removeAttribute('data-selected');
    }
    const movable = enabled('move-to-column');
    const moveReason = model.commands().find((c) => c.id === 'move-to-column')?.reason;
    for (const b of content.querySelectorAll<HTMLButtonElement>('button[data-move-to]')) {
      b.disabled = !movable;
      if (!movable && moveReason) b.title = moveReason;
      else b.removeAttribute('title');
    }
    const copies = focusId === null ? [] : boxes().filter((b) => b.getAttribute('data-row-select') === focusId);
    const focusTarget = copies[Math.max(0, Math.min(focusCopy, copies.length - 1))];
    syncTabStop(focusTarget ?? null);

    if (focusAttr) {
      const [attr, value] = focusAttr;
      const again = [...content.querySelectorAll<HTMLElement>(`[${attr}]`)].find((n) => n.getAttribute(attr) === value) ?? content.querySelector<HTMLElement>('[data-triage-assign], [data-triage-skip]');
      if (again && !(again as HTMLButtonElement).disabled) again.focus();
      else content.querySelector<HTMLElement>('[data-triage-current], [data-empty]')?.focus();
    }
    // focus: the same control if it is still there and enabled, else its neighbour
    if (focusId !== null && doc.activeElement !== focusTarget) {
      const all = boxes();
      (focusTarget ?? all[Math.min(Math.max(focusIndex, 0), all.length - 1)] ?? header).focus();
    }
    if (focusedCommand !== null) {
      const again = [...buttons.querySelectorAll<HTMLButtonElement>('button[data-command]')].find((b) => b.getAttribute('data-command') === focusedCommand);
      if (again && !again.disabled) again.focus();
      else if (doc.activeElement === doc.body || !el.contains(doc.activeElement)) (boxes()[0] ?? header).focus();
    }
  };

  const onClick = (event: Event): void => {
    const target = event.target as Element | null;
    if (!alive || !target || typeof target.closest !== 'function') return;
    const box = target.closest('input[data-row-select]');
    if (box) {
      model.dispatch('select', { ids: [box.getAttribute('data-row-select')], how: 'toggle' });
      return;
    }
    if (target.closest('input[data-select-header]')) {
      const shown = model.items();
      // act on the rows shown: a selection the filter hides is left alone
      if (model.selection().header === 'all') model.dispatch('select', { ids: shown.map((r) => r.id), how: 'toggle' });
      else model.dispatch('select', { ids: shown.map((r) => r.id), how: 'add' });
      return;
    }
    const assign = target.closest('button[data-triage-assign]');
    if (assign) {
      model.dispatch('triage-assign', { group: assign.getAttribute('data-triage-assign') });
      return;
    }
    if (target.closest('button[data-triage-skip]')) {
      model.dispatch('triage-skip');
      return;
    }
    const move = target.closest('button[data-move-to]');
    if (move && !(move as HTMLButtonElement).disabled) {
      model.dispatch('move-to-column', { group: move.getAttribute('data-move-to') });
      return;
    }
    const button = target.closest('button[data-command]');
    if (button && !(button as HTMLButtonElement).disabled) {
      const id = button.getAttribute('data-command')!;
      if (id === 'create-item') {
        const title = titleInput.value.trim();
        const result = model.dispatch('create-item', { record: newRecord(title || 'Untitled') });
        if (result.ok) {
          typedTitle = '';
          titleInput.value = '';
        }
      } else model.dispatch(id);
    }
  };
  titleInput.addEventListener('input', () => (typedTitle = titleInput.value));

  const onKeydown = (event: Event): void => {
    const e = event as KeyboardEvent;
    if (!alive || typeof e.key !== 'string' || e.isComposing) return;
    const inText = isTextTarget(e.target);
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'a' && !inText) {
      if (enabled('select-all')) {
        e.preventDefault();
        model.dispatch('select-all');
      }
      return;
    }
    if (mod && e.key.toLowerCase() === 'z' && !inText) {
      if (enabled('revert')) {
        e.preventDefault();
        model.dispatch('revert');
      }
      return;
    }
    if (e.key === 'Escape' && !inText) {
      if (enabled('clear-selection')) model.dispatch('clear-selection');
      return;
    }
    if (model.view.layout.kind === 'triage' && !inText && !mod && !e.altKey) {
      const digit = /^[1-9]$/.test(e.key) ? Number(e.key) - 1 : -1;
      const choices = model.groups().filter((g) => !g.smart).slice(0, 9);
      if (digit >= 0 && choices[digit] && enabled('triage-assign')) {
        e.preventDefault();
        model.dispatch('triage-assign', { group: choices[digit]!.id });
      } else if (e.key === 's' || e.key === 'ArrowRight') {
        if (enabled('triage-skip')) {
          e.preventDefault();
          model.dispatch('triage-skip');
        }
      }
      return;
    }
    const all = boxes();
    const at = all.indexOf(e.target as HTMLInputElement);
    if (at < 0) return;
    const to = e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowUp' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : undefined;
    if (to !== undefined) {
      const next = all[Math.max(0, Math.min(all.length - 1, to))];
      if (next) {
        e.preventDefault();
        syncTabStop(next);
        next.focus();
      }
    }
  };

  // first draw before anything is attached: if it throws, nothing is left listening
  draw();
  el.replaceChildren(root);
  titleInput.value = typedTitle;
  draw();
  el.addEventListener('click', onClick);
  el.addEventListener('keydown', onKeydown);
  const off = model.subscribe(draw);
  const handle: LayoutHandle = {
    destroy() {
      if (!alive) return;
      alive = false;
      off();
      el.removeEventListener('click', onClick);
      el.removeEventListener('keydown', onKeydown);
      el.replaceChildren();
      if (mounted.get(el) === handle) mounted.delete(el);
    },
  };
  mounted.set(el, handle);
  return handle;
}
