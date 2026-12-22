/** Path templates: when two of them can name one file, and one name for a folder however it is spelled. */
import { describe, expect, it } from 'vitest';
import { overlap, placed, placedFile } from '../src/internal/id-template.js';

describe('overlap', () => {
  const any = (path: string) => ({ path, nested: true });
  const flat = (path: string) => ({ path });
  const listed = (path: string) => ({ path, nested: true, listed: true });

  it.each([
    // no file found by listing folders is in a hidden one, unless the template says so
    [any('.meta/{id}'), any('{id}.json'), true],
    [any('.meta/{id}'), listed('{id}.json'), false],
    [any('.meta/{id}'), { path: '{id}/meta.json', listed: true }, false],
    [any('.meta/{id}'), listed('.meta/{id}.json'), true],
    [any('/.data/x/{id}'), listed('/.data/{id}.json'), true],
    [any('{id}.json'), listed('{id}/.a.json'), true], // a hidden file is listed
    [any('.meta/{id}'), flat('.meta/a/pdf.json'), true],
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
    const known: Record<string, string> = { '/': '/', '/disk': '/disk', '/disk/data/in': '/far/off', '/disk/data/in/..': '/far', '/disk/data/in/../refs': '/far/refs', '.': '/home/me', './data': '/home/me/data', '/link': '/disk/data', '/disk/data': '/disk/data' };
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
    // a folder that is not there, and out of it again
    ['/link/nope/..', '{id}.json', '/disk/data/{id}.json'],
    ['/link/a/b/../../refs', '{id}.json', '/disk/data/refs/{id}.json'],
    // what follows may be there, and a link
    ['/disk/data/nope/../in', '{id}.json', '/far/off/{id}.json'],
    ['/disk/data/nope/../in/../refs', '{id}.json', '/far/refs/{id}.json'],
    ['/link/a/../b/../refs', 'x/{id}.json', '/disk/data/refs/x/{id}.json'],
  ])('%j, %j: %s', async (base, path, expected) => {
    expect(await placed(real, base, path)).toBe(expected);
  });

  it('without realpath the text stays', async () => {
    expect(await placed(undefined, '/link', '{id}.json')).toBe('/link/{id}.json');
  });
});

describe('placedFile', () => {
  const known: Record<string, string> = { '/d': '/d', '/d/index.json': '/d/refs/a.json', '/d/plain.json': '/d/plain.json' };
  const real = async (path: string): Promise<string> => known[path] ?? Promise.reject(Object.assign(new Error(path), { code: 'ENOENT' }));

  it('names a link and what it leads to, and any other file once', async () => {
    expect(await placedFile(real, '/d/index.json')).toEqual([{ path: '/d/index.json' }, { path: '/d/refs/a.json' }]);
    expect(await placedFile(real, '/d/plain.json')).toEqual([{ path: '/d/plain.json' }]);
    expect(await placedFile(real, '/d/new.json')).toEqual([{ path: '/d/new.json' }]);
    expect(await placedFile(undefined, '/d/index.json')).toEqual([{ path: '/d/index.json' }]);
  });
});
