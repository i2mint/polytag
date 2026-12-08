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
 * Styling contract: each row box is wrapped in `label[data-row-box]`; an app sizes it (a 44 px cell) for touch, the
 * package ships no CSS. `[data-reasons]` is the caption of the disabled commands, `[data-confirm]` the question before a
 * delete that reaches items not shown, `[data-list-head]` the select-all box and the count.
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
import { datetimeAttr, formatTime, undatedText, yearsOf } from './timeline.js';
import type { AsyncViewModel, ItemRow } from './model.js';
import { whenDone } from './when-done.js';

export interface RenderLayoutOptions<R extends object = Record<string, unknown>> {
  /** Chips shown on an item before `+N`. Default 3. */
  readonly maxChips?: number;
  /** The record to create from the title typed in the new-item box. Default `{ title }`. */
  readonly newRecord?: (title: string) => Partial<R>;
  /** The calendar layout: `anchor` is a time (ms) in the month or week first shown. Default: the newest dated item, else now. */
  readonly calendar?: { readonly anchor?: number };
  /**
   * The table, list and cards draw this many rows, then a "Show more" button adds as many again
   * (a view of thousands of items stays quick to draw). Selection and "select all matching" act on
   * every item in scope, shown or not, and say how many. Default 500.
   */
  readonly maxRows?: number;
}

export interface LayoutHandle {
  destroy(): void;
}

const plural = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;

/** The commands the layout gives a button; the rest need an argument (a group, a tag, text) a shell supplies. */
export const LAYOUT_COMMANDS = ['select-all', 'clear-selection', 'create-item', 'remove-from-scope', 'delete', 'revert'] as const;
/** The commands of the selection bar, drawn only while something is selected; the others stay on the toolbar. */
const SELECTION_COMMANDS: ReadonlySet<string> = new Set(['clear-selection', 'remove-from-scope', 'delete']);

/** Rows drawn by the table, list and cards before "Show more". */
const DEFAULT_MAX_ROWS = 500;

const mounted = new WeakMap<Element, LayoutHandle>();

/** Stop and empty a layout drawn into `el`, if there is one (a shell does this before taking the element). */
export function releaseLayout(el: Element): void {
  mounted.get(el)?.destroy();
}
let instances = 0;

const isTextTarget = (t: EventTarget | null): boolean => {
  const n = t as HTMLElement | null;
  if (!n || typeof n.tagName !== 'string') return false;
  const tag = n.tagName.toLowerCase();
  return tag === 'textarea' || n.isContentEditable === true || (tag === 'input' && !['checkbox', 'radio', 'button'].includes((n as HTMLInputElement).type));
};

// ---- the calendar's dates: UTC, weeks start on Monday, so the same data reads the same everywhere
const DAY_MS = 86_400_000;
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WEEKDAY_FULL = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
/** Furthest a `Date` can reach, kept clear of by the navigation. */
const NAV_LIMIT = 8e15;
const utcDate = (y: number, m: number, d: number): number => {
  const date = new Date(0);
  date.setUTCFullYear(y, m, d);
  date.setUTCHours(0, 0, 0, 0);
  return date.getTime();
};
const dayStart = (ms: number): number => Math.floor(ms / DAY_MS) * DAY_MS;
const mondayOf = (ms: number): number => dayStart(ms) - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS;
const dayKey = (ms: number): string => new Date(ms).toISOString().slice(0, -14); // `T00:00:00.000Z` off: right for extended (BCE, > 9999) years too
const yearText = (y: number): string => (y < 1 ? `${1 - y} BCE` : String(y));

/** The month or week (inclusive ends, in ms) that holds `ms`. */
interface CalendarPeriod {
  readonly range: 'month' | 'week';
  readonly start: number;
  readonly end: number;
}
function periodOf(range: 'month' | 'week', ms: number): CalendarPeriod {
  if (range === 'week') {
    const start = mondayOf(ms);
    return { range, start, end: start + 7 * DAY_MS - 1 };
  }
  const d = new Date(ms);
  const [y, m] = [d.getUTCFullYear(), d.getUTCMonth()];
  return { range, start: utcDate(y, m, 1), end: utcDate(y, m + 1, 1) - 1 };
}
function periodTitle(p: CalendarPeriod): string {
  const d = new Date(p.start);
  if (p.range === 'month') return `${MONTH_NAMES[d.getUTCMonth()]} ${yearText(d.getUTCFullYear())}`;
  return `Week of ${d.getUTCDate()} ${MONTH_NAMES[d.getUTCMonth()]} ${yearText(d.getUTCFullYear())}`;
}

/** Draw the layout of `model` into `el`. */
export function renderLayout<R extends object>(el: Element, model: AsyncViewModel<R>, options: RenderLayoutOptions<R> = {}): LayoutHandle {
  mounted.get(el)?.destroy();
  const doc = el.ownerDocument;
  const maxChips = options.maxChips ?? 3;
  const pageRows = Number.isFinite(options.maxRows ?? DEFAULT_MAX_ROWS) ? Math.max(1, Math.floor(options.maxRows ?? DEFAULT_MAX_ROWS)) : options.maxRows === Infinity ? Infinity : DEFAULT_MAX_ROWS;
  let shownRows = pageRows; // grown by "Show more", for the table, list and cards
  let capSig = ''; // what the grown cap was grown for: another scope, filter or layout starts again
  const newRecord = options.newRecord ?? ((title: string) => ({ title }) as unknown as Partial<R>);
  let alive = true;
  const instance = ++instances;
  const closedYears = new Set<string>();
  let typedTitle = '';
  // the calendar: where it is looking (set by the options, then by the previous / next buttons)
  let calAnchor: number | undefined = options.calendar?.anchor;
  let calPeriod: CalendarPeriod | undefined;
  const calendarPeriod = (range: 'month' | 'week', newestFirst: readonly { start: number }[]): CalendarPeriod => {
    // the newest item not after now (a far-future sentinel does not take the calendar), else the nearest to now
    const now = Date.now();
    const at = calAnchor ?? (newestFirst.find((e) => e.start <= now) ?? newestFirst.at(-1))?.start ?? now;
    const period = periodOf(range, Number.isFinite(at) && Math.abs(at) < NAV_LIMIT ? at : now);
    if (calAnchor === undefined && newestFirst.length) calAnchor = period.start; // locked: a filter or a new item does not move it under the user
    return period;
  };

  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (text !== undefined) node.textContent = text;
    return node;
  };

  // the parts that persist
  const root = make('section', { class: 'polytag-layout' });
  const live = make('div', { role: 'status', 'aria-live': 'polite', 'data-live': '' });
  // the calendar's period, announced when it changes (its own region: the other carries the selection)
  const periodLive = make('div', { role: 'status', 'aria-live': 'polite', 'data-calendar-live': '', style: 'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)' });
  const bar = make('div', { role: 'group', 'aria-label': 'Selection and item commands', 'data-toolbar': '' });
  const header = make('input', { type: 'checkbox', 'data-select-header': '', 'aria-label': 'Select all items in scope' });
  const titleInput = make('input', { type: 'text', 'data-new-title': '', 'aria-label': 'Title of the new item', placeholder: 'New item title' });
  const buttons = make('span', { 'data-commands': '' });
  // what acts on the selection only, shown only while something is selected, in the toolbar row in place of the
  // new-item box (i2mint/polytag#63): selection replaces the bar's creating part, so the rows below do not move
  const selectionBar = make('div', { role: 'group', 'aria-label': 'Selected items', 'data-selection-bar': '' });
  selectionBar.hidden = true;
  const messagesEl = make('div', { role: 'alert', 'data-messages': '' });
  const content = make('div', { 'data-content': '' });
  // the count line: the select-all box and how many items there are (or are selected), apart from the create row
  const countEl = make('span', { 'data-count': '' });
  const listHead = make('div', { 'data-list-head': '' });
  // the box and the count are one label: the whole line is the touch target
  const headLabel = make('label', { 'data-row-box': '', 'data-head-label': '' });
  headLabel.append(header, countEl);
  listHead.append(headLabel);
  // why the disabled commands are disabled, as text a tap can read (a `title` shows on hover only; i2mint/polytag#78)
  const reasonsEl = make('p', { 'data-reasons': '' });
  // the question put before a delete that reaches items the person cannot see (i2mint/polytag#77)
  const confirmEl = make('div', { role: 'alertdialog', 'aria-labelledby': `polytag-confirm-${instance}`, 'data-confirm': '' });
  confirmEl.hidden = true;
  let confirming: string | undefined;
  bar.append(selectionBar, titleInput, buttons);
  root.append(live, periodLive, bar, reasonsEl, confirmEl, messagesEl, listHead, content);

  const chips = (row: ItemRow<R>): HTMLElement => {
    const wrap = make('span', { 'data-chips': '' });
    for (const c of row.chips.slice(0, maxChips)) wrap.append(make('span', { 'data-chip': c.group, 'data-kind': c.kind }, c.label));
    const rest = row.chips.slice(maxChips);
    if (rest.length) wrap.append(make('span', { 'data-chips-more': '', title: rest.map((c) => c.label).join(', ') }, `+${rest.length}`));
    return wrap;
  };
  // the box sits in a label that carries the touch target (a 44 px cell, sized by the app's CSS on `[data-row-box]`):
  // a press anywhere in the cell toggles it, and the click reaches the input like a press on the box itself (i2mint/polytag#78)
  const checkbox = (row: ItemRow<R>): HTMLLabelElement => {
    const box = make('input', { type: 'checkbox', 'data-row-select': row.id, 'aria-label': `Select ${row.label}`, tabindex: '-1' });
    box.checked = row.selected;
    const cell = make('label', { 'data-row-box': '' });
    cell.append(box);
    return cell;
  };
  const inputOf = (cell: HTMLLabelElement): HTMLInputElement => cell.querySelector('input')!;
  // a checkbox inside a collapsed year cannot take focus: leave it out of the keys and the tab stop
  const boxes = (): HTMLInputElement[] => [...content.querySelectorAll<HTMLInputElement>('input[data-row-select]')].filter((b) => !b.closest('details:not([open])'));

  /** The "Showing N of M" line and the button that draws more, when rows are held back. */
  const moreOf = (total: number): HTMLElement[] => {
    if (total <= shownRows) return [];
    const more = make('button', { type: 'button', 'data-show-more': '' }, `Show ${Math.min(pageRows, total - shownRows)} more`);
    return [make('p', { 'data-rows-shown': '', role: 'status' }, `Showing ${shownRows} of ${total}`), more];
  };

  const enabled = (id: string): boolean => model.commands().some((c) => c.id === id && c.enabled);

  let structure = '';
  let messageSig = '';
  let commandSig = '';

  const syncTabStop = (preferred?: Element | null): void => {
    const all = boxes();
    const stop = (preferred && all.includes(preferred as HTMLInputElement) ? (preferred as HTMLInputElement) : undefined) ?? all.find((b) => b.tabIndex === 0) ?? all[0];
    for (const b of all) b.tabIndex = b === stop ? 0 : -1;
  };

  let confirmText = '';
  const closeConfirm = (focusBack = false): void => {
    const was = confirming;
    const hadFocus = confirmEl.contains(doc.activeElement);
    confirming = undefined;
    confirmEl.hidden = true;
    confirmEl.replaceChildren();
    selectionBar.inert = false;
    // the focus never falls to the page: back to the command, else to the rows
    if ((focusBack || hadFocus) && was) (selectionBar.querySelector<HTMLElement>(`[data-command="${was}"]:not([disabled])`) ?? boxes()[0] ?? header).focus();
  };
  const askConfirm = (cmd: { id: string; confirm?: string; confirmLabel?: string; label: string }): void => {
    const fresh = confirming !== cmd.id;
    confirming = cmd.id;
    confirmText = cmd.confirm ?? '';
    const ok = make('button', { type: 'button', 'data-confirm-yes': cmd.id, 'data-destructive': 'true' }, cmd.confirmLabel ?? cmd.label);
    const no = make('button', { type: 'button', 'data-confirm-no': '' }, 'Cancel');
    const text = make('span', { 'data-confirm-text': '', id: `polytag-confirm-${instance}` }, cmd.confirm);
    const hadFocus = confirmEl.contains(doc.activeElement);
    confirmEl.replaceChildren(text, ok, no);
    confirmEl.hidden = false;
    selectionBar.inert = true; // one question at a time: the bar's own Delete waits for the answer
    if (fresh || hadFocus) no.focus(); // the safe answer holds the focus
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
    const layout = kind === 'table' || kind === 'cards' || kind === 'board' || kind === 'triage' || kind === 'timeline' || kind === 'calendar' ? kind : 'list';
    root.setAttribute('data-layout', layout);
    const st = model.state();
    const sigNow = `${layout}|${JSON.stringify(st.scope)}|${st.filterText}`;
    if (sigNow !== capSig) {
      capSig = sigNow;
      shownRows = pageRows;
    }
    bar.hidden = listHead.hidden = reasonsEl.hidden = layout === 'triage'; // one item at a time: no select-all, no new-item box (Undo is on the card)
    const selecting = layout !== 'triage' && selection.count > 0;
    selectionBar.hidden = !selecting;
    titleInput.hidden = selecting; // its text stays, and comes back with it

    // live region: text only when it changes
    const triageNow = layout === 'triage' ? model.triage() : undefined;
    const liveText = triageNow ? (triageNow.problem ? `Cannot triage: ${triageNow.problem}` : triageNow.current ? `${triageNow.current.label}. ${triageNow.done} done, ${triageNow.remaining} left` : 'All filed. Nothing left to triage.') : selection.liveText;
    if (live.textContent !== liveText) live.textContent = liveText;
    const countText = selection.count === 0 ? plural(rows.length, 'item') : selection.hiddenSelectedCount > 0 ? `${selection.count} selected, ${selection.hiddenSelectedCount} not shown` : `${selection.count} of ${rows.length} selected`;
    if (countEl.textContent !== countText) countEl.textContent = countText;
    header.checked = selection.header === 'all';
    header.indeterminate = selection.header === 'some';

    // command buttons, rebuilt only when what they say or allow changes (the title box persists)
    const commands = layout === 'triage' ? [] : model.commands().filter((c) => (LAYOUT_COMMANDS as readonly string[]).includes(c.id)); // triage keeps its commands on the card
    const scopeNow = model.state().scope;
    const editableScope = scopeNow.kind === 'group' && !model.groups().find((g) => g.id === scopeNow.group)?.smart;
    // "Select all matching" is a second select-all beside the header box: only when the list holds more than it draws
    const drawn = layout === 'table' || layout === 'list' || layout === 'cards' ? Math.min(rows.length, shownRows) : rows.length;
    const paged = rows.length > drawn;
    const sig = JSON.stringify([commands.map((c) => [c.id, c.label, c.enabled, c.reason ?? '', c.confirm ?? '']), rows.length, editableScope, paged, selecting]);
    const focused = doc.activeElement;
    const focusedCommand = focused && (buttons.contains(focused) || selectionBar.contains(focused) || listHead.contains(focused)) ? focused.getAttribute('data-command') : null;
    if (sig !== commandSig) {
      commandSig = sig;
      const made = commands.filter((c) => c.id !== 'select-all' || paged).map((cmd) => {
          const label = cmd.id === 'select-all' ? `Select all matching (${rows.length})` : cmd.label;
          const b = make('button', { type: 'button', ...(cmd.id === 'select-all' ? { 'data-select-all': '' } : {}), 'data-command': cmd.id, ...(cmd.destructive ? { 'data-destructive': 'true' } : {}) }, label);
          b.disabled = !cmd.enabled;
          if (!cmd.enabled && cmd.reason) b.title = cmd.reason;
          return b;
        });
      // "Select all matching" sits with the select-all box and the count, not in the create row
      listHead.querySelector('[data-select-all]')?.remove();
      const selectAll = made.find((b) => b.getAttribute('data-command') === 'select-all');
      if (selectAll) listHead.append(selectAll);
      buttons.replaceChildren(...made.filter((b) => !SELECTION_COMMANDS.has(b.getAttribute('data-command')!) && b !== selectAll));
      // Remove from the group only inside a group edited by hand: elsewhere it can never apply, and a bar of what acts on the selection does not list it
      selectionBar.replaceChildren(...made.filter((b) => SELECTION_COMMANDS.has(b.getAttribute('data-command')!) && (editableScope || b.getAttribute('data-command') !== 'remove-from-scope')));
      // the same reasons as text, for the buttons that show: a disabled one cannot be tapped to find out why
      const shownIds = new Set([...buttons.children, ...(selecting ? selectionBar.children : [])].map((b) => b.getAttribute('data-command')));
      reasonsEl.textContent = commands.filter((c) => !c.enabled && c.reason && shownIds.has(c.id) && !(selecting && c.id === 'create-item')).map((c) => `${c.id === 'revert' ? 'Undo' : c.label}: ${c.reason}`).join('. ');
      // a confirm that no longer applies (the selection changed under it) goes away
    }
    if (confirming) {
      const now = model.commands().find((c) => c.id === confirming);
      if (!now?.confirm) closeConfirm();
      else if (now.confirm !== confirmText) askConfirm(now); // the question changed under the dialog: show the new one
    }

    const create = buttons.querySelector<HTMLElement>('[data-command="create-item"]');
    if (create) create.hidden = selecting;

    // messages: rebuilt (and so re-announced) only when they differ
    const ms = model.state().messages;
    const msig = JSON.stringify(ms.map((m) => [m.kind, m.text, m.fix ?? '']));
    if (msig !== messageSig) {
      messageSig = msig;
      messagesEl.replaceChildren(...ms.map((m) => make('p', { 'data-message': m.kind }, m.fix ? `${m.text} (${m.fix})` : m.text)));
    }

    // rows: rebuilt only when the items, their chips, the layout or the order change
    const tri = layout === 'triage' ? model.triage() : undefined;
    const tl = layout === 'timeline' || layout === 'calendar' ? model.timeline() : undefined;
    const cal = layout === 'calendar' && tl ? calendarPeriod(model.view.layout.kind === 'calendar' ? model.view.layout.range : 'month', tl.entries) : undefined;
    const dateKey = tl ? `${cal ? `${cal.start}:${cal.range}|` : ''}${tl.entries.map((e) => `${e.id}:${e.start}:${e.end}:${e.precision}:${e.approximate}:${e.relativeTo ?? ''}`).join(',')}|${tl.undated.map((u) => `${u.id}:${u.reason}`).join(',')}` : '';
    // the row the user is on stays drawn when a sort or a new item would push it past the cap
    const onRow = doc.activeElement && content.contains(doc.activeElement) ? doc.activeElement.getAttribute('data-row-select') : null;
    if (onRow !== null && (layout === 'table' || layout === 'list' || layout === 'cards')) {
      const at = rows.findIndex((r) => r.id === onRow);
      if (at >= shownRows) shownRows = Math.min(rows.length, at + 1);
    }
    const key = `${layout}|${layout === 'table' || layout === 'list' || layout === 'cards' ? shownRows : ''}|${dateKey}|${tri ? `${tri.problem ?? ''}|${tri.current?.id ?? ''}\u0000${tri.current?.label ?? ''}|${tri.remaining}|${tri.done}|${model.commands().find((c) => c.id === 'revert')?.enabled}` : ''}|${model.groups().map((g) => `${g.id}:${g.family ?? ''}:${g.label ?? ''}`).join(',')}|${model.itemsKey()}`; // the items, their labels and chips, without walking every row (i2mint/polytag#3)
    const active = doc.activeElement;
    const focusAttr = active && content.contains(active) ? (['data-triage-assign', 'data-triage-skip', 'data-move-to', 'data-calendar-prev', 'data-calendar-next'] as const).map((a) => [a, active.getAttribute(a)] as const).find(([, v]) => v !== null) : undefined;
    const focusId = active && content.contains(active) ? active.getAttribute('data-row-select') : null;
    const focusIndex = focusId === null ? -1 : boxes().findIndex((b) => b === active);
    // a card drawn twice (a board in `duplicate` mode): which copy had the focus
    const focusCopy = focusId === null ? 0 : boxes().filter((b) => b.getAttribute('data-row-select') === focusId).indexOf(active as HTMLInputElement);
    if (key !== structure) {
      structure = key;
      if (tri) {
        if (tri.problem) content.replaceChildren(make('p', { 'data-problem': '', role: 'alert', tabindex: '-1' }, `Cannot triage: ${tri.problem}`));
        else if (!tri.current) content.replaceChildren(make('p', { 'data-empty': '', tabindex: '-1' }, 'All filed. Nothing left to triage.'));
        else {
          const card = make('article', { 'data-triage-current': '', 'data-id': tri.current.id, tabindex: '-1' });
          card.append(make('h3', { 'data-title': '' }, tri.current.label));
          const tags = make('div', { role: 'group', 'aria-label': 'File under' });
          model.groups().filter((g) => !g.smart).forEach((g, i) => tags.append(make('button', { type: 'button', 'data-triage-assign': g.id, ...(i < 9 ? { 'aria-keyshortcuts': String(i + 1) } : {}) }, i < 9 ? `${i + 1} ${g.label ?? g.id}` : (g.label ?? g.id))));
          const assignCmd = model.commands().find((c) => c.id === 'triage-assign')!;
          if (!assignCmd.enabled) for (const b of tags.querySelectorAll('button')) b.disabled = true;
          const skipCmd = model.commands().find((c) => c.id === 'triage-skip')!;
          const skip = make('button', { type: 'button', 'data-triage-skip': '', 'aria-keyshortcuts': 's ArrowRight' }, 'Skip (s)');
          skip.disabled = !skipCmd.enabled;
          if (!skipCmd.enabled && skipCmd.reason) skip.title = skipCmd.reason;
          const revertCmd = model.commands().find((c) => c.id === 'revert')!;
          const undo = make('button', { type: 'button', 'data-command': 'revert', 'aria-keyshortcuts': 'Control+Z Meta+Z' }, 'Undo');
          undo.disabled = !revertCmd.enabled;
          if (!revertCmd.enabled && revertCmd.reason) undo.title = revertCmd.reason;
          const whys = [assignCmd.enabled ? '' : assignCmd.reason ? `File: ${assignCmd.reason}` : '', skipCmd.enabled ? '' : skipCmd.reason ? `Skip: ${skipCmd.reason}` : '', revertCmd.enabled ? '' : revertCmd.reason ? `Undo: ${revertCmd.reason}` : ''].filter(Boolean);
          card.append(tags, skip, undo, ...(whys.length ? [make('small', { 'data-reasons': '' }, whys.join('. '))] : []), make('p', { 'data-triage-progress': '' }, `${tri.done} done, ${tri.remaining} left`));
          content.replaceChildren(card);
        }
      } else if (rows.length === 0) {
        content.replaceChildren(make('p', { 'data-empty': '' }, 'Nothing to show here.'));
      } else if (tl && cal) {
        calPeriod = cal;
        const titleText = periodTitle(cal);
        if (periodLive.textContent !== titleText) periodLive.textContent = titleText;
        const titles = new Map(rows.map((r) => [r.id, r.label] as const));
        let counter = 0;
        // an item in a day's cell needs no date; one the grid does not place says its own
        const entryItem = (row: ItemRow<R>, when: (typeof tl.entries)[number] | undefined, options: { showTime?: boolean; reason?: string; describedBy?: string } = {}): HTMLElement => {
          const { showTime = false, reason, describedBy } = options;
          const item = make('li', { 'data-id': row.id, ...(when?.approximate ? { 'data-approximate': 'true' } : {}) });
          const cell = checkbox(row);
          const box = inputOf(cell);
          item.append(cell);
          if (describedBy) box.setAttribute('aria-describedby', describedBy);
          if (when && showTime) {
            const dt = datetimeAttr(when);
            const time = make('time', { ...(dt ? { datetime: dt } : {}), id: `polytag-cal-${instance}-${counter++}` }, formatTime(when, (id) => titles.get(id)));
            box.setAttribute('aria-describedby', time.id);
            item.append(time);
          }
          if (when?.approximate) item.append(make('span', { 'data-approx-marker': '', 'aria-hidden': 'true', title: 'approximate time' }, '≈'));
          item.append(make('span', { 'data-title': '' }, row.label), chips(row));
          if (reason) item.append(make('span', { 'data-undated-reason': '' }, ` (${reason})`));
          return item;
        };
        const gridStart = mondayOf(cal.start);
        const gridEnd = mondayOf(cal.end) + 7 * DAY_MS; // exclusive
        const inCell = new Map<string, (typeof tl.entries)[number][]>();
        const coarse: (typeof tl.entries)[number][] = [];
        const elsewhere: (typeof tl.entries)[number][] = [];
        for (const entry of tl.entries) {
          if (entry.relativeTo !== undefined) elsewhere.push(entry); // placed against another item: its day is not known
          else if (entry.precision === 'year' || entry.precision === 'month') (entry.start <= cal.end && entry.end >= cal.start ? coarse : elsewhere).push(entry);
          else if (entry.start >= gridStart && entry.start < gridEnd) {
            const k = dayKey(entry.start);
            const list = inCell.get(k);
            if (list) list.push(entry);
            else inCell.set(k, [entry]);
          } else elsewhere.push(entry);
        }
        const wrap = make('div', { 'data-layout-calendar': '', 'data-range': cal.range });
        const nav = make('div', { 'data-calendar-nav': '' });
        nav.append(
          make('button', { type: 'button', 'data-calendar-prev': '', 'aria-label': `Previous ${cal.range}` }, '‹'),
          make('h3', { 'data-calendar-title': '' }, titleText),
          make('button', { type: 'button', 'data-calendar-next': '', 'aria-label': `Next ${cal.range}` }, '›'),
        );
        wrap.append(nav);
        if (coarse.length) {
          const strip = make('section', { 'data-calendar-coarse': '', 'aria-label': `Known to the ${cal.range}, not the day` });
          const ul = make('ul');
          for (const e of coarse) ul.append(entryItem(e.row, e, { showTime: true }));
          strip.append(ul);
          wrap.append(strip);
        }
        const table = make('table', { 'data-calendar-grid': '', 'aria-label': titleText });
        const head = make('tr');
        for (const w of WEEKDAY_NAMES) head.append(make('th', { scope: 'col', 'data-calendar-weekday': '' }, w));
        const thead = make('thead');
        thead.append(head);
        table.append(thead);
        const body = make('tbody');
        const shownMonth = new Date(cal.start).getUTCMonth();
        for (let weekAt = gridStart; weekAt < gridEnd; weekAt += 7 * DAY_MS) {
          const tr = make('tr');
          for (let d = 0; d < 7; d++) {
            const at = weekAt + d * DAY_MS;
            const date = new Date(at);
            const td = make('td', { 'data-date': dayKey(at), ...(cal.range === 'month' && date.getUTCMonth() !== shownMonth ? { 'data-outside': 'true' } : {}) });
            const labelId = `polytag-cal-${instance}-day-${dayKey(at)}`;
            td.append(make('span', { 'data-day': '', 'aria-hidden': 'true' }, String(date.getUTCDate())), make('span', { id: labelId, 'data-day-label': '', style: 'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)' }, `${WEEKDAY_FULL[d]} ${date.getUTCDate()} ${MONTH_NAMES[date.getUTCMonth()]} ${yearText(date.getUTCFullYear())}`));
            const here = (inCell.get(dayKey(at)) ?? []).sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
            if (here.length) {
              const ul = make('ul');
              for (const e of here) ul.append(entryItem(e.row, e, { describedBy: labelId }));
              td.append(ul);
            }
            tr.append(td);
          }
          body.append(tr);
        }
        table.append(body);
        wrap.append(table);
        if (elsewhere.length) {
          const section = make('section', { 'data-calendar-elsewhere': '' });
          section.append(make('h3', {}, `Other dates (${elsewhere.length})`));
          const ul = make('ul');
          for (const e of elsewhere) ul.append(entryItem(e.row, e, { showTime: true }));
          section.append(ul);
          wrap.append(section);
        }
        if (tl.undated.length) {
          const section = make('section', { 'data-bucket': 'undated' });
          section.append(make('h3', {}, `Undated (${tl.undated.length})`));
          const ul = make('ul');
          for (const u of tl.undated) ul.append(entryItem(u.row, undefined, { reason: undatedText(u.reason) }));
          section.append(ul);
          wrap.append(section);
        }
        content.replaceChildren(wrap);
      } else if (tl) {
        const labels = new Map(rows.map((r) => [r.id, r.label] as const));
        let counter = 0;
        const li = (row: ItemRow<R>, when?: (typeof tl.entries)[number], reason?: string): HTMLElement => {
          const item = make('li', { 'data-id': row.id, ...(when?.approximate ? { 'data-approximate': 'true' } : {}) });
          const cell = checkbox(row);
          const box = inputOf(cell);
          item.append(cell);
          if (when) {
            const dt = datetimeAttr(when);
            const time = make('time', { ...(dt ? { datetime: dt } : {}), id: `polytag-time-${instance}-${counter++}` }, formatTime(when, (id) => labels.get(id)));
            box.setAttribute('aria-describedby', time.id);
            item.append(time);
            if (when.approximate) item.append(make('span', { 'data-approx-marker': '', 'aria-hidden': 'true', title: 'approximate time' }, '≈'));
          }
          item.append(make('span', { 'data-title': '' }, row.label), chips(row));
          if (reason) item.append(make('span', { 'data-undated-reason': '' }, ` (${reason})`));
          return item;
        };
        const wrap = make('div', { 'data-layout-timeline': '' });
        const placed = make('div', { 'data-timeline': 'placed' });
        for (const group of yearsOf(tl.entries)) {
          const details = make('details', { 'data-year': group.key, 'data-year-label': group.label });
          if (!closedYears.has(group.key)) details.setAttribute('open', '');
          details.append(make('summary', {}, `${group.label} (${group.entries.length})`));
          const ol = make('ol');
          for (const entry of group.entries) ol.append(li(entry.row, entry));
          details.append(ol);
          placed.append(details);
        }
        wrap.append(placed);
        if (tl.undated.length) {
          const section = make('section', { 'data-bucket': 'undated' });
          section.append(make('h3', {}, `Undated (${tl.undated.length})`));
          const ol = make('ol');
          for (const u of tl.undated) ol.append(li(u.row, undefined, undatedText(u.reason)));
          section.append(ol);
          wrap.append(section);
        }
        content.replaceChildren(wrap);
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
        for (const row of rows.slice(0, shownRows)) {
          const tr = make('tr', { 'data-id': row.id });
          const c1 = make('td');
          c1.append(checkbox(row));
          const c3 = make('td');
          c3.append(chips(row));
          tr.append(c1, make('td', { 'data-title': '' }, row.label), c3);
          body.append(tr);
        }
        table.append(head, body);
        content.replaceChildren(table, ...moreOf(rows.length));
      } else {
        const list = make('ul', layout === 'cards' ? { 'data-layout-cards': '' } : { 'data-layout-list': '' });
        for (const row of rows.slice(0, shownRows)) {
          const li = make('li', { 'data-id': row.id });
          li.append(checkbox(row), make('span', { 'data-title': '' }, row.label), chips(row));
          list.append(li);
        }
        content.replaceChildren(list, ...moreOf(rows.length));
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
    for (const d of content.querySelectorAll<HTMLDetailsElement>('details[data-year]')) {
      const total = d.querySelectorAll('li[data-id]').length;
      const picked = d.querySelectorAll('input[data-row-select]:checked').length;
      const summary = d.querySelector('summary');
      const text = `${d.getAttribute('data-year-label') ?? d.getAttribute('data-year')} (${total}${picked ? `, ${picked} selected` : ''})`;
      if (summary && summary.textContent !== text) summary.textContent = text;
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
      const again = [...listHead.parentElement!.querySelectorAll<HTMLButtonElement>('button[data-command]')].find((b) => b.getAttribute('data-command') === focusedCommand && !b.closest('[hidden]'));
      if (again && !again.disabled) again.focus();
      // the button went (or its bar did, with the selection): the focus goes to the items, never to the page
      else if (doc.activeElement === doc.body || !el.contains(doc.activeElement) || doc.activeElement?.closest('[hidden]')) (boxes()[0] ?? header).focus();
    }
  };

  let creating = false; // a create-item write is in flight
  const onClick = (event: Event): void => {
    const target = event.target as Element | null;
    if (!alive || !target || typeof target.closest !== 'function') return;
    const step = target.closest('button[data-calendar-prev], button[data-calendar-next]');
    if (step && calPeriod) {
      const dir = step.hasAttribute('data-calendar-next') ? 1 : -1;
      const next = calPeriod.range === 'week' ? calPeriod.start + dir * 7 * DAY_MS : (() => {
        const d = new Date(calPeriod.start);
        return utcDate(d.getUTCFullYear(), d.getUTCMonth() + dir, 1);
      })();
      if (Math.abs(next) < NAV_LIMIT) {
        calAnchor = next;
        draw();
        // the buttons were replaced with the page: keep the focus where the user pressed
        content.querySelector<HTMLElement>(dir > 0 ? '[data-calendar-next]' : '[data-calendar-prev]')?.focus();
      }
      return;
    }
    if (target.closest('button[data-show-more]')) {
      const before = boxes().length;
      shownRows += pageRows;
      draw();
      const first = boxes()[before] ?? boxes().at(-1); // the first row that was held back
      syncTabStop(first);
      first?.focus();
      return;
    }
    const box = target.closest('input[data-row-select]');
    if (box) {
      model.dispatch('select', { ids: [box.getAttribute('data-row-select')], how: 'toggle' });
      return;
    }
    if (target.closest('input[data-select-header]')) {
      const shown = model.items();
      // act on every item in scope (drawn or held back by the row cap): a selection the filter hides is left alone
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
    if (target.closest('button[data-confirm-no]')) {
      closeConfirm(true);
      return;
    }
    const yes = target.closest('button[data-confirm-yes]');
    if (yes) {
      const id = yes.getAttribute('data-confirm-yes')!;
      closeConfirm();
      model.dispatch(id, { confirmed: confirmText });
      return;
    }
    const button = target.closest('button[data-command]');
    if (button && !(button as HTMLButtonElement).disabled) {
      const id = button.getAttribute('data-command')!;
      if (id === 'create-item') {
        if (creating) return; // one press, one item, even while the write is in flight
        const sent = titleInput.value;
        const title = sent.trim();
        creating = true;
        button.setAttribute('aria-busy', 'true');
        whenDone(model.dispatch('create-item', { record: newRecord(title || 'Untitled') }), (result) => {
          creating = false;
          button.removeAttribute('aria-busy');
          // clear only what was sent: text typed while the write was in flight stays
          if (result.ok && titleInput.value === sent) {
            typedTitle = '';
            titleInput.value = '';
          }
        });
      } else {
        const cmd = model.commands().find((c) => c.id === id);
        if (cmd?.confirm) askConfirm(cmd);
        else model.dispatch(id);
      }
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
    if (e.key === 'Escape' && confirming) {
      closeConfirm(true);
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
  const onToggle = (): void => syncTabStop(null);
  el.addEventListener('toggle', onToggle, true);
  const off = model.subscribe(draw);
  const handle: LayoutHandle = {
    destroy() {
      if (!alive) return;
      alive = false;
      off();
      el.removeEventListener('click', onClick);
      el.removeEventListener('keydown', onKeydown);
      el.removeEventListener('toggle', onToggle, true);
      el.replaceChildren();
      if (mounted.get(el) === handle) mounted.delete(el);
    },
  };
  mounted.set(el, handle);
  return handle;
}
