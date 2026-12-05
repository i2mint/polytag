import { describe, expect, it } from 'vitest';
import { checkShared, readShared, shareLink } from '../src/share.js';

const BASE = 'https://example.org/polytag/';

describe('the share link of the playground', () => {
  it('round-trips the choices through the fragment, and the server-visible part stays the base', () => {
    const config = { sample: 'tags-json', format: 'json', backend: 'localStorage', view: 'faceted', exportFormat: 'yaml', exportGrammar: 'best' };
    const link = shareLink(config, `${BASE}?x=1`);
    expect(link.url.startsWith(`${BASE}?x=1#`)).toBe(true);
    expect(link.tier).toBe('portable');
    expect(readShared(link.url)).toEqual(config);
  });

  it('a link carrying nothing of ours reads as null; a damaged or foreign one is refused', async () => {
    expect(readShared(BASE)).toBeNull();
    expect(() => readShared(`${BASE}#ptpg=%%%`)).toThrow();
    const { makeShareLink, wrap } = await import('holdall');
    const foreign = (env: { app: string; kind: string; version: number }) => {
      const { savedAt: _s, ...e } = wrap({ view: 'faceted' }, env);
      return makeShareLink(e, BASE, { key: 'ptpg', part: 'hash' }).url;
    };
    expect(readShared(foreign({ app: 'polytag-playground', kind: 'config', version: 1 }))).toEqual({ view: 'faceted' });
    expect(() => readShared(foreign({ app: 'someone-else', kind: 'config', version: 1 }))).toThrow();
    expect(() => readShared(foreign({ app: 'polytag-playground', kind: 'other', version: 1 }))).toThrow();
    expect(() => readShared(foreign({ app: 'polytag-playground', kind: 'config', version: 2 }))).toThrow();
  });

  it('a value from a stranger is checked field by field', () => {
    expect(() => checkShared('text')).toThrow(/configuration/);
    expect(() => checkShared({ text: 'my private data' })).toThrow(/does not know: text/); // the data has no place in a link
    expect(() => checkShared({ backendOptions: { storageKey: 'x' } })).toThrow(/does not know: backendOptions/); // nor has an option
    expect(() => checkShared({ view: 3 })).toThrow(/short text/);
    expect(() => checkShared({ view: 'x'.repeat(500) })).toThrow(/short text/);
    expect(() => checkShared(JSON.parse('{"__proto__":"x"}'))).toThrow(/does not know/);
  });
});
