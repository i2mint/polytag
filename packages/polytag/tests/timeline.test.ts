import { describe, expect, it } from 'vitest';
import { formatTime, parseTime, timelineModel } from '../src/views/index.js';

const utc = (iso: string) => Date.parse(iso);

describe('parseTime: a time is an interval with a precision', () => {
  it('reads years, months, days and instants, each as the interval it names', () => {
    expect(parseTime('2019')).toMatchObject({ kind: 'interval', precision: 'year', approximate: false, start: utc('2019-01-01T00:00:00.000Z'), end: utc('2019-12-31T23:59:59.999Z') });
    expect(parseTime('2019-05')).toMatchObject({ precision: 'month', start: utc('2019-05-01T00:00:00.000Z'), end: utc('2019-05-31T23:59:59.999Z') });
    expect(parseTime('2019-05-03')).toMatchObject({ precision: 'day', end: utc('2019-05-03T23:59:59.999Z') });
    expect(parseTime('2019-05-03T10:00:00Z')).toMatchObject({ precision: 'instant', start: utc('2019-05-03T10:00:00Z'), end: utc('2019-05-03T10:00:00Z') });
    expect(parseTime(new Date('2019-05-03T10:00:00Z'))).toMatchObject({ precision: 'instant' });
    expect(parseTime(utc('2019-05-03T10:00:00Z'))).toMatchObject({ precision: 'instant' });
  });

  it('marks a time approximate by its words: around, circa, c., ca., ~, about', () => {
    for (const text of ['around 2019', 'circa 2019', 'c. 2019', 'ca. 2019', '~2019', 'about 2019', 'Around 2019']) {
      expect(parseTime(text), text).toMatchObject({ kind: 'interval', precision: 'year', approximate: true, start: utc('2019-01-01T00:00:00.000Z') });
    }
  });

  it('reads "after X" and "before X" as relative to another item', () => {
    expect(parseTime('after carbonara')).toEqual({ kind: 'after', ref: 'carbonara', approximate: true });
    expect(parseTime('before  d2')).toEqual({ kind: 'before', ref: 'd2', approximate: true });
  });

  it('gives up on what it cannot read, and on impossible dates', () => {
    for (const bad of ['', 'sometime', '2019-13', '2019-02-30', '99999', null, undefined, {}, NaN]) expect(parseTime(bad), String(bad)).toBeUndefined();
  });
});

describe('timelineModel: placed, ordered newest first, undated apart', () => {
  const items = [
    { id: 'a', title: 'A', when: '2019-05-03', groups: ['x'] },
    { id: 'b', title: 'B', when: 'around 2021', groups: ['x', 'y'] },
    { id: 'c', title: 'C', when: 'after a', groups: ['y'] },
    { id: 'd', title: 'D', groups: [] },
    { id: 'e', title: 'E', when: 'sometime' },
    { id: 'f', title: 'F', when: 'after nobody' },
  ];
  const model = timelineModel(items, { startField: 'when', laneOf: (i) => (i as { groups?: string[] }).groups ?? [] });

  it('orders the placed items newest first', () => {
    expect(model.entries.map((e) => e.id)).toEqual(['b', 'c', 'a']);
  });

  it('places "after a" just after a, marked approximate and relative', () => {
    const a = model.entries.find((e) => e.id === 'a')!;
    const c = model.entries.find((e) => e.id === 'c')!;
    expect(c.start).toBe(a.end);
    expect(c).toMatchObject({ approximate: true, relativeTo: 'a' });
  });

  it('keeps what cannot be placed in the undated lane, with why', () => {
    expect(model.undated.map((u) => [u.id, u.reason])).toEqual([['d', 'missing'], ['e', 'unparseable'], ['f', 'unresolved-reference']]);
  });

  it('an item in several groups is in each lane; lanes are sorted by name', () => {
    expect(model.lanes.map((l) => [l.name, l.entries.map((e) => e.id)])).toEqual([['x', ['b', 'a']], ['y', ['b', 'c']]]);
  });

  it('a reference cycle is undated, not an endless loop', () => {
    const m = timelineModel([{ id: 'p', when: 'after q' }, { id: 'q', when: 'after p' }], { startField: 'when' });
    expect(m.entries).toEqual([]);
    expect(m.undated.map((u) => u.reason)).toEqual(['unresolved-reference', 'unresolved-reference']);
  });

  it('an end field makes a span; an end before the start is undated, not a negative span', () => {
    const m = timelineModel([{ id: 'a', s: '2019', e: '2021' }, { id: 'b', s: '2021', e: '2019' }], { startField: 's', endField: 'e' });
    expect(m.entries[0]).toMatchObject({ id: 'a', start: utc('2019-01-01T00:00:00.000Z'), end: utc('2021-12-31T23:59:59.999Z') });
    expect(m.undated).toEqual([expect.objectContaining({ id: 'b', reason: 'unparseable' })]);
  });

  it('is deterministic for ties and does not mutate the input', () => {
    const input = [{ id: 'b', w: '2020' }, { id: 'a', w: '2020' }];
    const copy = structuredClone(input);
    expect(timelineModel(input, { startField: 'w' }).entries.map((e) => e.id)).toEqual(['a', 'b']);
    expect(input).toEqual(copy);
  });

  it('items without a string id are refused with a message', () => {
    expect(() => timelineModel([{ title: 'x' } as never], { startField: 'w' })).toThrow(/id/);
  });
});

describe('formatTime: approximate times read as approximate', () => {
  const f = (v: unknown, end?: unknown) => {
    const m = timelineModel([{ id: 'i', s: v, e: end }], { startField: 's', endField: 'e' });
    return formatTime(m.entries[0]!);
  };
  it('writes by precision, with c. for approximate and a dash for a span', () => {
    expect(f('2019')).toBe('2019');
    expect(f('around 2019')).toBe('c. 2019');
    expect(f('2019-05')).toBe('May 2019');
    expect(f('2019-05-03')).toBe('3 May 2019');
    expect(f('2019', '2021')).toBe('2019–2021');
    expect(f('2019-05-03T10:00:00Z')).toBe('3 May 2019, 10:00 UTC');
  });
});
