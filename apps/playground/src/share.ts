/**
 * The playground's share link: its configuration in the URL fragment (which a server never
 * sees), in holdall's versioned envelope, under a key of its own. The link carries the choices
 * (which sample, format, grammar, backend, view, export shape) and nothing the person typed:
 * pasted data is not in it, a secret backend option never is, and a value from a link is
 * checked field by field before it is used, because a link comes from a stranger.
 */
import { makeShareLink, readShareLink, unwrap, wrap, type ShareLink } from 'holdall';

/** The envelope the playground writes. */
export const SHARE_ENVELOPE = Object.freeze({ app: 'polytag-playground', kind: 'config', version: 1 });
/** The URL parameter carrying it. */
export const SHARE_KEY = 'ptpg';

/** The choices a link carries. Every field is optional: a link may say only the view. */
export interface SharedConfig {
  /** A sample's id: the data comes from the playground's own samples, never from the link. */
  readonly sample?: string;
  readonly format?: string;
  readonly grammar?: string;
  readonly backend?: string;
  /** Non-secret option values (strings, numbers, booleans). */
  readonly backendOptions?: Readonly<Record<string, string | number | boolean>>;
  readonly view?: string;
  readonly exportFormat?: string;
  readonly exportGrammar?: string;
}

const STRING_KEYS = ['sample', 'format', 'grammar', 'backend', 'view', 'exportFormat', 'exportGrammar'] as const;
const MAX_STRING = 200;
const MAX_OPTIONS = 20;

/** The value as a `SharedConfig`, or an Error naming what is wrong. */
export function checkShared(value: unknown): SharedConfig {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('the link does not carry a configuration');
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if ((STRING_KEYS as readonly string[]).includes(k)) {
      if (typeof v !== 'string' || v.length > MAX_STRING) throw new Error(`the link's ${k} is not a short text`);
      out[k] = v;
    } else if (k === 'backendOptions') {
      if (typeof v !== 'object' || v === null || Array.isArray(v) || Object.keys(v).length > MAX_OPTIONS) throw new Error("the link's backend options are not a small object");
      const opts: Record<string, string | number | boolean> = {};
      for (const [name, x] of Object.entries(v)) {
        if (!(typeof x === 'string' && x.length <= MAX_STRING) && typeof x !== 'number' && typeof x !== 'boolean') throw new Error(`the link's backend option ${name} is not a short value`);
        Object.defineProperty(opts, name, { value: x, enumerable: true, writable: true, configurable: true }); // a name like __proto__ is just a name
      }
      out[k] = opts;
    } else throw new Error(`the link carries something this playground does not know: ${k}`);
  }
  return out as SharedConfig;
}

/** A link to `config` on `baseUrl` (any fragment on it is replaced). Check `tier` before offering it. */
export function shareLink(config: SharedConfig, baseUrl: string | URL): ShareLink {
  const { savedAt: _omit, ...envelope } = wrap(checkShared(config), SHARE_ENVELOPE);
  return makeShareLink(envelope, baseUrl, { key: SHARE_KEY, part: 'hash', stripKeys: [SHARE_KEY] });
}

/** The configuration a link carries, validated; `null` when it carries none. Throws on a damaged or foreign payload. */
export function readShared(url: string | URL): SharedConfig | null {
  const raw = readShareLink(url, { key: SHARE_KEY, part: 'hash' });
  return raw === null ? null : unwrap(raw, { ...SHARE_ENVELOPE, schema: { '~standard': { version: 1, vendor: 'polytag-playground', validate: (v: unknown) => { try { return { value: checkShared(v) }; } catch (e) { return { issues: [{ message: e instanceof Error ? e.message : String(e) }] }; } } } } as never });
}
