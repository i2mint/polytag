/**
 * A path template: a relative path holding `{id}` once (`docs/{id}/meta.json`), as the `folder`
 * document backend and the `fs` content backend take one. Tag-agnostic.
 */

import { z } from 'zod';
import { safePath } from './paths.js';

export const ID = '{id}';

export const template = z
  .string()
  .refine((p) => p.split(ID).length === 2, `path needs '${ID}' exactly once`)
  .refine((p) => safePath(p.split(ID).join('x')), 'path must be relative, with no "..", "." or empty segment and no backslash');
