/** Path templates: when two of them can name one file, and one name for a folder however it is spelled. */
import { describe, expect, it } from 'vitest';
import { overlap, placed } from '../src/internal/id-template.js';

describe('overlap', () => {
  const any = (path: string) => ({ path, nested: true });
  const flat = (path: string) => ({ path });

  it.each([
    [any('x/{id}'), any('x/{id}.pdf'), true],
    [any('{id}.pdf'), any('notes/{id}.pdf'), true],
    [any('{id}.pdf'), any('{id}.json'), false],
    [any('a/{id}'), any('b/{id}'), false],
    // ids of the second hold no '/', so it has no file in a folder below its own
    [any('data/{id}.json'), flat('{id}.json'), false],
    [any('data/{id}.json'), any('{id}.json'), true],
    [any('{id}.json'), flat('data/{id}.json'), true],
    [any('docs/{id}'), flat('{id}/meta.json'), true], // docs/meta.json: the folder is the second's id
    [any('docs/{id}/body.pdf'), flat('docs/{id}/meta.json'), false],
    [any('{id}.csl.json'), flat('{id}.json'), true],
    // a file with one name
    [any('references/{id}'), flat('references/a.json'), true],
    [any('references/{id}.pdf'), flat('references/a.json'), false],
    [any('references/{id}.json'), flat('references/.json'), false], // an id is not empty
    [any('X/{id}.PDF'), flat('x/{id}.pdf'), true],
  ])('%j and %j: %s', (one, other, expected) => {
    expect(overlap(one, other)).toBe(expected);
    expect(overlap(other, one)).toBe(expected);
  });
});

describe('placed', () => {
  const real = async (path: string): Promise<string> => {
    const known: Record<string, string> = { '/': '/', '.': '/home/me', './data': '/home/me/data', '/link': '/disk/data', '/disk/data': '/disk/data' };
    if (!(path in known)) throw Object.assign(new Error(path), { code: 'ENOENT' });
    return known[path]!;
  };

  it.each([
    ['/link', '{id}.json', '/disk/data/{id}.json'],
    ['/disk/data', 'new/{id}.json', '/disk/data/new/{id}.json'],
    ['data', '{id}.json', '/home/me/data/{id}.json'],
    ['./data/.', '{id}.json', '/home/me/data/{id}.json'],
    ['not/there', '{id}/a.json', '/home/me/not/there/{id}/a.json'],
    ['', '{id}.json', '/{id}.json'],
  ])('%j, %j: %s', async (base, path, expected) => {
    expect(await placed(real, base, path)).toBe(expected);
  });

  it('without realpath the text stays', async () => {
    expect(await placed(undefined, '/link', '{id}.json')).toBe('/link/{id}.json');
  });
});
