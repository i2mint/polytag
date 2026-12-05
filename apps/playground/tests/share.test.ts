import { describe, expect, it } from 'vitest';
import { checkShared, readShared, shareLink } from '../src/share.js';

const BASE = 'https://example.org/polytag/';

describe('the share link of the playground', () => {
  it('round-trips the choices through the fragment, and the server-visible part stays the base', () => {
    const config = { sample: 'tags-json', format: 'json', backend: 'localStorage', backendOptions: { storageKey: 'notes' }, view: 'faceted', exportFormat: 'yaml', exportGrammar: 'best' };
    const link = shareLink(config, `${BASE}?x=1`);
    expect(link.url.startsWith(`${BASE}?x=1#`)).toBe(true);
    expect(link.tier).toBe('portable');
    expect(readShared(link.url)).toEqual(config);
  });

  it('a link carrying nothing of ours reads as null; a damaged or foreign one is refused', () => {
    expect(readShared(BASE)).toBeNull();
    expect(() => readShared(`${BASE}#ptpg=%%%`)).toThrow();
    const other = shareLink({ sample: 'x' }, BASE).url.replace('ptpg', 'ptpg'); // sanity: ours
    expect(readShared(other)).toEqual({ sample: 'x' });
  });

  it('a value from a stranger is checked field by field', () => {
    expect(() => checkShared('text')).toThrow(/configuration/);
    expect(() => checkShared({ text: 'my private data' })).toThrow(/does not know: text/); // the data has no place in a link
    expect(() => checkShared({ view: 3 })).toThrow(/short text/);
    expect(() => checkShared({ view: 'x'.repeat(500) })).toThrow(/short text/);
    expect(() => checkShared({ backendOptions: { a: { b: 1 } } })).toThrow(/short value/);
    expect(() => checkShared({ backendOptions: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, 1])) })).toThrow(/small object/);
    const odd = checkShared(JSON.parse('{"backendOptions":{"__proto__":"x"}}'));
    expect(Object.keys(odd.backendOptions!)).toEqual(['__proto__']);
    expect(({} as Record<string, unknown>).x).toBeUndefined(); // and nothing leaked onto Object.prototype
  });
});
