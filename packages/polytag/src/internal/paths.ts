/**
 * Relative file paths that stay where they are put: the one rule shared by whatever reads or writes
 * paths it was handed (the `sidecars` grammar and the `folder` backend). Tag-agnostic.
 */

/** A relative path that stays under its root and names one file, spelled one way. */
export const safePath = (path: string): boolean => !/[\0\\]|^[A-Za-z]:/.test(path) && path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
