/**
 * The content catalog of `polytag/backends` (i2mint/polytag#2, ADR 0003 §4): content by record id
 * and field, with zodal's signatures. Tag-agnostic.
 */
import { describe, expect, it } from 'vitest';
import { createBackend, defaultContentBackends, listBackends } from '../src/backends/index.js';

describe('defaultContentBackends', () => {
  it('holds inMemory, runnable anywhere', () => {
    expect(listBackends(defaultContentBackends(), {}).map((d) => d.name)).toEqual(['inMemory']);
  });

  it('stores content by record id and field and gives a copy back, with a reference saying what it is', async () => {
    const store = await createBackend(defaultContentBackends(), 'inMemory', {}, {});
    const bytes = new Uint8Array([1, 2, 3]);
    const ref = await store.setContent('d1', 'pdf', bytes, { mimeType: 'application/pdf', hash: 'h1' });
    expect(ref).toEqual({ _tag: 'ContentRef', itemId: 'd1', field: 'pdf', mimeType: 'application/pdf', size: 3, hash: 'h1' });
    bytes[0] = 9;
    const got = (await store.getContent('d1', 'pdf')) as Uint8Array;
    expect([...got]).toEqual([1, 2, 3]);
    got[1] = 9;
    expect([...((await store.getContent('d1', 'pdf')) as Uint8Array)]).toEqual([1, 2, 3]);
    expect(await store.setContent('d1', 'text', 'héllo')).toMatchObject({ mimeType: 'text/plain', size: 6 });
  });

  it('ifAbsent keeps what is stored and answers with its reference; head says what is there without the bytes', async () => {
    const store = await createBackend(defaultContentBackends(), 'inMemory', {}, {});
    await store.setContent('d1', 'body', 'first');
    expect(await store.setContent('d1', 'body', 'second, longer', { ifAbsent: true })).toMatchObject({ size: 5 });
    expect(await store.getContent('d1', 'body')).toBe('first');
    expect(await store.headContent!('d1', 'body')).toMatchObject({ itemId: 'd1', field: 'body', size: 5 });
    expect(await store.headContent!('d1', 'other')).toBeNull();
    await expect(store.getContent('d2', 'body')).rejects.toThrow(/no content stored for "d2", field "body"/);
  });

  it('refuses options it does not take', async () => {
    await expect(createBackend(defaultContentBackends(), 'inMemory', { x: 1 }, {})).rejects.toThrow(/inMemory/);
  });
});
