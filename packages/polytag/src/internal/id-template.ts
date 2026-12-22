/**
 * A path template: a relative path holding `{id}` once (`docs/{id}/meta.json`), as the `folder`
 * document backend and the `fs` content backend take one. Tag-agnostic.
 */

import { z } from 'zod';
import { foldPath, safePath } from './paths.js';

export const ID = '{id}';

export const template = z
  .string()
  .refine((p) => p.split(ID).length === 2, `path needs '${ID}' exactly once`)
  .refine((p) => safePath(p.split(ID).join('x')), 'path must be relative, with no "..", "." or empty segment and no backslash');

/** A file, or the files of a template, that a store reads and writes, from the root of the disk. */
export interface StoreFile {
  /** A path; with `{id}` in it, one file per id. */
  readonly path: string;
  /** May an id hold `/`, so that files in subfolders count too? */
  readonly nested?: boolean;
  /** Found by listing folders: no file of the template is in a hidden folder below the ones it fixes. */
  readonly listed?: boolean;
}

/** Is `path` in a hidden folder below `start` (the folders a template fixes before its id)? */
export const inHidden = (path: string, start: string): boolean => path.slice(start.length).split('/').slice(0, -1).some((folder) => folder.startsWith('.'));

/** Whether two entries can name one file, on a disk that folds case (`x/{id}` with 'a.pdf', `x/{id}.pdf` with 'a'). */
export const overlap = (one: StoreFile, other: StoreFile): boolean => {
  const split = ({ path }: StoreFile): readonly [string, string | undefined] => {
    const text = foldPath(path);
    const at = text.lastIndexOf(ID); // the folder before a template may have any name
    return at < 0 ? [text, undefined] : [text.slice(0, at), text.slice(at + ID.length)];
  };
  const [head1, tail1] = split(one);
  const [head2, tail2] = split(other);
  /** Is `path` one of the files of an entry? */
  const holds = ({ nested, listed }: StoreFile, head: string, tail: string | undefined, path: string): boolean => {
    if (tail === undefined) return path === head;
    if (listed && inHidden(path, head.slice(0, head.lastIndexOf('/') + 1))) return false;
    const id = path.slice(head.length, path.length - tail.length);
    return path.length > head.length + tail.length && path.startsWith(head) && path.endsWith(tail) && (nested === true || !id.includes('/'));
  };
  const both = (path: string): boolean => holds(one, head1, tail1, path) && holds(other, head2, tail2, path);
  if (tail1 === undefined) return both(head1);
  if (tail2 === undefined) return both(head2);
  if (!(head1.startsWith(head2) || head2.startsWith(head1)) || !(tail1.endsWith(tail2) || tail2.endsWith(tail1))) return false;
  // Every shared file starts with the longer head and ends with the longer tail: apart, or run into each other.
  const head = head1.length > head2.length ? head1 : head2;
  const tail = tail1.length > tail2.length ? tail1 : tail2;
  if (both(`${head}x${tail}`)) return true;
  for (let shared = 0; shared <= Math.min(head.length, tail.length); shared++) {
    if (head.endsWith(tail.slice(0, shared)) && both(head + tail.slice(shared))) return true;
  }
  return false;
};

const slashed = (path: string): string => path.replace(/\\/g, '/');

/**
 * `path` under `base` with its fixed folders as the disk names them, so two spellings of one folder
 * (relative, through a link, `/.`) are one. A folder that is not there yet is named from the nearest
 * one that is (a `..` after one takes it back out); without `realpath` the text stays as it is.
 */
export async function placed(realpath: ((path: string) => Promise<string>) | undefined, base: string, path: string): Promise<string> {
  const whole = base === '' && !path.startsWith('/') ? `/${path}` : base ? `${base}/${path}` : path;
  if (!realpath) return whole;
  const at = whole.lastIndexOf(ID);
  const cut = (at < 0 ? whole : whole.slice(0, at)).lastIndexOf('/') + 1;
  const rest = whole.slice(cut);
  const missing: string[] = [];
  const rooted = /^(\/|[A-Za-z]:)/.test(whole);
  const folders = [...(rooted ? [] : ['.']), ...whole.slice(0, cut).split('/').filter((part, i) => (i === 0 && rooted) || (part !== '' && part !== '.'))];
  for (; folders.length > 0; missing.unshift(folders.pop()!)) {
    try {
      const real = slashed(await realpath(folders.join('/') || '/')).replace(/\/$/, '');
      const below: string[] = [];
      for (const part of missing) {
        if (part === '..' && below.length) below.pop();
        else below.push(part);
      }
      return [real, ...below, rest].join('/');
    } catch {
      // not there yet, or not readable: try the folder above
    }
  }
  return whole;
}

/** The names one file has: where `path` puts it and, when that is a link, the file it leads to. */
export async function placedFile(realpath: ((path: string) => Promise<string>) | undefined, path: string): Promise<StoreFile[]> {
  const cut = path.lastIndexOf('/');
  const at = await placed(realpath, cut < 0 ? '.' : path.slice(0, cut), path.slice(cut + 1));
  // not there yet, or not readable: only the name it was given
  const real = await realpath?.(path).then(slashed, () => undefined);
  return [at, ...(real !== undefined && real !== at ? [real] : [])].map((name) => ({ path: name }));
}
