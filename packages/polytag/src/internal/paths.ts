/**
 * Relative file paths that stay where they are put: the one rule shared by whatever reads or writes
 * paths it was handed (the `sidecars` grammar and the `folder` backend). Tag-agnostic.
 */

/** A relative path that stays under its root and names one file, spelled one way. */
export const safePath = (path: string): boolean => !/[\0\\]|^[A-Za-z]:/.test(path) && path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');

/**
 * What two paths share when a disk may hold only one of them: letter case (macOS,
 * Windows) and Unicode composition (macOS).
 */
export const foldPath = (path: string): string => path.normalize('NFC').toLowerCase().replace(/\u03c2/g, '\u03c3');
