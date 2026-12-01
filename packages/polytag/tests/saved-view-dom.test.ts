// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { DEFAULT_VIEWS, createViewModel, renderLayout, type ViewConfig } from '../src/views/index.js';
import { GROUPS, ITEMS, memoryPort } from './support/memory-port.js';

const base = DEFAULT_VIEWS.find((v) => v.id === 'triage')!.config({ roles: {}, maxGroupsPerItem: null });

it('a broken triage source is not reported as all filed', () => {
  const view: ViewConfig = { ...base, layout: { kind: 'triage', source: { savedView: 'gone' } } };
  const model = createViewModel(memoryPort(structuredClone(ITEMS), structuredClone(GROUPS)), view, { savedViews: () => undefined });
  const el = document.createElement('div');
  document.body.append(el);
  renderLayout(el, model);
  expect(el.textContent).not.toMatch(/All filed/);
  expect(el.textContent).toMatch(/gone/);
  expect(el.querySelector('[data-problem]')!.getAttribute('role')).toBe('alert');
  expect(el.querySelector('[data-live]')!.textContent).toMatch(/Cannot triage/);
});
