/**
 * `renderLayout`: the layout DOM of a view model (i2mint/polytag#3, slice S2): the items in
 * scope as a table (an ARIA grid), a list, or cards, with the chips of each item, a tri-state
 * header checkbox, "select all matching", a live region for the selection, a message region,
 * and a bar of the commands that need no argument (new item, remove from group, delete, undo).
 *
 * It draws and reports, nothing more: the navigator, the tag widgets and the inspector belong
 * to the shell (slice S4). Everything the data supplies goes in as text, never markup. The
 * control that has focus keeps it across a redraw. Keys: ArrowUp/ArrowDown/Home/End move
 * between the row checkboxes, Space toggles (a checkbox does that itself), Mod+A selects all
 * matching, Escape clears.
 *
 * ```ts
 * const model = createViewModel(port, lens);
 * const layout = renderLayout(el, model);   // redraws when the model changes
 * layout.destroy();
 * ```
 *
 * Tag-agnostic: no `@zodal/groups-*` import.
 */

import type { ItemRow, ViewModel } from './model.js';

export interface RenderLayoutOptions {
  /** Chips shown on an item before `+N`. Default 3. */
  readonly maxChips?: number;
}

export interface LayoutHandle {
  destroy(): void;
}

/** The commands the layout gives a button; the rest need an argument (a group, a tag, text) a shell supplies. */
export const LAYOUT_COMMANDS = ['select-all', 'clear-selection', 'create-item', 'remove-from-scope', 'delete', 'revert'] as const;

/** Draw the layout of `model` into `el`. */
export function renderLayout<R extends object>(el: Element, model: ViewModel<R>, options: RenderLayoutOptions = {}): LayoutHandle {
  const doc = el.ownerDocument;
  /** What was typed in the new-item box, kept across a redraw that is not caused by creating it. */
  let typedTitle = '';
  const maxChips = options.maxChips ?? 3;
  let alive = true;

  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const run = (id: string, args?: Record<string, unknown>): void => void model.dispatch(id, args);

  const chips = (row: ItemRow<R>): HTMLElement => {
    const wrap = make('span', { 'data-chips': '' });
    for (const c of row.chips.slice(0, maxChips)) wrap.append(make('span', { 'data-chip': c.group, 'data-kind': c.kind }, c.label));
    const rest = row.chips.slice(maxChips);
    if (rest.length) wrap.append(make('span', { 'data-chips-more': '', title: rest.map((c) => c.label).join(', ') }, `+${rest.length}`));
    return wrap;
  };
  const checkbox = (row: ItemRow<R>): HTMLInputElement => {
    const box = make('input', { type: 'checkbox', 'data-row-select': row.id, 'aria-label': `Select ${row.label}` });
    box.checked = row.selected;
    return box;
  };

  const draw = (): void => {
    if (!alive) return;
    typedTitle = el.querySelector<HTMLInputElement>('input[data-new-title]')?.value ?? typedTitle;
    const active = doc.activeElement;
    const focusKey = active && el.contains(active) ? (['data-row-select', 'data-select-header', 'data-select-all', 'data-command', 'data-new-title'] as const).map((a) => [a, active.getAttribute(a)] as const).find(([, v]) => v !== null) : undefined;
    const kind = model.view.layout.kind;
    const layout = kind === 'table' || kind === 'cards' ? kind : 'list';
    const rows = model.items();
    const selection = model.selection();

    const root = make('section', { class: 'polytag-layout', 'data-layout': layout });
    root.append(make('div', { role: 'status', 'aria-live': 'polite', 'data-live': '' }, selection.liveText));

    const header = make('input', { type: 'checkbox', 'data-select-header': '', 'aria-label': 'Select all shown' });
    header.checked = selection.header === 'all';
    header.indeterminate = selection.header === 'some';
    header.setAttribute('aria-checked', selection.header === 'all' ? 'true' : selection.header === 'some' ? 'mixed' : 'false');
    const bar = make('div', { role: 'toolbar', 'aria-label': 'Selection and item commands', 'data-toolbar': '' });
    bar.append(header);
    for (const cmd of model.commands().filter((c) => (LAYOUT_COMMANDS as readonly string[]).includes(c.id))) {
      if (cmd.id === 'create-item') {
        const input = make('input', { type: 'text', 'data-new-title': '', 'aria-label': 'Title of the new item', placeholder: 'New item title' });
        input.value = typedTitle;
        bar.append(input);
      }
      const label = cmd.id === 'select-all' ? `Select all matching (${rows.length})` : cmd.label;
      const button = make('button', { type: 'button', ...(cmd.id === 'select-all' ? { 'data-select-all': '' } : {}), 'data-command': cmd.id, ...(cmd.destructive ? { 'data-destructive': 'true' } : {}) }, label);
      button.disabled = !cmd.enabled;
      if (!cmd.enabled && cmd.reason) button.title = cmd.reason;
      bar.append(button);
    }
    root.append(bar);

    const messages = make('div', { role: 'alert', 'data-messages': '' });
    for (const m of model.state().messages) messages.append(make('p', { 'data-message': m.kind }, m.fix ? `${m.text} (${m.fix})` : m.text));
    root.append(messages);

    if (rows.length === 0) {
      root.append(make('p', { 'data-empty': '' }, 'Nothing to show here.'));
    } else if (layout === 'table') {
      const table = make('table', { role: 'grid', 'aria-label': 'Items' });
      const head = make('thead');
      const hr = make('tr');
      for (const h of ['', 'Item', 'Tags']) hr.append(make('th', { scope: 'col' }, h));
      head.append(hr);
      const body = make('tbody');
      for (const row of rows) {
        const tr = make('tr', { 'data-id': row.id, ...(row.selected ? { 'aria-selected': 'true' } : {}) });
        const c1 = make('td');
        c1.append(checkbox(row));
        tr.append(c1, make('td', { 'data-title': '' }, row.label));
        const c3 = make('td');
        c3.append(chips(row));
        tr.append(c3);
        body.append(tr);
      }
      table.append(head, body);
      root.append(table);
    } else {
      const list = make('ul', layout === 'cards' ? { 'data-layout-cards': '' } : { 'data-layout-list': '' });
      for (const row of rows) {
        const li = make('li', { 'data-id': row.id, ...(row.selected ? { 'aria-selected': 'true' } : {}) });
        li.append(checkbox(row), make('span', { 'data-title': '' }, row.label), chips(row));
        list.append(li);
      }
      root.append(list);
    }
    el.replaceChildren(root);
    if (focusKey) {
      const [attr, value] = focusKey;
      const again = [...root.querySelectorAll<HTMLElement>(`[${attr}]`)].find((n) => n.getAttribute(attr) === value);
      again?.focus();
    }
  };

  const onClick = (event: Event): void => {
    const target = event.target as Element | null;
    if (!alive || !target) return;
    const box = target.closest('input[data-row-select]');
    if (box) {
      run('select', { ids: [box.getAttribute('data-row-select')], how: 'toggle' });
      return;
    }
    if (target.closest('input[data-select-header]')) {
      const s = model.selection();
      if (s.header === 'all') run('clear-selection');
      else run('select', { ids: model.items().map((r) => r.id), how: 'replace' });
      return;
    }
    const button = target.closest('button[data-command]');
    if (button && !(button as HTMLButtonElement).disabled) {
      const id = button.getAttribute('data-command')!;
      if (id === 'create-item') {
        const input = el.querySelector<HTMLInputElement>('input[data-new-title]');
        const title = (input?.value ?? '').trim();
        typedTitle = '';
        run('create-item', { record: { title: title || 'Untitled' } });
      } else run(id);
    }
  };
  const onKeydown = (event: Event): void => {
    const e = event as KeyboardEvent;
    if (!alive) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      run('select-all');
      return;
    }
    if (e.key === 'Escape') {
      run('clear-selection');
      return;
    }
    const boxes = [...el.querySelectorAll<HTMLInputElement>('input[data-row-select]')];
    const at = boxes.indexOf(e.target as HTMLInputElement);
    if (at < 0) return;
    const to = e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowUp' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? boxes.length - 1 : undefined;
    if (to !== undefined && boxes[Math.max(0, Math.min(boxes.length - 1, to))]) {
      e.preventDefault();
      boxes[Math.max(0, Math.min(boxes.length - 1, to))]!.focus();
    }
  };

  el.addEventListener('click', onClick);
  el.addEventListener('keydown', onKeydown);
  const off = model.subscribe(draw);
  draw();
  return {
    destroy() {
      alive = false;
      off();
      el.removeEventListener('click', onClick);
      el.removeEventListener('keydown', onKeydown);
      el.replaceChildren();
    },
  };
}
