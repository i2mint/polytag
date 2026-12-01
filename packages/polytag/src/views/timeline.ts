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
/** The furthest a `Date` can reach, either side of the epoch. */
const MAX_MS = 8.64e15;

/** Read a time. `undefined` when it cannot be read or names an impossible date. */
export function parseTime(value: unknown): ParsedTime | undefined {
  if (value instanceof Date) value = value.getTime();
  if (typeof value === 'number') return Math.abs(value) <= MAX_MS ? { kind: 'interval', start: value, end: value, precision: 'instant', approximate: false } : undefined;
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
export type UndatedReason = 'missing' | 'unparseable' | 'unresolved-reference' | 'no-id' | 'same-id';

/** Why an item is undated, in words. */
export function undatedText(reason: UndatedReason): string {
  return { missing: 'no date', unparseable: 'unreadable date', 'unresolved-reference': 'the item it is placed against was not found', 'no-id': 'no id', 'same-id': 'same id as another item' }[reason];
}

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

/** An entry with the position it was given among its neighbours (`order`: after a reference is +1, before is -1, chains add up). */
type Ranked<T> = TimelineEntry<T> & { readonly order: number };

const newestFirst = <T>(a: Ranked<T>, b: Ranked<T>): number =>
  b.start - a.start || b.end - a.end || b.order - a.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The lanes of an item as a list of strings: a lone string is one lane, anything unusable is none. */
export function lanesOf<T>(laneOf: ((item: T) => unknown) | undefined, item: T): string[] {
  if (!laneOf) return [];
  const r = laneOf(item);
  if (typeof r === 'string') return r === '' ? [] : [r];
  if (!Array.isArray(r)) return [];
  return [...new Set(r.filter((x) => x !== null && x !== undefined && x !== '').map((x) => String(x)))];
}

/** Place items on the axis. Throws when an item has no string id, or two share one. */
export function timelineModel<T extends object = Record<string, unknown>>(items: readonly T[], options: TimelineModelOptions<T>): TimelineModel<T> {
  const { startField, endField, idField = 'id', laneOf } = options;
  const idOf = (item: T): string => {
    const id = (item as Record<string, unknown>)[idField];
    if (typeof id !== 'string' || id === '') throw new Error(`every item needs a string \`${idField}\`; got ${JSON.stringify(id)}`);
    return id;
  };
  const seen = new Set<string>();
  for (const item of items) {
    const id = idOf(item);
    if (seen.has(id)) throw new Error(`duplicate id ${JSON.stringify(id)}: every item needs its own \`${idField}\``);
    seen.add(id);
  }
  const placed = new Map<string, Ranked<T>>();
  const undated = new Map<string, UndatedEntry<T>>();
  type Pending = { id: string; item: T; parsed: Extract<ParsedTime, { kind: 'after' | 'before' }>; end?: Extract<ParsedTime, { kind: 'interval' }> };
  const waiting = new Map<string, Pending[]>();
  const fieldOf = (item: T, name: string | undefined): unknown => (name ? (item as Record<string, unknown>)[name] : undefined);
  const blank = (v: unknown): boolean => v === undefined || v === null || v === '';

  for (const item of items) {
    const id = idOf(item);
    const raw = fieldOf(item, startField);
    if (blank(raw)) {
      undated.set(id, { id, item, reason: 'missing' });
      continue;
    }
    const start = parseTime(raw);
    if (!start) {
      undated.set(id, { id, item, reason: 'unparseable' });
      continue;
    }
    const endRaw = fieldOf(item, endField);
    const parsedEnd = blank(endRaw) ? undefined : parseTime(endRaw);
    if (!blank(endRaw) && (!parsedEnd || parsedEnd.kind !== 'interval' || (start.kind === 'interval' && parsedEnd.end < start.start))) {
      undated.set(id, { id, item, reason: 'unparseable' });
      continue;
    }
    const end = parsedEnd as Extract<ParsedTime, { kind: 'interval' }> | undefined;
    if (start.kind !== 'interval') {
      waiting.set(start.ref, [...(waiting.get(start.ref) ?? []), { id, item, parsed: start, end }]);
      continue;
    }
    placed.set(id, {
      id,
      item,
      start: start.start,
      end: end ? end.end : start.end,
      precision: start.precision,
      endPrecision: end?.precision,
      span: end !== undefined,
      approximate: start.approximate || Boolean(end?.approximate),
      order: 0,
    });
  }

  // `after` / `before`: place each against its reference as soon as that is on the axis (one pass over the dependents)
  const queue = [...placed.keys()];
  for (let i = 0; i < queue.length; i++) {
    const ref = placed.get(queue[i]!)!;
    for (const p of waiting.get(ref.id) ?? []) {
      const at = p.parsed.kind === 'after' ? ref.end : ref.start;
      placed.set(p.id, {
        id: p.id,
        item: p.item,
        start: at,
        end: p.end ? Math.max(at, p.end.end) : at,
        precision: 'instant',
        endPrecision: p.end?.precision,
        span: p.end !== undefined,
        approximate: true,
        relativeTo: ref.id,
        relation: p.parsed.kind,
        order: ref.order + (p.parsed.kind === 'after' ? 1 : -1),
      });
      queue.push(p.id);
    }
    waiting.delete(ref.id);
  }
  for (const list of waiting.values()) for (const p of list) undated.set(p.id, { id: p.id, item: p.item, reason: 'unresolved-reference' });

  const entries = [...placed.values()].sort(newestFirst);
  const byLane = new Map<string, TimelineEntry<T>[]>();
  if (laneOf) {
    for (const entry of entries) {
      for (const lane of lanesOf(laneOf, entry.item)) {
        const list = byLane.get(lane);
        if (list) list.push(entry);
        else byLane.set(lane, [entry]);
      }
    }
  }
  return {
    entries,
    undated: items.map((i) => undated.get(idOf(i))).filter((u): u is UndatedEntry<T> => u !== undefined),
    lanes: [...byLane].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, list]) => ({ name, entries: list })),
  };
}

const format = (extra: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...extra });
const DAY_FORMAT = format({ day: 'numeric', month: 'long', year: 'numeric' });
const MONTH_FORMAT = format({ month: 'long', year: 'numeric' });
// before year 1 the era is shown (Intl drops it otherwise, and a BCE date would read as CE)
const DAY_FORMAT_ERA = format({ day: 'numeric', month: 'long', year: 'numeric', era: 'short' });
const MONTH_FORMAT_ERA = format({ month: 'long', year: 'numeric', era: 'short' });
const pad = (n: number): string => String(n).padStart(2, '0');

function formatAt(ms: number, precision: TimePrecision): string {
  const d = new Date(ms);
  const bce = d.getUTCFullYear() < 1;
  switch (precision) {
    case 'year':
      return bce ? `${1 - d.getUTCFullYear()} BCE` : String(d.getUTCFullYear());
    case 'month':
      return (bce ? MONTH_FORMAT_ERA : MONTH_FORMAT).format(d);
    case 'day':
      return (bce ? DAY_FORMAT_ERA : DAY_FORMAT).format(d);
    default:
      return `${(bce ? DAY_FORMAT_ERA : DAY_FORMAT).format(d)}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
  }
}

/** The value of an HTML `datetime` attribute as exact as the time is (`2019`, `2019-05`, `2019-05-03`, a full instant), or `undefined` outside years 0000-9999. */
export function datetimeAttr(entry: Pick<TimelineEntry, 'start' | 'precision'>): string | undefined {
  const d = new Date(entry.start);
  const year = d.getUTCFullYear();
  if (!(year >= 0 && year <= 9999)) return undefined;
  const iso = d.toISOString();
  switch (entry.precision) {
    case 'year':
      return iso.slice(0, 4);
    case 'month':
      return iso.slice(0, 7);
    case 'day':
      return iso.slice(0, 10);
    default:
      return iso;
  }
}

/** A time for people: by precision, `c.` in front when approximate, a dash for a span. */
export function formatTime(
  entry: Pick<TimelineEntry, 'start' | 'end' | 'precision' | 'endPrecision' | 'span' | 'approximate' | 'relativeTo' | 'relation'>,
  labelOf?: (id: string) => string | undefined,
): string {
  const first = formatAt(entry.start, entry.precision);
  const last = entry.span ? formatAt(entry.end, entry.endPrecision ?? entry.precision) : first;
  const text = last === first ? first : `${first}–${last}`;
  if (entry.relativeTo) return `${entry.relation ?? 'after'} ${labelOf?.(entry.relativeTo) ?? entry.relativeTo}`;
  return entry.approximate ? `c. ${text}` : text;
}

/** The placed entries grouped by UTC year, in the order given: `key` is the number, `label` what a person reads (BC before year 1). */
export function yearsOf<T extends Pick<TimelineEntry, 'start'>>(entries: readonly T[]): { key: string; label: string; entries: T[] }[] {
  const out = new Map<string, { key: string; label: string; entries: T[] }>();
  for (const e of entries) {
    const y = new Date(e.start).getUTCFullYear();
    const key = String(y);
    const group = out.get(key);
    if (group) group.entries.push(e);
    else out.set(key, { key, label: y < 1 ? `${1 - y} BCE` : key, entries: [e] });
  }
  return [...out.values()];
}
