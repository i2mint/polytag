/** The playground in a DOM: every sample reads, the sections fill in, a backend can be picked, the export shows its loss, the code is shown. */
import { describe, expect, it } from 'vitest';
import { mountPlayground } from '../src/playground.js';
import { SAMPLES } from '../src/samples.js';

const mount = async (text?: string) => {
  document.body.replaceChildren(); // ids are unique per document: a root left by an earlier test would shadow this one
  const root = document.createElement('main');
  document.body.append(root);
  const app = mountPlayground(root, { debounceMs: 0, env: { storage: window.localStorage } });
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
});
