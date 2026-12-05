/**
 * `polytag/providers` (i2mint/polytag#2, ADR 0003): zodal provider descriptors as document and
 * content backends. Tag-agnostic: run again with every load of `@zodal/groups-*` refused.
 *
 * The S3-shaped descriptor below stands in for `@zodal/store-s3`'s own (on its main branch, not in
 * its published 0.2.0): a live `client` with `send`, a bucket, a prefix. No network: the "client"
 * is a fake and the records live in an in-memory provider.
 */
import { createInMemoryBlobProvider, createInMemoryProvider, type DataProvider } from '@zodal/store';
import { bifurcatedDescriptor, defineProviderDescriptor, inMemoryDescriptor } from '@zodal/store/descriptor';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BackendConflictError, createBackend, createBackendCatalog, defaultBackends, listBackends, type BackendDescriptor } from '../src/backends/index.js';
import { contentFromProviderDescriptor, documentStoreOver, fromProviderDescriptor, optionFieldsOf } from '../src/providers/index.js';

/** The provider with its conditional writes hidden: the revision-field path. */
const unversioned = (p: DataProvider<any>): DataProvider<any> => {
  const { getVersioned: _g, updateIfVersion: _u, deleteIfVersion: _d, ...rest } = p;
  return { ...rest, getCapabilities: () => ({ ...p.getCapabilities!(), versioned: false }) };
};

/** A stand-in S3 client: `send` is never called here (the records are an in-memory provider it carries). */
const fakeS3 = (records: DataProvider<any>) => ({ client: { send: async (_command: string) => {}, records }, records });
const s3Like = defineProviderDescriptor({
  name: 's3',
  label: 'S3 (JSON)',
  source: { module: '@zodal/store-s3', export: 'descriptor' },
  runtime: 'any',
  options: z.object({
    client: z.custom<{ send: (c: string) => Promise<void>; records: DataProvider<any> }>((v) => typeof (v as { send?: unknown } | null)?.send === 'function'),
    bucket: z.string().min(1).meta({ description: 'S3 bucket name.' }),
    prefix: z.string().optional(),
    accessToken: z.string().optional(),
    searchFields: z.array(z.string()).optional(),
  }),
  create: (o) => (o.client as unknown as { records: DataProvider<any> }).records,
});

describe('fromProviderDescriptor: the descriptor is the single source for its options', () => {
  it('derives the form fields from the schema: live options left out, secrets marked, types and required said', () => {
    expect(optionFieldsOf(s3Like)).toEqual([
      { name: 'bucket', label: 'Bucket', type: 'string', required: true, description: 'S3 bucket name.' },
      { name: 'prefix', label: 'Prefix', type: 'string' },
      { name: 'accessToken', label: 'Access token', type: 'string', secret: true },
      { name: 'searchFields', label: 'Search fields', type: 'json' },
    ]);
    const adapted = fromProviderDescriptor(s3Like);
    expect(adapted.fields).toEqual(optionFieldsOf(s3Like));
    expect(adapted.runtimes).toEqual(['any']);
  });

  it('is listed only when every required live option is in env.live, under its own name', () => {
    const catalog = createBackendCatalog<BackendDescriptor<any>>((d) => d.name);
    catalog.register(fromProviderDescriptor(s3Like));
    expect(listBackends(catalog, {}).map((d) => d.name)).toEqual([]);
    expect(listBackends(catalog, { live: { other: { client: fakeS3(createInMemoryProvider([])).client } } })).toEqual([]);
    expect(listBackends(catalog, { live: { s3: { client: fakeS3(createInMemoryProvider([])).client } } }).map((d) => d.name)).toEqual(['s3']);
  });

  it('refuses a live option passed as data, an unknown option, and a missing client, naming each', async () => {
    const catalog = defaultBackends();
    catalog.register(fromProviderDescriptor(s3Like));
    const live = { live: { s3: { client: fakeS3(createInMemoryProvider([])).client } } };
    await expect(createBackend(catalog, 's3', { bucket: 'b', client: {} }, live)).rejects.toThrow(/client is a live option.*env\.live\.s3/);
    await expect(createBackend(catalog, 's3', { bucket: 'b', bucketName: 'x' }, live)).rejects.toThrow(/unknown option bucketName; the options are: bucket, prefix, accessToken, searchFields/);
    await expect(createBackend(catalog, 's3', { bucket: 'b' }, {})).rejects.toThrow(/not available in this environment/);
    await expect(fromProviderDescriptor(s3Like).create({ bucket: 'b' }, {})).rejects.toThrow(/needs client in code: pass env\.live\.s3\.client/);
  });

  it('validates through the descriptor, and an error never carries a secret value', async () => {
    const catalog = defaultBackends();
    catalog.register(fromProviderDescriptor(s3Like));
    const live = { live: { s3: { client: fakeS3(createInMemoryProvider([])).client } } };
    const failure = await createBackend(catalog, 's3', { bucket: '', accessToken: 'tok-very-secret-123' }, live).catch((e: Error) => e);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toMatch(/bucket/);
    expect((failure as Error).message).not.toContain('tok-very-secret-123');
  });

  it('keeps the document in one record and gives it back; a second store over the same records sees it', async () => {
    const { client, records } = fakeS3(createInMemoryProvider([]));
    const catalog = defaultBackends();
    catalog.register(fromProviderDescriptor(s3Like, { documentId: 'library' }));
    const env = { live: { s3: { client } } };
    const store = await createBackend(catalog, 's3', { bucket: 'b' }, env);
    expect(store.conflicts).toBe('atomic'); // the in-memory provider has conditional writes
    expect(await store.load()).toBeUndefined();
    const doc = { records: [{ id: 'a' }], spaces: {} };
    await store.save(doc);
    doc.records.push({ id: 'b' });
    expect(await store.load()).toEqual({ records: [{ id: 'a' }], spaces: {} });
    expect((await records.getOne('library')).document).toEqual({ records: [{ id: 'a' }], spaces: {} });
    const again = await createBackend(catalog, 's3', { bucket: 'b' }, env);
    expect(await again.load()).toEqual({ records: [{ id: 'a' }], spaces: {} });
  });

  it("uses the provider options' idField for the record", async () => {
    const adapted = fromProviderDescriptor(inMemoryDescriptor);
    const store = await adapted.create(adapted.parse({ idField: 'key' }), {});
    await store.load();
    await store.save({ v: 1 });
    expect(await store.load()).toEqual({ v: 1 });
  });
});

describe.each([
  ['versioned (conditional writes)', (p: DataProvider<any>) => p, 'atomic'],
  ['unversioned (a revision field)', unversioned, 'between-saves'],
] as const)('documentStoreOver: %s', (_label, wrap, mode) => {
  it('says how it catches a stale writer', () => {
    expect(documentStoreOver(wrap(createInMemoryProvider([]))).conflicts).toBe(mode);
  });

  it('refuses a writer holding a stale copy, and lets it write once it has read again', async () => {
    const provider = wrap(createInMemoryProvider([]));
    const first = documentStoreOver(provider);
    await first.load();
    await first.save({ v: 1 });
    const second = documentStoreOver(provider);
    expect(await second.load()).toEqual({ v: 1 });
    await second.save({ v: 2 });
    await expect(first.save({ v: 3 })).rejects.toBeInstanceOf(BackendConflictError);
    expect(await documentStoreOver(provider).load()).toEqual({ v: 2 });
    await first.load();
    await first.save({ v: 3 });
    expect(await documentStoreOver(provider).load()).toEqual({ v: 3 });
  });

  it('two writers that both saw nothing: the second create is refused', async () => {
    const provider = wrap(createInMemoryProvider([]));
    const first = documentStoreOver(provider);
    const second = documentStoreOver(provider);
    await first.load();
    await second.load();
    await first.save({ v: 1 });
    await expect(second.save({ v: 2 })).rejects.toBeInstanceOf(BackendConflictError);
  });

  it('a record deleted since it was read is a conflict, not a silent re-create', async () => {
    const provider = wrap(createInMemoryProvider([]));
    const store = documentStoreOver(provider);
    await store.load();
    await store.save({ v: 1 });
    await provider.delete('polytag');
    await expect(store.save({ v: 2 })).rejects.toBeInstanceOf(BackendConflictError);
  });

  it('a store that never read writes over what is there', async () => {
    const provider = wrap(createInMemoryProvider([{ id: 'polytag', document: { v: 0 } }]));
    await documentStoreOver(provider).save({ v: 1 });
    expect(await documentStoreOver(provider).load()).toEqual({ v: 1 });
  });

  it('keeps other fields of the record, and a record with no document loads as nothing stored yet', async () => {
    const provider = wrap(createInMemoryProvider([{ id: 'polytag', owner: 'me' }]));
    const store = documentStoreOver(provider);
    expect(await store.load()).toBeUndefined();
    await store.save({ v: 1 });
    expect(await provider.getOne('polytag')).toMatchObject({ owner: 'me', document: { v: 1 } });
  });

  it('reports a read that fails for another reason than a missing record', async () => {
    const provider = wrap(createInMemoryProvider([{ id: 'polytag', document: { v: 0 } }]));
    const broken = { ...provider, getOne: async () => Promise.reject(new Error('network down')), getVersioned: async () => Promise.reject(new Error('network down')) };
    await expect(documentStoreOver(broken).load()).rejects.toThrow(/cannot read the record "polytag": network down/);
  });
});

describe('contentFromProviderDescriptor: a zodal blob provider is a content store as it is', () => {
  const blobDescriptor = defineProviderDescriptor({
    name: 'blobs',
    label: 'In-memory blobs',
    source: { module: '@zodal/store', export: 'createInMemoryBlobProvider' },
    runtime: 'any',
    options: z.object({}),
    create: () => createInMemoryBlobProvider([]),
  });

  it('stores and reads content by record id and field', async () => {
    const adapted = contentFromProviderDescriptor(blobDescriptor);
    const content = await adapted.create(adapted.parse({}), {});
    const ref = await content.setContent('d1', 'body', 'hello', { mimeType: 'text/plain' });
    expect(ref).toMatchObject({ _tag: 'ContentRef', itemId: 'd1', field: 'body', mimeType: 'text/plain' });
    const got = (await content.getContent('d1', 'body')) as Blob;
    expect(await got.text()).toBe('hello');
    expect(await content.headContent!('d1', 'none')).toBeNull();
  });

  it('refuses a provider with no content methods', async () => {
    const adapted = contentFromProviderDescriptor(inMemoryDescriptor);
    await expect(adapted.create(adapted.parse({}), {})).rejects.toThrow(/no content methods/);
  });
});

describe('the review of PR (i2mint/polytag#2): regressions', () => {
  it.each([
    ['versioned', (p: DataProvider<any>) => p],
    ['unversioned', unversioned],
  ] as const)('%s: a writer whose create was overtaken (another loaded and saved before it read back) is refused next time', async (_label, wrap) => {
    const raw = wrap(createInMemoryProvider([]));
    let between: (() => Promise<void>) | undefined;
    const racing: DataProvider<any> = {
      ...raw,
      create: async (d) => {
        const made = await raw.create(d);
        const run = between;
        between = undefined;
        await run?.();
        return made;
      },
    };
    const a = documentStoreOver(racing);
    const b = documentStoreOver(raw);
    between = async () => {
      await b.load();
      await b.save({ v: 'B' });
    };
    await a.load();
    await a.save({ v: 'A1' });
    await expect(a.save({ v: 'A2' })).rejects.toBeInstanceOf(BackendConflictError);
    expect(await documentStoreOver(raw).load()).toEqual({ v: 'B' });
  });

  it("uses the validated options' idField (its default applied), or the adapter's own idField", async () => {
    const withDefault = defineProviderDescriptor({
      name: 'keyed',
      label: 'keyed',
      source: { module: 'test', export: 'keyed' },
      runtime: 'any',
      options: z.object({ idField: z.string().default('key') }),
      create: (o) => createInMemoryProvider([], { idField: o.idField }),
    });
    const a = fromProviderDescriptor(withDefault);
    const store = await a.create(a.parse({}), {});
    await store.load();
    await store.save({ v: 1 });
    expect(await store.load()).toEqual({ v: 1 });
    await store.save({ v: 2 });
    expect(await store.load()).toEqual({ v: 2 });

    const primary = defineProviderDescriptor({
      name: 'pk',
      label: 'pk',
      source: { module: 'test', export: 'pk' },
      runtime: 'any',
      options: z.object({ primaryKey: z.string() }),
      create: (o) => createInMemoryProvider([], { idField: o.primaryKey }),
    });
    const b = fromProviderDescriptor(primary, { idField: 'pk' });
    const other = await b.create(b.parse({ primaryKey: 'pk' }), {});
    await other.load();
    await other.save({ v: 1 });
    expect(await other.load()).toEqual({ v: 1 });
  });

  it('refuses, when adapting, a descriptor whose live options sit inside other options', () => {
    expect(() => fromProviderDescriptor(bifurcatedDescriptor([s3Like]))).toThrow(/live options inside other options \(.*metadata.*client.*\).*'bifurcated'/);
  });

  it('a failed read is not "nothing stored" when the probe fails or the provider ignores the filter', async () => {
    const base = createInMemoryProvider([{ id: 'other', document: { v: 0 } }]);
    const failing = (getList: DataProvider<any>['getList']): DataProvider<any> => unversioned({ ...base, getOne: async () => Promise.reject(new Error('access denied')), getList });
    await expect(documentStoreOver(failing(async () => Promise.reject(new Error('cannot list')))).load()).rejects.toThrow(/cannot read the record "polytag": access denied/);
    await expect(documentStoreOver(failing(async () => base.getList({}))).load()).rejects.toThrow(/access denied/); // answers with another record: the filter was ignored
    expect(await documentStoreOver(failing(async () => ({ data: [], total: 0 }))).load()).toBeUndefined(); // an empty answer: absent
  });

  it('describes the field a person types: a pipe by its input, a literal by its value, a union with undefined as optional, a description inside optional', () => {
    const d = defineProviderDescriptor({
      name: 'shapes',
      label: 'shapes',
      source: { module: 'test', export: 'shapes' },
      runtime: 'any',
      options: z.object({
        upper: z.string().transform((x) => x.toUpperCase()),
        three: z.literal(3),
        maybe: z.union([z.string(), z.undefined()]),
        hinted: z.string().meta({ description: 'A hint.' }).optional(),
      }),
      create: () => createInMemoryProvider([]),
    });
    expect(optionFieldsOf(d)).toEqual([
      { name: 'upper', label: 'Upper', type: 'string', required: true },
      { name: 'three', label: 'Three', type: 'number', required: true },
      { name: 'maybe', label: 'Maybe', type: 'string' },
      { name: 'hinted', label: 'Hinted', type: 'string', description: 'A hint.' },
    ]);
  });

  it('an inherited property name is an unknown option, not a known one', () => {
    const a = fromProviderDescriptor(s3Like);
    expect(() => a.parse({ bucket: 'b', constructor: 1 })).toThrow(/unknown option constructor/);
    expect(() => a.parse(JSON.parse('{"bucket":"b","__proto__":{"x":1}}'))).toThrow(/unknown option __proto__/);
  });

  it('a record deleted and made again does not match a revision read before (unversioned)', async () => {
    const provider = unversioned(createInMemoryProvider([]));
    const a = documentStoreOver(provider);
    await a.load();
    await a.save({ v: 1 });
    await provider.delete('polytag');
    const c = documentStoreOver(provider);
    expect(await c.load()).toBeUndefined();
    await c.save({ v: 2 });
    await expect(a.save({ v: 3 })).rejects.toBeInstanceOf(BackendConflictError);
    expect(await documentStoreOver(provider).load()).toEqual({ v: 2 });
  });
});
