/**
 * Content backends (i2mint/polytag#2, ADR 0003 §4): where an item's content (a PDF, an image, a
 * text) lives, addressed by record id and field. A {@link ContentStore} is the content half of
 * zodal's `DataProvider`, with the same signatures, so a zodal blob provider
 * (`createInMemoryBlobProvider`, `s3Blob`, `supabaseStorageBlob`) is one with no wrapping;
 * `contentFromProviderDescriptor` (`polytag/providers`) adapts a zodal descriptor into this catalog.
 *
 * Tag-agnostic, and no run-time zodal import: nothing here may import `@zodal/groups-*`, and only
 * types come from `@zodal/core`.
 */

import type { ContentRef } from '@zodal/core';
import { z } from 'zod';
import { createRegistry, type Registry } from '../internal/registry.js';
import type { BackendDescriptor } from './documents.js';

export type { ContentRef } from '@zodal/core';

/** Per-write options: zodal's `ContentWriteInit`. */
export interface ContentWriteOptions {
  /** The content's MIME type. */
  readonly mimeType?: string;
  /** `Cache-Control` for whoever serves the bytes. */
  readonly cacheControl?: string;
  /** Write only when nothing is stored for this field; otherwise resolve with what is stored. */
  readonly ifAbsent?: boolean;
  /** A content hash the caller already knows, recorded on the reference. */
  readonly hash?: string;
}

/** Content by record id and field (the content methods of zodal's `DataProvider`). */
export interface ContentStore {
  setContent(id: string, field: string, content: unknown, init?: ContentWriteOptions): Promise<ContentRef>;
  /**
   * Rejects when nothing is stored for this field. What it resolves with depends on the store: the
   * in-memory one gives back the value as it was given (a copy), zodal's blob providers a `Blob`.
   * Treat it as `unknown`, or use `getUrl` for anything a browser loads by address.
   */
  getContent(id: string, field: string): Promise<unknown>;
  /** What is stored, without the bytes, or `null`. */
  headContent?(id: string, field: string): Promise<ContentRef | null>;
  /** A directly fetchable address, or `null`. */
  getUrl?(id: string, field: string): Promise<string | null>;
}

/** A descriptor of a content backend. */
export type ContentBackendDescriptor<O = Record<string, unknown>> = BackendDescriptor<O, ContentStore>;

/** The byte size of a content value, when it can be told without reading a stream. */
function sizeOf(content: unknown): number | undefined {
  if (typeof content === 'string') return new TextEncoder().encode(content).length;
  if (content instanceof ArrayBuffer) return content.byteLength;
  if (ArrayBuffer.isView(content)) return content.byteLength;
  if (typeof Blob !== 'undefined' && content instanceof Blob) return content.size;
  return undefined;
}

/** A copy the caller cannot change behind the store's back (a Blob is immutable already). */
function copyOf(content: unknown): unknown {
  if (typeof Blob !== 'undefined' && content instanceof Blob) return content;
  try {
    return structuredClone(content);
  } catch {
    throw new Error('in-memory content must be a string, bytes (an ArrayBuffer or a typed array), a Blob or another structured-cloneable value; a stream is not: read it first');
  }
}

const inMemoryContent: ContentBackendDescriptor<Record<string, never>> = {
  name: 'inMemory',
  label: 'In memory (lost on reload)',
  runtimes: ['any'],
  fields: [],
  supports: () => true,
  parse: (o) => {
    const r = z.strictObject({}).safeParse(o ?? {});
    if (!r.success) throw new Error(`inMemory: ${r.error.issues.map((i) => `${i.path.join('.') || '(options)'}: ${i.message}`).join('; ')}`);
    return r.data as Record<string, never>;
  },
  create: async () => {
    const stored = new Map<string, { content: unknown; ref: ContentRef }>();
    const key = (id: string, field: string) => JSON.stringify([id, field]);
    return {
      async setContent(id, field, content, init = {}) {
        const k = key(id, field);
        const there = stored.get(k);
        if (init.ifAbsent && there) return { ...there.ref };
        const size = sizeOf(content);
        const mimeType = init.mimeType ?? (typeof Blob !== 'undefined' && content instanceof Blob && content.type ? content.type : typeof content === 'string' ? 'text/plain' : undefined);
        const ref: ContentRef = { _tag: 'ContentRef', itemId: id, field, ...(mimeType ? { mimeType } : {}), ...(size !== undefined ? { size } : {}), ...(init.hash ? { hash: init.hash } : {}) };
        stored.set(k, { content: copyOf(content), ref });
        return { ...ref };
      },
      async getContent(id, field) {
        const there = stored.get(key(id, field));
        if (!there) throw new Error(`no content stored for ${JSON.stringify(id)}, field ${JSON.stringify(field)}`);
        return copyOf(there.content);
      },
      async headContent(id, field) {
        const there = stored.get(key(id, field));
        return there ? { ...there.ref } : null;
      },
    };
  },
};

/** A content catalog holding `inMemory`. Add zodal blob providers with `contentFromProviderDescriptor` (`polytag/providers`). */
export function defaultContentBackends(): Registry<ContentBackendDescriptor<any>> {
  const catalog = createRegistry<ContentBackendDescriptor<any>>((d) => d.name, { kind: 'content backend' });
  catalog.register(inMemoryContent);
  return catalog;
}
