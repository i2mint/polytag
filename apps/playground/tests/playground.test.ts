/** The playground in a DOM: every sample reads, the sections fill in, a backend can be picked, the export shows its loss, the code is shown. */
import { describe, expect, it } from 'vitest';
import { mountPlayground } from '../src/playground.js';
import { SAMPLES } from '../src/samples.js';

const mount = async (text?: string, url?: string) => {
  document.body.replaceChildren(); // ids are unique per document: a root left by an earlier test would shadow this one
  const root = document.createElement('main');
  document.body.append(root);
  const app = mountPlayground(root, { debounceMs: 0, env: { storage: window.localStorage, fetch: (async () => ({ status: 404, ok: false, text: async () => '' })) as never }, ...(url ? { url } : {}) });
  await app.ready();
  if (text !== undefined) {
    const area = root.querySelector<HTMLTextAreaElement>('#data-text')!;
    area.value = text;
    area.dispatchEvent(new Event('input'));
    await new Promise((r) => setTimeout(r, 10));
    await app.ready();
  }
  return { root, app };
};
const settle = () => new Promise((r) => setTimeout(r, 30));

describe('playground', () => {
  it('opens on the first sample: how it was read, a view menu, an export and the code', async () => {
    const { root, app } = await mount();
    expect(root.querySelector('.status')!.textContent).toMatch(/Read as json \/ tags-array/);
    expect(root.querySelector('.evidence')).not.toBeNull();
    expect(root.querySelectorAll('.menu button').length).toBeGreaterThan(1);
    expect(root.querySelector('#h-export')).not.toBeNull();
    expect(root.querySelector<HTMLElement>('#h-code ~ pre')!.textContent).toContain('polytag(');
    expect(root.querySelector('.live')!.children.length).toBeGreaterThan(0);
    app.destroy();
  });

  it.each(SAMPLES)('the sample "$id" reads without errors', async ({ text, filename }) => {
    const { readText } = await import('polytag');
    const read = await readText(text, { filename });
    expect(read.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(read.ok).toBe(true);
  });

  it('data that cannot be read says so and stops, with no view', async () => {
    const { root, app } = await mount('{"oops": ');
    expect(root.querySelector('.status')!.textContent).toMatch(/Fix the problems|Problem/);
    expect(root.querySelector('.menu')).toBeNull();
    expect(root.querySelector('.live [data-live-note]')!.textContent).toMatch(/Fix the data in step 1/);
    app.destroy();
  });

  it('an in-memory backend carries a persistent notice; a browser backend persists the data', async () => {
    const { root, app } = await mount();
    expect(root.querySelector('[role=note]')!.textContent).toMatch(/lost when this tab closes/);
    const sel = root.querySelector<HTMLSelectElement>('#backend-name')!;
    expect([...sel.options].map((o) => o.value)).toContain('localStorage');
    sel.value = 'localStorage';
    sel.dispatchEvent(new Event('change'));
    await settle();
    await app.ready();
    expect(root.querySelector('[role=note]')).toBeNull();
    expect(root.querySelector('#bk-storageKey')).not.toBeNull();
    app.destroy();
  });

  it('the export shows what a shape loses before anything is downloaded', async () => {
    const { root, app } = await mount(SAMPLES.find((s) => s.id === 'members-json')!.text);
    const sel = root.querySelector<HTMLSelectElement>('#export-grammar')!;
    const lossy = [...sel.options].find((o) => /loses [1-9]/.test(o.textContent ?? ''));
    expect(lossy, 'a polyhierarchy has a grammar that cannot hold it').toBeDefined();
    sel.value = lossy!.value;
    sel.dispatchEvent(new Event('change'));
    await settle();
    expect(root.querySelector('.loss li')).not.toBeNull();
    app.destroy();
  });

  it('a view the data cannot support is greyed out with its reason', async () => {
    const { root, app } = await mount();
    const off = [...root.querySelectorAll('.menu li')].find((li) => li.getAttribute('data-enabled') === 'false');
    expect(off?.querySelector('.why')?.textContent?.length).toBeGreaterThan(3);
    expect(off!.querySelector('button')!.getAttribute('aria-disabled')).toBe('true');
    app.destroy();
  });

  it('importing into a backend that already holds data shows the plan first, and writes only when asked', async () => {
    const held = { records: [{ id: 'zzz', label: 'Already here' }], spaces: { groups: { nodes: [{ id: 'zzz' }, { id: 'old-tag' }], edges: [{ id: 'contains:old-tag/zzz', parent: 'old-tag', child: 'zzz', kind: 'contains' }] } } };
    window.localStorage.setItem('held', JSON.stringify(held));
    const { root, app } = await mount();
    const sel = root.querySelector<HTMLSelectElement>('#backend-name')!;
    sel.value = 'localStorage';
    sel.dispatchEvent(new Event('change'));
    await settle();
    const key = root.querySelector<HTMLInputElement>('#bk-storageKey')!;
    key.value = 'held';
    key.dispatchEvent(new Event('change'));
    await settle();
    await app.ready();
    const plan = root.querySelector('.import-plan')!;
    expect(plan.textContent).toMatch(/already holds 1 items/);
    expect(plan.textContent).toMatch(/Nothing is written until you import/);
    expect(JSON.parse(window.localStorage.getItem('held')!)).toEqual(held); // looking wrote nothing
    plan.querySelector<HTMLButtonElement>('button')!.click();
    await settle();
    await app.ready();
    const after = JSON.parse(window.localStorage.getItem('held')!);
    expect(after.records.map((r: { id: string }) => r.id)).toContain('zzz'); // what was there stays
    expect(after.records.length).toBeGreaterThan(1); // and the pasted data is added
    app.destroy();
  });

  const pickHeld = async (held: unknown, key = 'held2', text?: string) => {
    window.localStorage.setItem(key, JSON.stringify(held));
    const m = await mount(text);
    const sel = m.root.querySelector<HTMLSelectElement>('#backend-name')!;
    sel.value = 'localStorage';
    sel.dispatchEvent(new Event('change'));
    await settle();
    const input = m.root.querySelector<HTMLInputElement>('#bk-storageKey')!;
    input.value = key;
    input.dispatchEvent(new Event('change'));
    await settle();
    await m.app.ready();
    return { ...m, key };
  };

  it('what differs is counted once, listed, and settled by the policy chosen; a backend holding only groups still gets a plan', async () => {
    const id = 'a';
    const held = { records: [{ id, label: 'Another label' }], spaces: { groups: { nodes: [{ id }], edges: [] } } };
    const { root, app, key } = await pickHeld(held, 'held-conflict', JSON.stringify([{ id: 'a', label: 'Mine', tags: ['t'] }, { id: 'b', label: 'B', tags: [] }]));
    const plan = root.querySelector('.import-plan')!;
    expect(plan.querySelector('h3')!.id).toBe('h-import');
    expect(plan.textContent).toMatch(/differ from what is there/);
    expect(plan.querySelector(`li[data-action="conflict"]`)!.textContent).toContain(`items: conflict ${id} (label)`);
    const policy = plan.querySelector<HTMLSelectElement>('#import-policy')!;
    policy.value = 'update';
    policy.dispatchEvent(new Event('change'));
    plan.querySelector<HTMLButtonElement>('button')!.click();
    await settle();
    await app.ready();
    expect(JSON.parse(window.localStorage.getItem(key)!).records.find((r: { id: string }) => r.id === id).label).toBe('Mine');
    app.destroy();
    const groupsOnly = await pickHeld({ records: [], spaces: { groups: { nodes: [{ id: 'g' }], edges: [] } } }, 'held-groups');
    expect(groupsOnly.root.querySelector('.import-plan')!.textContent).toMatch(/already holds 0 items/);
    groupsOnly.app.destroy();
  });

  it('a change made to the backend after the plan was shown is refused, not overwritten', async () => {
    const { root, app, key } = await pickHeld({ records: [{ id: 'zzz' }], spaces: { groups: { nodes: [{ id: 'zzz' }], edges: [] } } }, 'held-race');
    const elsewhere = JSON.stringify({ records: [{ id: 'zzz' }, { id: 'other-tab' }], spaces: { groups: { nodes: [{ id: 'zzz' }, { id: 'other-tab' }], edges: [] } } });
    window.localStorage.setItem(key, elsewhere);
    root.querySelector<HTMLButtonElement>('.import-plan button')!.click();
    await settle();
    expect(window.localStorage.getItem(key)).toBe(elsewhere); // not overwritten
    expect(root.querySelector('.status')!.textContent).toMatch(/Not imported: .*changed elsewhere/);
    app.destroy();
  });

  it('the share link carries the choices, not the pasted data and no backend option; opening it restores them', async () => {
    const { root, app } = await mount();
    const sel = root.querySelector<HTMLSelectElement>('#backend-name')!;
    sel.value = 'http';
    sel.dispatchEvent(new Event('change'));
    await settle();
    const url = root.querySelector<HTMLInputElement>('#bk-url')!;
    url.value = 'https://example.org/secret-place';
    url.dispatchEvent(new Event('change'));
    await settle();
    await app.ready();
    const link = root.querySelector<HTMLInputElement>('#share-link')!.value;
    expect(link).toContain('#ptpg=');
    expect(decodeURIComponent(link)).not.toContain('secret-place');
    expect(root.querySelector('#h-share')!.parentElement!.textContent).toMatch(/Backend options you typed .* are not in the link/);
    app.destroy();
    const typed = await mount('[{"id":"private-thing","tags":["t"]}]');
    expect(typed.root.querySelector<HTMLInputElement>('#share-link')!.value).not.toContain('private-thing');
    expect(typed.root.querySelector('#h-share ~ p')!.textContent).toMatch(/not your data/);
    typed.app.destroy();
    // a link names a view and an export shape: those are restored; the backend it names is not opened for the person
    const { shareLink } = await import('../src/share.js');
    const made = shareLink({ sample: 'members-yaml', view: 'faceted', exportFormat: 'yaml', backend: 'localStorage' }, 'https://example.org/p/').url;
    const opened = await mount(undefined, made);
    expect(opened.root.querySelector<HTMLSelectElement>('#export-format')!.value).toBe('yaml');
    expect(opened.root.querySelector('.menu [aria-pressed="true"]')!.textContent).toMatch(/Faceted/);
    expect(opened.root.querySelector<HTMLSelectElement>('#backend-name')!.value).toBe('inMemory');
    expect(opened.root.querySelector('.status')!.textContent).toMatch(/Not used from the link: backend "localStorage" \(a link never opens stored data/);
    opened.app.destroy();
  });

  it('a link that names what this data cannot use never locks the page: the default view and export come back, with a note', async () => {
    const { shareLink } = await import('../src/share.js');
    const url = shareLink({ sample: 'no-such-sample', format: 'no-such-format', view: 'board', exportFormat: 'csv', exportGrammar: 'nested' }, 'https://example.org/p/').url;
    const { root, app } = await mount(undefined, url);
    const status = root.querySelector('.status')!.textContent!;
    expect(status).toMatch(/Read as json/);
    expect(status).toMatch(/The view "board" is not available for this data; showing the default/);
    expect(status).toMatch(/Not used from the link: sample "no-such-sample"; format "no-such-format"/);
    expect(root.querySelector('.menu')).not.toBeNull();
    expect(root.querySelector('#h-export')).not.toBeNull();
    expect(root.querySelector('.live')!.children.length).toBeGreaterThan(0);
    expect(root.querySelector<HTMLSelectElement>('#export-grammar')!.value).toBe('best'); // csv cannot hold 'nested': not kept
    app.destroy();
  });
});

describe('playground: a zip or a folder', () => {
  it('a zip with one data file is read at once; one with several offers the choice', async () => {
    const { strToU8, zipSync } = await import('fflate');
    const send = async (root: HTMLElement, id: string, files: File[]) => {
      const input = root.querySelector<HTMLInputElement>(id)!;
      Object.defineProperty(input, 'files', { value: files, configurable: true });
      input.dispatchEvent(new Event('change'));
      await new Promise((r) => setTimeout(r, 60));
    };
    const { root, app } = await mount();
    const one = new File([zipSync({ 'pack/data.json': strToU8('[{"id":"zipped-item","tags":["from-zip"]}]'), 'pack/readme.md': strToU8('x') })], 'pack.zip');
    await send(root, '#data-file', [one]);
    await app.ready();
    expect(root.querySelector<HTMLTextAreaElement>('#data-text')!.value).toContain('zipped-item');
    expect(root.querySelector('.status')!.textContent).toMatch(/Read as json/);
    const two = new File([zipSync({ 'a.json': strToU8('[{"id":"first","tags":[]}]'), 'b.json': strToU8('[{"id":"second","tags":[]}]') })], 'two.zip');
    await send(root, '#data-file', [two]);
    const pick = root.querySelector<HTMLSelectElement>('#data-entry')!;
    expect(pick.options.length).toBe(2);
    expect(pick.closest('label')!.hidden).toBe(false);
    pick.value = '1';
    pick.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, 60));
    expect(root.querySelector<HTMLTextAreaElement>('#data-text')!.value).toContain('second');
    const none = new File([zipSync({ 'readme.md': strToU8('x') })], 'none.zip');
    await send(root, '#data-file', [none]);
    expect(root.querySelector('.status')!.textContent).toMatch(/No file in a format polytag reads/);
    await send(root, '#data-file', [new File(['not a zip'], 'bad.zip')]);
    expect(root.querySelector('.status')!.textContent).toMatch(/Not read: this is not a zip/);
    app.destroy();
  });

  it('a folder is listed by relative path and one file is read', async () => {
    const { root, app } = await mount();
    const f = Object.assign(new File(['[{"id":"from-folder","tags":[]}]'], 'm.json'), { webkitRelativePath: 'docs/d1/m.json' });
    const input = root.querySelector<HTMLInputElement>('#data-folder')!;
    Object.defineProperty(input, 'files', { value: [f], configurable: true });
    input.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, 60));
    await app.ready();
    expect(root.querySelector<HTMLTextAreaElement>('#data-text')!.value).toContain('from-folder');
    app.destroy();
  });
});

describe('playground: the backend event log', () => {
  it('shows what a stored backend was asked to do, and says nothing for the in-memory one', async () => {
    const { root, app } = await mount();
    expect(root.querySelector('#h-log')).toBeNull();
    const sel = root.querySelector<HTMLSelectElement>('#backend-name')!;
    sel.value = 'localStorage';
    sel.dispatchEvent(new Event('change'));
    await settle();
    const key = root.querySelector<HTMLInputElement>('#bk-storageKey')!;
    key.value = 'log-test';
    key.dispatchEvent(new Event('change'));
    await settle();
    await app.ready();
    const log = root.querySelector('[aria-label="Backend events"]')!;
    expect(log.textContent).toMatch(/read .*: /);
    root.querySelector<HTMLButtonElement>('.event-log button')!.click();
    expect(root.querySelector<HTMLElement>('.event-log .none')!.hidden).toBe(false);
    expect(root.querySelector('[aria-label="Backend events"]')).toBe(log); // updated in place, not rebuilt
    sel.value = 'inMemory';
    sel.dispatchEvent(new Event('change'));
    await settle();
    expect(root.querySelector('#h-log')).toBeNull(); // nothing to report for the in-memory backend
    app.destroy();
  });
});

describe('playground: sections with nothing to say take no room', () => {
  it('the import plan and the log are empty elements (so the stylesheet hides them) for the in-memory backend', async () => {
    const { root, app } = await mount();
    for (const sel of ['.import-plan', '.event-log']) expect(root.querySelector(sel)?.childNodes.length ?? 0).toBe(0);
    app.destroy();
  });
});

describe('design review follow-up (#63)', () => {
  it('your data: the textarea first, then one Upload control (a file or a zip, or a folder) and the samples', async () => {
    const { root, app } = await mount();
    const box = root.querySelector('[aria-labelledby="h-data"]')!;
    const order = [...box.querySelectorAll('#data-text, [data-upload], #data-sample')].map((n) => n.id || 'upload');
    expect(order).toEqual(['data-text', 'upload', 'data-sample']);
    expect(box.querySelectorAll('input[type="file"]:not([hidden])')).toHaveLength(0);
    const clicked: string[] = [];
    for (const id of ['data-file', 'data-folder']) root.querySelector<HTMLInputElement>(`#${id}`)!.click = () => void clicked.push(id);
    root.querySelector<HTMLButtonElement>('[data-upload-file]')!.click();
    root.querySelector<HTMLButtonElement>('[data-upload-folder]')!.click();
    expect(clicked).toEqual(['data-file', 'data-folder']);
    app.destroy();
  });

  it('share: Copy link is the primary action and says Copied on the button', async () => {
    const { root, app } = await mount();
    const writes: string[] = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => void writes.push(t) } });
    const copy = root.querySelector<HTMLButtonElement>('[data-copy-link]')!;
    expect(copy.classList.contains('primary')).toBe(true);
    copy.click();
    await settle();
    expect(writes).toHaveLength(1);
    expect(copy.textContent).toBe('Copied');
    app.destroy();
  });

  it('the Upload menu closes on Escape and on a press outside it', async () => {
    const { root, app } = await mount();
    const menu = root.querySelector<HTMLDetailsElement>('[data-upload]')!;
    menu.open = true;
    menu.querySelector('button')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(menu.open).toBe(false);
    menu.open = true;
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(menu.open).toBe(false);
    app.destroy();
  });
});
