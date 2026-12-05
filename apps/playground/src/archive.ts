/**
 * Files that come as a folder or a zip: the data files inside, listed, then one read as text.
 * A zip comes from anyone, so it is read defensively: only entries that look like data are
 * inflated (by extension), paths that climb out (`..`, absolute) and system litter are skipped,
 * and entry count, one file's size and the total size are capped before anything is inflated
 * (a small zip can hold gigabytes). The sizes are the zip's own claims, so an entry whose
 * compressed and declared sizes cannot both be true, a repeated name, and entries that overlap
 * (their compressed sizes add up to more than the file) are refused; what cannot be checked
 * without inflating (a stream longer than it declares is cut at the declared size) is the limit
 * of reading on the page's thread: a zip is the person's own file.
 */
import { unzipSync } from 'fflate';

/** One file inside a folder or zip. */
export interface Entry {
  readonly path: string;
  readonly size: number;
  /** The file as text; throws a message if it is not UTF-8. */
  text(): Promise<string>;
}

/** Caps on what is read. */
export const LIMITS = Object.freeze({ maxEntries: 5000, maxFileBytes: 8_000_000, maxTotalBytes: 64_000_000, maxZipBytes: 100_000_000, maxRatio: 1100 });

const UTF8 = new TextDecoder('utf-8', { fatal: true });
const decode = (bytes: Uint8Array, path: string): string => {
  try {
    return UTF8.decode(bytes);
  } catch {
    throw new Error(`${path} is not text (UTF-8)`);
  }
};

/** A path that stays inside the archive and is not system litter. */
export function safePath(path: string): boolean {
  if (!path || path.startsWith('/') || /^[a-zA-Z]:/.test(path) || path.includes('\0') || path.includes('\\')) return false;
  const parts = path.split('/');
  if (parts.includes('..')) return false;
  return !parts.some((p) => p === '__MACOSX' || p === '.git' || p === '.DS_Store' || p === 'node_modules');
}

/** Bytes of a `File`, in browsers and in jsdom. */
async function bytesOf(file: Blob): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') return new Uint8Array(await file.arrayBuffer());
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer));
    r.onerror = () => reject(r.error ?? new Error('cannot read the file'));
    r.readAsArrayBuffer(file);
  });
}

/** The data files of a folder the person picked (`webkitdirectory`): `isData` decides by path. */
export function fromFolder(files: Iterable<File>, isData: (path: string) => boolean): Entry[] & { skipped: string[] } {
  const out: Entry[] = [];
  const skipped: string[] = [];
  for (const f of files) {
    const path = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    if (!safePath(path) || !isData(path)) continue;
    if (f.size > LIMITS.maxFileBytes) {
      skipped.push(path);
      continue;
    }
    out.push({ path, size: f.size, text: async () => decode(await bytesOf(f), path) });
    if (out.length > LIMITS.maxEntries) throw new Error(`the folder has more than ${LIMITS.maxEntries} data files`);
  }
  return Object.assign(out.sort((a, b) => (a.path < b.path ? -1 : 1)), { skipped });
}

/** The data files of a zip. Throws when the zip is too big, has too many data files, or is not a zip. */
export async function fromZip(file: Blob, isData: (path: string) => boolean): Promise<Entry[] & { skipped: string[] }> {
  if (file.size > LIMITS.maxZipBytes) throw new Error(`the zip is larger than ${LIMITS.maxZipBytes / 1_000_000} MB`);
  const bytes = await bytesOf(file);
  let count = 0;
  let total = 0;
  let packed = 0;
  const seen = new Set<string>();
  const skipped: string[] = [];
  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(bytes, {
      filter: (info) => {
        if (info.name.endsWith('/') || !safePath(info.name) || !isData(info.name)) return false;
        if (info.originalSize > LIMITS.maxFileBytes || info.size > LIMITS.maxFileBytes) {
          skipped.push(info.name);
          return false;
        }
        if (seen.has(info.name)) throw new Error(`the zip names ${info.name} twice`);
        seen.add(info.name);
        // a stream's output is at most ~1000x its size, and about as large as it says: sizes that cannot both be true are refused
        if (info.originalSize > info.size * LIMITS.maxRatio || info.originalSize * 1.05 + 64 < info.size) throw new Error(`the zip's sizes for ${info.name} do not agree`);
        packed += info.size;
        if (packed > file.size) throw new Error('the zip has entries that overlap');
        if (++count > LIMITS.maxEntries) throw new Error(`the zip has more than ${LIMITS.maxEntries} data files`);
        total += info.originalSize;
        if (total > LIMITS.maxTotalBytes) throw new Error(`the zip's data files add up to more than ${LIMITS.maxTotalBytes / 1_000_000} MB`);
        return true;
      },
    });
  } catch (e) {
    if (e instanceof Error && /^the zip/.test(e.message)) throw e;
    throw new Error('this is not a zip this playground can read');
  }
  const list = Object.entries(unzipped)
    .map(([path, data]): Entry => ({ path, size: data.length, text: async () => decode(data, path) }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  return Object.assign(list, { skipped });
}
