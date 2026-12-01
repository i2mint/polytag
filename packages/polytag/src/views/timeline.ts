/**
 * The timeline view's model (i2mint/polytag#31): dated items placed on a time axis, some with
 * only an approximate time, ready to draw. Pure data in, pure data out; the DOM renderer is
 * `renderTimeline` (./timeline-dom.ts).
 *
 * A time is an **interval with a precision**: `2019` is the whole year, `2019-05` the month,
 * `2019-05-03` the day, an ISO date-time an instant. Words mark it approximate (`around 2019`,
 * `c. 2019`, `~2019`). `after <id>` / `before <id>` place an item next to another one; they are
 * always approximate. What cannot be placed (no time, an unreadable one, a reference to nothing
 * or around a cycle) goes to `undated`, with the reason, never dropped.
 *
 * Dates are read and written in UTC, so the same data reads the same everywhere.
 *
 * Tag-agnostic: lanes come from a caller function (`laneOf`), not from a group space.
 */

/** How exactly a time is known. */
export type TimePrecision = 'year' | 'month' | 'day' | 'instant';

/** A time read from text, a `Date` or a number of milliseconds. */
export type ParsedTime =
  | { readonly kind: 'interval'; readonly start: number; readonly end: number; readonly precision: TimePrecision; readonly approximate: boolean }
  | { readonly kind: 'after' | 'before'; readonly ref: string; readonly approximate: true };

const APPROX = /^(?:around|circa|about|approximately|approx\.?|ca\.|c\.|~)\s*/i;
const RELATIVE = /^(after|before)\s+(\S.*)$/i;
const YEAR = /^(\d{4})$/;
const MONTH = /^(\d{4})-(\d{2})$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i;

const utc = (y: number, m: number, d: number): number => {
  const date = new Date(0);
  date.setUTCFullYear(y, m, d);
  date.setUTCHours(0, 0, 0, 0);
  return date.getTime();
};
const DAY_MS = 86_400_000;

/** Read a time. `undefined` when it cannot be read or names an impossible date. */
export function parseTime(value: unknown): ParsedTime | undefined {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? { kind: 'interval', start: value.getTime(), end: value.getTime(), precision: 'instant', approximate: false } : undefined;
  if (typeof value === 'number') return Number.isFinite(value) ? { kind: 'interval', start: value, end: value, precision: 'instant', approximate: false } : undefined;
  if (typeof value !== 'string') return undefined;
  let text = value.trim();
  const rel = RELATIVE.exec(text);
  if (rel) return { kind: rel[1]!.toLowerCase() as 'after' | 'before', ref: rel[2]!.trim(), approximate: true };
  const approximate = APPROX.test(text);
  text = text.replace(APPROX, '').trim();
  const make = (start: number, end: number, precision: TimePrecision): ParsedTime => ({ kind: 'interval', start, end, precision, approximate });
  let m: RegExpExecArray | null;
  if ((m = YEAR.exec(text))) {
    const y = Number(m[1]);
    return make(utc(y, 0, 1), utc(y + 1, 0, 1) - 1, 'year');
  }
  if ((m = MONTH.exec(text))) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    if (mo < 1 || mo > 12) return undefined;
    return make(utc(y, mo - 1, 1), utc(y, mo, 1) - 1, 'month');
  }
  if ((m = DAY.exec(text))) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const start = utc(y, mo - 1, d);
    const back = new Date(start);
    if (mo < 1 || mo > 12 || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return undefined;
    return make(start, start + DAY_MS - 1, 'day');
  }
  if (INSTANT.test(text)) {
    const iso = text.replace(' ', 'T');
    const t = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}Z`);
    return Number.isFinite(t) ? make(t, t, 'instant') : undefined;
  }
  return undefined;
}

/** Why an item is not on the axis. */
export type UndatedReason = 'missing' | 'unparseable' | 'unresolved-reference';

export interface TimelineEntry<T = Record<string, unknown>> {
  readonly id: string;
  readonly item: T;
  /** Milliseconds since the epoch (UTC): the start of the interval. */
  readonly start: number;
  /** The end of the interval (the start's own end unless an end field says otherwise). */
  readonly end: number;
  readonly precision: TimePrecision;
  /** The precision of the end, when the item has an end field (a span). */
  readonly endPrecision?: TimePrecision;
  /** Whether the item has an end time of its own (a span, not a point or a period). */
  readonly span: boolean;
  readonly approximate: boolean;
  /** The item this one was placed against (`after` / `before`). */
  readonly relativeTo?: string;
  /** How it was placed against `relativeTo`. */
  readonly relation?: 'after' | 'before';
}

export interface UndatedEntry<T = Record<string, unknown>> {
  readonly id: string;
  readonly item: T;
  readonly reason: UndatedReason;
}

export interface TimelineModelOptions<T> {
  /** The field holding the start time. */
  readonly startField: string;
  /** The field holding the end time, for spans. */
  readonly endField?: string;
  /** The field holding the item id. Default `id`. */
  readonly idField?: string;
  /** The lanes an item belongs to (its groups). Default: none. */
  readonly laneOf?: (item: T) => readonly string[];
}

export interface TimelineModel<T = Record<string, unknown>> {
  /** The placed items, newest first. */
  readonly entries: readonly TimelineEntry<T>[];
  /** The items that could not be placed, in input order. */
  readonly undated: readonly UndatedEntry<T>[];
  /** One lane per group name, sorted by name, each newest first; an item in several groups is in each. */
  readonly lanes: readonly { readonly name: string; readonly entries: readonly TimelineEntry<T>[] }[];
}

const newestFirst = <T>(a: TimelineEntry<T>, b: TimelineEntry<T>): number =>
  b.start - a.start || b.end - a.end || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Place items on the axis. Throws when an item has no string id. */
export function timelineModel<T extends object = Record<string, unknown>>(items: readonly T[], options: TimelineModelOptions<T>): TimelineModel<T> {
  const { startField, endField, idField = 'id', laneOf } = options;
  const idOf = (item: T): string => {
    const id = (item as Record<string, unknown>)[idField];
    if (typeof id !== 'string' || id === '') throw new Error(`every item needs a string \`${idField}\`; got ${JSON.stringify(id)}`);
    return id;
  };
  const placed = new Map<string, TimelineEntry<T>>();
  const undated = new Map<string, UndatedEntry<T>>();
  const pending: { id: string; item: T; parsed: Extract<ParsedTime, { kind: 'after' | 'before' }> }[] = [];

  for (const item of items) {
    const id = idOf(item);
    const raw = (item as Record<string, unknown>)[startField];
    if (raw === undefined || raw === null || raw === '') {
      undated.set(id, { id, item, reason: 'missing' });
      continue;
    }
    const start = parseTime(raw);
    if (!start) {
      undated.set(id, { id, item, reason: 'unparseable' });
      continue;
    }
    if (start.kind !== 'interval') {
      pending.push({ id, item, parsed: start });
      continue;
    }
    let end = start.end;
    let endPrecision: TimePrecision | undefined;
    let approximate = start.approximate;
    let span = false;
    const endRaw = endField ? (item as Record<string, unknown>)[endField] : undefined;
    if (endRaw !== undefined && endRaw !== null && endRaw !== '') {
      const parsedEnd = parseTime(endRaw);
      if (!parsedEnd || parsedEnd.kind !== 'interval' || parsedEnd.end < start.start) {
        undated.set(id, { id, item, reason: 'unparseable' });
        continue;
      }
      end = parsedEnd.end;
      endPrecision = parsedEnd.precision;
      approximate = approximate || parsedEnd.approximate;
      span = true;
    }
    placed.set(id, { id, item, start: start.start, end, precision: start.precision, endPrecision, span, approximate });
  }

  // `after` / `before`: place against an item already on the axis, until nothing more resolves
  let progress = true;
  while (pending.length && progress) {
    progress = false;
    for (let i = pending.length - 1; i >= 0; i--) {
      const p = pending[i]!;
      const ref = placed.get(p.parsed.ref);
      if (!ref) continue;
      const at = p.parsed.kind === 'after' ? ref.end : ref.start;
      placed.set(p.id, { id: p.id, item: p.item, start: at, end: at, precision: 'instant', span: false, approximate: true, relativeTo: ref.id, relation: p.parsed.kind });
      pending.splice(i, 1);
      progress = true;
    }
  }
  for (const p of pending) undated.set(p.id, { id: p.id, item: p.item, reason: 'unresolved-reference' });

  const entries = [...placed.values()].sort(newestFirst);
  const byLane = new Map<string, TimelineEntry<T>[]>();
  if (laneOf) {
    for (const entry of entries) {
      for (const lane of new Set(laneOf(entry.item))) byLane.set(lane, [...(byLane.get(lane) ?? []), entry]);
    }
  }
  return {
    entries,
    undated: items.map((i) => undated.get(idOf(i))).filter((u): u is UndatedEntry<T> => u !== undefined),
    lanes: [...byLane].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, list]) => ({ name, entries: list })),
  };
}

const DAY_FORMAT = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
const MONTH_FORMAT = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'long', year: 'numeric' });
const pad = (n: number): string => String(n).padStart(2, '0');

function formatAt(ms: number, precision: TimePrecision): string {
  const d = new Date(ms);
  switch (precision) {
    case 'year':
      return String(d.getUTCFullYear());
    case 'month':
      return MONTH_FORMAT.format(d);
    case 'day':
      return DAY_FORMAT.format(d);
    default:
      return `${DAY_FORMAT.format(d)}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
  }
}

/** A time for people: by precision, `c.` in front when approximate, a dash for a span. */
export function formatTime(entry: Pick<TimelineEntry, 'start' | 'end' | 'precision' | 'endPrecision' | 'span' | 'approximate' | 'relativeTo' | 'relation'>): string {
  const first = formatAt(entry.start, entry.precision);
  const last = entry.span ? formatAt(entry.end, entry.endPrecision ?? entry.precision) : first;
  const text = last === first ? first : `${first}–${last}`;
  if (entry.relativeTo) return `${entry.relation ?? 'after'} ${entry.relativeTo}`;
  return entry.approximate ? `c. ${text}` : text;
}
