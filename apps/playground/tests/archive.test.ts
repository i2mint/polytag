// @vitest-environment jsdom
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { LIMITS, fromFolder, fromZip, safePath } from '../src/archive.js';

const isData = (p: string) => /\.(json|csv|ya?ml|toml)$/i.test(p);
const zipOf = (files: Record<string, string | Uint8Array>) => new File([zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? strToU8(v) : v])))], 'x.zip');

describe('paths', () => {
  it('stay inside the archive and skip litter', () => {
    for (const bad of ['', '/etc/passwd', '../x.json', 'a/../../x.json', 'C:/x.json', 'a\\b.json', '__MACOSX/a.json', '.git/config.json', 'node_modules/p/a.json', 'a\0.json']) expect(safePath(bad), bad).toBe(false);
    for (const ok of ['a.json', 'docs/d1/meta.json', 'a b/c.yaml']) expect(safePath(ok), ok).toBe(true);
  });
});

describe('a zip', () => {
  it('lists its data files (not directories, not other files, not unsafe paths) and reads one as text', async () => {
    const entries = await fromZip(zipOf({ 'docs/a.json': '[{"id":"a"}]', 'docs/b.csv': 'id\nb', 'readme.md': '# hi', '../evil.json': '{}', '__MACOSX/c.json': '{}' }), isData);
    expect(entries.map((e) => e.path)).toEqual(['docs/a.json', 'docs/b.csv']);
    expect(await entries[0]!.text()).toBe('[{"id":"a"}]');
  });

  it('refuses what is not a zip, a file that is not UTF-8, and more than the caps', async () => {
    await expect(fromZip(new File(['not a zip'], 'x.zip'), isData)).rejects.toThrow(/not a zip/);
    const [bin] = await fromZip(zipOf({ 'a.json': new Uint8Array([0xff, 0xfe, 0xfd]) }), isData);
    await expect(bin!.text()).rejects.toThrow(/not text/);
    const many = Object.fromEntries(Array.from({ length: LIMITS.maxEntries + 1 }, (_, i) => [`f${i}.json`, '{}']));
    await expect(fromZip(zipOf(many), isData)).rejects.toThrow(/more than 5000/);
  });

  it('does not inflate a file over the size cap (a small zip can hold gigabytes)', async () => {
    const big = new Uint8Array(LIMITS.maxFileBytes + 1).fill(97); // compresses to a few KB
    const z = zipOf({ 'big.json': big, 'small.json': '{}' });
    expect(z.size).toBeLessThan(100_000);
    const entries = await fromZip(z, isData);
    expect(entries.map((e) => e.path)).toEqual(['small.json']);
  });

  it('refuses when the data files add up to more than the total cap', async () => {
    const chunk = new Uint8Array(LIMITS.maxFileBytes).fill(97);
    const files = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`c${i}.json`, chunk]));
    await expect(fromZip(zipOf(files), isData)).rejects.toThrow(/add up to more than/);
  });
});

describe('a folder', () => {
  it('lists the data files by their relative path', async () => {
    const f = (name: string, rel: string, body = '{}') => Object.assign(new File([body], name), { webkitRelativePath: rel });
    const entries = fromFolder([f('b.json', 'top/sub/b.json'), f('a.csv', 'top/a.csv', 'id'), f('n.txt', 'top/n.txt'), f('x.json', 'top/../x.json')], isData);
    expect(entries.map((e) => e.path)).toEqual(['top/a.csv', 'top/sub/b.json']);
    expect(await entries[0]!.text()).toBe('id');
  });
});

describe('a zip whose sizes lie', () => {
  const patch = (zip: Uint8Array, find: number, set: (dv: DataView, at: number) => void) => {
    const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    for (let i = 0; i < zip.length - 4; i++) if (dv.getUint32(i, true) === find) set(dv, i);
    return new File([zip], 'lie.zip');
  };
  it('refuses a declared size the compressed size cannot square with', async () => {
    const real = zipSync({ 'a.json': new Uint8Array(100_000).fill(97) });
    // central directory (0x02014b50): originalSize at +24; claim 10 bytes while the stream holds 100 000
    const claimsTiny = patch(real, 0x02014b50, (dv, at) => dv.setUint32(at + 24, 10, true));
    await expect(fromZip(claimsTiny, isData)).rejects.toThrow(/sizes for a.json do not agree/); // 10 bytes cannot need 120 compressed
    const huge = patch(zipSync({ 'a.json': strToU8('{}') }), 0x02014b50, (dv, at) => dv.setUint32(at + 24, 7_000_000, true));
    await expect(fromZip(huge, isData)).rejects.toThrow(/sizes for a.json do not agree/);
  });
  it('lists too-large files as skipped, not as absent', async () => {
    const z = zipOf({ 'big.json': new Uint8Array(LIMITS.maxFileBytes + 1).fill(97), 'ok.json': '{}' });
    const entries = await fromZip(z, isData);
    expect(entries.skipped).toEqual(['big.json']);
  });
});
