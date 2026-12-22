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

/** Whether two templates name one file for some pair of ids (`x/{id}` with 'a.pdf', `x/{id}.pdf` with 'a'), on a disk that folds case. */
export const overlap = (one: string, other: string): boolean => {
  const [head1, tail1] = foldPath(one).split(ID) as [string, string];
  const [head2, tail2] = foldPath(other).split(ID) as [string, string];
  return (head1.startsWith(head2) || head2.startsWith(head1)) && (tail1.endsWith(tail2) || tail2.endsWith(tail1));
};
