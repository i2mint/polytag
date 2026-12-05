/**
 * The playground (i2mint/polytag#5): paste or upload data, see how polytag read it, pick a backend
 * and a view, do CRUD in the live view, export in any grammar with the loss report shown first,
 * and copy the code that reproduces the app. Everything is polytag's own: `readText` (detection),
 * `polytag()` (the facade), the backend catalog, the view menu, `exportChoices` / `writeText`.
 * Nothing here parses, validates or writes a format itself.
 *
 * `mountPlayground(root)` is the whole app (so a test can run it in a DOM); `main.ts` calls it.
 */
import { applySeedImport, createGrammarRegistry, exportChoices, planSeedImport, polytag, readText, writeText, type CollectionSeed, type PolytagApp, type ReadResult } from 'polytag';
import { GAP_MESSAGES } from 'polytag/views';
import { createBackend, defaultBackends, listBackends, type BackendDescriptor, type BackendEnv, type DocumentStore } from 'polytag/backends';
import { createFormatRegistry } from 'polytag/formats';
import { SAMPLES } from './samples.js';
import { createEventLog, logged } from './event-log.js';
import { fromFolder, fromZip, type Entry } from './archive.js';
import { readShared, shareLink, type SharedConfig } from './share.js';

export interface PlaygroundOptions {
  /** Where the browser backends keep data. Default `window.localStorage` and `fetch`. */
  readonly env?: BackendEnv;
  /** Milliseconds to wait after typing before reading again. Default 250. */
  readonly debounceMs?: number;
  /** The address the playground was opened at (it may carry a share link). Default: the page's. */
  readonly url?: string;
}

interface State {
  text: string;
  filename: string | undefined;
  format: string; // 'auto' or a format id
  grammar: string; // 'auto' or a grammar id
  backend: string;
  backendOptions: Record<string, unknown>;
  view: string; // 'auto' or a menu id
  exportFormat: string;
  exportGrammar: string; // 'best' or a grammar id
  /** The id of the sample the text still is (unedited), else undefined: only that can go into a link. */
  sample: string | undefined;
}

type Child = Node | string | null | undefined | false;

/** A tiny element builder: tag, attributes (`on*` are listeners, `class`, the rest attributes), children. */
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'value') (el as unknown as { value: string }).value = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

/** Replace an element's children, skipping the nulls of conditional parts. */
const fill = (el: Element, ...children: Child[]): void => el.replaceChildren(...(children.filter(Boolean) as (Node | string)[]));

/** Text from outside (a link) as it may appear on the page: short, on one line. */
const shown = (x: string): string => JSON.stringify(x.length > 40 ? `${x.slice(0, 40)}…` : x);

/** How long Copy link says Copied. */
const COPIED_MS = 2000;
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Run `fn`, marking `button` pending (and ignoring repeats) until it settles: the acknowledgement is at once, on the button. */
function pending(button: HTMLElement, fn: () => Promise<void> | void, onError: (e: unknown) => void = () => {}): () => void {
  return () => {
    if (button.getAttribute('aria-busy') === 'true') return;
    button.setAttribute('aria-busy', 'true');
    Promise.resolve()
      .then(fn)
      .catch(onError)
      .finally(() => button.removeAttribute('aria-busy'));
  };
}

export function mountPlayground(root: HTMLElement, options: PlaygroundOptions = {}): { destroy(): void; ready(): Promise<void> } {
  const eventLog = createEventLog();
  const env: BackendEnv = logged(options.env ?? { storage: typeof localStorage === 'undefined' ? undefined : localStorage, fetch: typeof fetch === 'undefined' ? undefined : fetch.bind(globalThis) }, eventLog);
  const catalog = defaultBackends();
  const backends = (): BackendDescriptor<any>[] => listBackends(catalog, env, { runtime: 'browser' });
  const formats = createFormatRegistry().list();
  const grammars = createGrammarRegistry().list();
  const debounceMs = options.debounceMs ?? 250;

  const first = SAMPLES[0]!;
  const state: State = { text: first.text, filename: first.filename, format: 'auto', grammar: 'auto', backend: 'inMemory', backendOptions: {}, view: 'auto', exportFormat: 'json', exportGrammar: 'best', sample: first.id };

  let run = 0; // the latest refresh wins
  let hint = ''; // what the last folder or zip upload has to say, shown after the read
  let current: { destroy(): void } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let idle: Promise<void> = Promise.resolve();

  const status = h('p', { role: 'status', 'aria-live': 'polite', class: 'status' });
  const dataBox = h('section', { 'aria-labelledby': 'h-data' });
  const readBox = h('section', { 'aria-labelledby': 'h-read' });
  const backendBox = h('section', { 'aria-labelledby': 'h-backend' });
  const logBox = h('section', { class: 'event-log', 'aria-labelledby': 'h-log' });
  const importBox = h('section', { class: 'import-plan', 'aria-labelledby': 'h-import' });
  const viewBox = h('section', { class: 'wide', 'aria-labelledby': 'h-view' });
  const liveBox = h('div', { class: 'live', 'aria-label': 'The live view' });
  const exportBox = h('section', { class: 'wide', 'aria-labelledby': 'h-export' });
  const codeBox = h('section', { class: 'wide', 'aria-labelledby': 'h-code' });
  const shareBox = h('section', { 'aria-labelledby': 'h-share' });
  fill(root,
    h('header', {}, h('h1', {}, 'polytag playground'), h('p', {}, 'Paste tagged data, try it in a view, take it away in any shape. It stays in this browser.')),
    status,
    dataBox,
    readBox,
    backendBox,
    importBox,
    logBox,
    viewBox,
    h('section', { class: 'wide', 'aria-labelledby': 'h-live' }, h('h2', { id: 'h-live' }, '5. Try it'), liveBox),
    exportBox,
    codeBox,
    shareBox,
  );

  const heading = (id: string, text: string): HTMLElement => h('h2', { id }, text);

  const select = (label: string, value: string, choices: readonly (readonly [string, string])[], onChange: (v: string) => void, id: string): HTMLElement =>
    h(
      'label',
      { class: 'field', for: id },
      h('span', {}, label),
      h('select', { id, onchange: (e: Event) => onChange((e.target as HTMLSelectElement).value) }, ...choices.map(([v, l]) => h('option', { value: v, selected: v === value }, l))),
    );

  // ---- 1. data ------------------------------------------------------------------------------
  /** Lucide's chevron-down, inline (DESIGN.md: one icon set, never a text glyph): says the Upload control opens a menu. */
  const chevron = (): SVGSVGElement => {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', 'm6 9 6 6 6-6');
    svg.append(path);
    return svg;
  };
  let closeUploadOutside: ((e: Event) => void) | undefined;
  function drawData(): void {
    const area = h('textarea', { id: 'data-text', rows: '10', spellcheck: 'false', 'aria-label': 'Your data', oninput: (e: Event) => { state.text = (e.target as HTMLTextAreaElement).value; state.filename = undefined; state.sample = undefined; schedule(); } });
    area.value = state.text;
    const dataExtensions = new Set(formats.flatMap((f) => f.extensions));
    const isData = (path: string): boolean => dataExtensions.has(path.slice(path.lastIndexOf('.')).toLowerCase());
    const pick = h('select', { id: 'data-entry', onchange: async (e: Event) => { await load(entries[Number((e.target as HTMLSelectElement).value)]); } });
    const pickLabel = h('label', { class: 'field', for: 'data-entry', hidden: true }, h('span', {}, 'File to read'), pick);
    let entries: Entry[] = [];
    let reading = 0; // the latest choice wins, however long an earlier one takes
    const load = async (entry: Entry | undefined): Promise<void> => {
      if (!entry) return;
      const me = ++reading;
      try {
        const text = await entry.text();
        if (me !== reading) return;
        state.text = text;
        state.filename = entry.path.slice(entry.path.lastIndexOf('/') + 1);
        state.sample = undefined;
        area.value = state.text;
        schedule(0);
      } catch (err) {
        status.textContent = `Not read: ${message(err)}`;
      }
    };
    /** List the data files of a folder or zip; read the one there is, or let the person choose. */
    const offer = (list: Entry[] & { skipped: string[] }, what: string): void => {
      entries = list;
      pickLabel.hidden = list.length < 2;
      fill(pick, ...list.map((e, i) => h('option', { value: String(i) }, `${e.path} (${e.size} bytes)`)));
      const big = list.skipped.length ? ` ${list.skipped.length} too large to read here: ${list.skipped.slice(0, 3).map(shown).join(', ')}${list.skipped.length > 3 ? ', …' : ''}.` : '';
      hint = list.length > 1 ? ` ${list.length} data files in ${what}: the first is read, choose another above.${big}` : big;
      if (list.length === 0) status.textContent = `No file in a format polytag reads was found in ${what}.${big}`;
      else void load(list[0]);
    };
    const guarded = async (fn: () => Promise<void> | void): Promise<void> => {
      try { await fn(); } catch (err) { status.textContent = `Not read: ${message(err)}`; }
    };
    const file = h('input', {
      type: 'file',
      id: 'data-file',
      accept: ['.zip', ...dataExtensions].join(','),
      onchange: async (e: Event) => {
        const f = (e.target as HTMLInputElement).files?.[0];
        if (!f) return;
        if (/\.zip$/i.test(f.name)) return guarded(async () => offer(await fromZip(f, isData), f.name));
        entries = [];
        hint = '';
        reading++;
        pickLabel.hidden = true;
        state.text = await f.text();
        state.filename = f.name;
        state.sample = undefined;
        area.value = state.text;
        schedule(0);
      },
    });
    file.hidden = true;
    const folder = h('input', {
      type: 'file',
      id: 'data-folder',
      hidden: true,
      webkitdirectory: true,
      multiple: true,
      onchange: (e: Event) => { const files = [...((e.target as HTMLInputElement).files ?? [])]; if (files.length) void guarded(() => offer(fromFolder(files, isData), 'the folder')); },
    });
    // one Upload control (#63): a file or a zip, or a folder (a browser asks for one or the other, so two choices under it)
    const upload = h(
      'details',
      { class: 'upload', 'data-upload': '' },
      h('summary', {}, 'Upload', chevron()),
      h(
        'div',
        { class: 'upload-menu' },
        h('button', { type: 'button', 'data-upload-file': '', onclick: (e: Event) => { (e.currentTarget as HTMLElement).closest('details')!.open = false; file.click(); } }, 'A file or a zip…'),
        h('button', { type: 'button', 'data-upload-folder': '', onclick: (e: Event) => { (e.currentTarget as HTMLElement).closest('details')!.open = false; folder.click(); } }, 'A folder…'),
      ),
    );
    // a menu closes on Escape (focus back on its summary) and on a press outside it
    upload.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape' && upload.open) { upload.open = false; upload.querySelector('summary')!.focus(); }
    });
    closeUploadOutside = (e: Event) => {
      if (upload.open && !upload.contains(e.target as Node)) upload.open = false;
    };
    root.ownerDocument.addEventListener('pointerdown', closeUploadOutside);
    fill(dataBox,
      heading('h-data', '1. Your data'),
      h('label', { class: 'field', for: 'data-text' }, h('span', {}, 'Paste it here')),
      area,
      h(
        'div',
        { class: 'row data-sources' },
        upload,
        select('or start from a sample', '', [['', 'Choose a sample…'], ...SAMPLES.map((s) => [s.id, s.label] as const)], (id) => {
          const s = SAMPLES.find((x) => x.id === id);
          if (!s) return;
          Object.assign(state, { text: s.text, filename: s.filename, format: 'auto', grammar: 'auto', sample: s.id });
          area.value = s.text;
          schedule(0);
        }, 'data-sample'),
      ),
      file,
      folder,
      pickLabel,
    );
  }

  // ---- 2. how it was read -------------------------------------------------------------------
  function drawRead(read: ReadResult): void {
    const det = read.detection;
    const cands = det?.grammars ?? [];
    const evidence = cands.find((c) => c.grammar === read.grammar)?.evidence ?? [];
    const pv = cands.find((c) => c.grammar === read.grammar)?.preview;
    fill(readBox, 
      heading('h-read', '2. How it was read'),
      h('div', { class: 'row' },
        select('Format', state.format, [['auto', `Detected${read.format ? `: ${read.format}` : ''}`], ...formats.map((f) => [f.id, f.label] as const)], (v) => { state.format = v; state.grammar = 'auto'; schedule(0); }, 'read-format'),
        select('Grammar', state.grammar, [['auto', `Detected${read.grammar ? `: ${read.grammar}` : ''}`], ...grammars.map((g) => [g.id, g.label] as const)], (v) => { state.grammar = v; schedule(0); }, 'read-grammar'),
      ),
      evidence.length ? h('ul', { class: 'evidence', 'aria-label': 'Why this reading' }, ...evidence.map((e) => h('li', {}, e))) : null,
      det?.needsConfirmation ? h('p', { class: 'note' }, `Please check: ${det.reasons.join('; ')}.`) : null,
      pv ? h('p', { class: 'numbers' }, `${pv.items} items, ${pv.groups} groups, ${pv.edges} memberships; ${pv.multiParentItems} items in several groups.`) : null,
      read.diagnostics.length
        ? h('ul', { class: 'diagnostics', 'aria-label': 'Diagnostics' }, ...read.diagnostics.map((d) => h('li', { 'data-severity': d.severity }, `${d.severity}: ${d.message}`)))
        : h('p', { class: 'ok' }, read.ok ? 'No problems found.' : ''),
    );
  }

  // ---- 3. backend ---------------------------------------------------------------------------
  function drawBackend(): void {
    const d = catalog.get(state.backend);
    const fields = (d?.fields ?? []).map((f) => {
      const id = `bk-${f.name}`;
      const v = state.backendOptions[f.name];
      const input = h('input', {
        id,
        type: f.secret ? 'password' : f.type === 'number' ? 'number' : f.type === 'boolean' ? 'checkbox' : 'text',
        autocomplete: 'off',
        value: f.type === 'boolean' ? undefined : (v ?? ''),
        checked: f.type === 'boolean' ? Boolean(v) : undefined,
        onchange: (e: Event) => {
          const t = e.target as HTMLInputElement;
          state.backendOptions[f.name] = f.type === 'boolean' ? t.checked : f.type === 'number' ? (t.value === '' ? undefined : Number(t.value)) : t.value === '' ? undefined : t.value;
          schedule(0);
        },
      });
      return h('label', { class: 'field', for: id }, h('span', {}, `${f.label}${f.required ? ' *' : ''}${f.secret ? ' (kept only in this tab, never in the code or the link)' : ''}`), input);
    });
    fill(backendBox, 
      heading('h-backend', '3. Where it lives'),
      select('Backend', state.backend, backends().map((b) => [b.name, b.label] as const), (v) => { state.backend = v; state.backendOptions = {}; schedule(0); }, 'backend-name'),
      ...fields,
      state.backend === 'inMemory' ? h('p', { class: 'note', role: 'note' }, 'In memory: what you change here is lost when this tab closes. Pick a browser backend to keep it.') : null,
    );
  }

  // ---- 3b. the import plan: before anything is written into a backend that already holds data ----
  const isCollection = (x: unknown): x is CollectionSeed => {
    const o = x as { records?: unknown; spaces?: unknown } | null;
    return typeof o === 'object' && o !== null && Array.isArray(o.records) && typeof o.spaces === 'object' && o.spaces !== null;
  };
  /** What the backend holds is something to plan against: items, or any group structure. */
  const holdsData = (c: CollectionSeed): boolean => c.records.length > 0 || Object.values(c.spaces).some((s) => Array.isArray(s?.nodes) && s.nodes.length > 0);
  /**
   * Show what importing the data would do to what the backend holds, and offer to do it. `store` is
   * the store instance that loaded `stored`: it saves too, so a change made since is refused, not overwritten.
   */
  function drawImportPlan(incoming: CollectionSeed, stored: unknown, store: DocumentStore): void {
    if (!isCollection(stored) || !holdsData(stored)) return fill(importBox);
    const heading2 = h('h3', { id: 'h-import' }, 'Import plan');
    const plan = planSeedImport(stored, incoming);
    const { create, update, skip, conflict } = plan.summary;
    const holds = `The backend already holds ${stored.records.length} items.`;
    if (create + update + conflict === 0) return fill(importBox, heading2, h('p', { class: 'ok' }, `${holds} Your data adds nothing to them.`));
    let policy: 'skip' | 'update' = 'skip';
    const go = h('button', { type: 'button' }, 'Import into the backend');
    const report = (e: unknown): void => { status.textContent = `Problem: ${message(e)}`; };
    go.addEventListener('click', pending(go, async () => {
      try {
        const done = applySeedImport(stored, plan, { resolve: policy });
        if (!done.ok) { status.textContent = 'Some conflicts are not settled.'; return; }
        await store.save(done.seed); // the store that read `stored`: someone else's change since is a conflict
        status.textContent = `Imported: ${create} created, ${policy === 'update' ? update + conflict : 0} updated.`;
        schedule(0);
      } catch (e) {
        status.textContent = `Not imported: ${message(e)}`; // the plan stays: change the data or the backend to plan again
      }
    }, report));
    const changes = Object.entries({ items: plan.records, ...plan.spaces }).flatMap(([space, p]) => [...p.nodes, ...p.edges].filter((e) => e.action !== 'skip').map((e) => h('li', { 'data-action': e.action }, `${space}: ${e.action} ${e.id}${e.changes ? ` (${e.changes.join(', ')})` : ''}`)));
    fill(importBox,
      heading2,
      h('p', {}, `${holds} Importing your data would: create ${create}, update ${update}, leave ${skip} as they are${conflict ? `, and ${conflict} differ from what is there` : ''}. Nothing is written until you import.`),
      h('ul', { class: 'plan', 'aria-label': 'What would change' }, ...changes.slice(0, 40), changes.length > 40 ? h('li', {}, `…and ${changes.length - 40} more`) : null),
      conflict ? select('Where they differ', policy, [['skip', 'Keep what the backend has'], ['update', 'Take what you pasted']], (v) => { policy = v as 'skip' | 'update'; }, 'import-policy') : null,
      go,
    );
  }

  // ---- 4. view menu -------------------------------------------------------------------------
  function drawViews(app: PolytagApp): void {
    fill(viewBox, 
      heading('h-view', '4. How it looks'),
      h('ul', { class: 'menu' },
        ...app.viewMenu.map((m) =>
          h('li', { 'data-enabled': String(m.enabled) },
            h('button', { type: 'button', 'aria-pressed': String(app.viewId === m.id), 'aria-disabled': String(!m.enabled), onclick: () => { if (!m.enabled) return; state.view = m.id; schedule(0); } }, m.label),
            m.enabled ? null : h('span', { class: 'why' }, ` ${m.gaps.filter((g) => g.blocking).map((g) => GAP_MESSAGES[g.code]).join('; ')}`),
          ),
        ),
      ),
    );
  }

  // ---- 6. export ----------------------------------------------------------------------------
  async function drawExport(read: ReadResult): Promise<void> {
    const choices = exportChoices(read.space, { format: state.exportFormat });
    if (state.exportGrammar !== 'best' && !choices.some((c) => c.grammar === state.exportGrammar)) state.exportGrammar = 'best'; // a choice this data cannot be written in (a stale or foreign one) is not kept
    const chosen = state.exportGrammar === 'best' ? choices[0]?.grammar : state.exportGrammar;
    const out = chosen ? await writeText(read.space, { format: state.exportFormat, grammar: chosen }) : undefined;
    const summary = (c: (typeof choices)[number]): string => (c.loss.lossless ? 'lossless' : `loses ${c.loss.losses.filter((l) => l.severity !== 'encode').reduce((n, l) => n + l.count, 0)}`);
    const pre = h('pre', { class: 'out', tabindex: '0', 'aria-label': 'Exported text' }, out?.text ?? '');
    const copy = h('button', { type: 'button' }, 'Copy');
    copy.addEventListener('click', pending(copy, async () => { await navigator.clipboard.writeText(out?.text ?? ''); status.textContent = 'Copied.'; }, (e) => { status.textContent = `Not copied: ${message(e)}`; }));
    const save = h('button', { type: 'button' }, 'Download');
    save.addEventListener('click', () => {
      const url = URL.createObjectURL(new Blob([out?.text ?? ''], { type: 'text/plain' }));
      const a = h('a', { href: url, download: `polytag-export.${state.exportFormat}` });
      a.click();
      URL.revokeObjectURL(url);
    });
    fill(exportBox, 
      heading('h-export', '6. Take it away'),
      h('div', { class: 'row' },
        select('Format', state.exportFormat, formats.map((f) => [f.id, f.label] as const), (v) => { state.exportFormat = v; state.exportGrammar = 'best'; void drawExport(read); }, 'export-format'),
        select('Grammar', state.exportGrammar, [['best', 'Best (lossless first)'], ...choices.map((c) => [c.grammar, `${c.label}: ${summary(c)}`] as const)], (v) => { state.exportGrammar = v; void drawExport(read); }, 'export-grammar'),
      ),
      out?.loss.lossless ? h('p', { class: 'ok' }, 'Nothing is lost in this shape.') : h('ul', { class: 'loss', 'aria-label': 'What this shape loses' }, ...(out?.loss.losses ?? []).map((l) => h('li', { 'data-severity': l.severity }, `${l.severity}: ${l.message} (${l.count})`))),
      pre,
      h('p', {}, copy, ' ', save),
    );
  }

  // ---- 7. code ------------------------------------------------------------------------------
  function drawCode(app: PolytagApp): void {
    const code = app.toCode();
    const copy = h('button', { type: 'button' }, 'Copy code');
    copy.addEventListener('click', pending(copy, async () => { await navigator.clipboard.writeText(code); status.textContent = 'Copied.'; }, (e) => { status.textContent = `Not copied: ${message(e)}`; }));
    fill(codeBox, heading('h-code', '7. The code'), h('p', {}, 'This reproduces what you configured (secrets become environment variables, never values).'), h('pre', { class: 'out', tabindex: '0' }, code), copy);
  }

  // ---- the backend's event log ---------------------------------------------------------------
  // The section is built once and its list updated in place, so focus on Clear survives an autosave and a screen reader sees one log.
  const logList = h('ol', { class: 'log', role: 'log', 'aria-label': 'Backend events' });
  const logNone = h('p', { class: 'none' }, 'Nothing yet.');
  const logClear = h('button', { type: 'button', onclick: () => eventLog.clear() }, 'Clear');
  let logOn = false;
  function drawLog(): void {
    const events = eventLog.events;
    if (state.backend === 'inMemory') { logOn = false; return fill(logBox); } // the in-memory backend has nothing to report
    if (!logOn) { fill(logBox, heading('h-log', 'What the backend did'), logNone, logList, h('p', {}, logClear)); logOn = true; }
    logNone.hidden = events.length > 0;
    logClear.disabled = events.length === 0;
    fill(logList, ...events.slice(-20).map((e) => h('li', {}, `${new Date(e.at).toLocaleTimeString()} ${e.op} ${e.target}: ${e.result}`)));
  }
  eventLog.onChange(() => drawLog());

  // ---- 8. share ------------------------------------------------------------------------------
  const here = (): string => options.url ?? (typeof location === 'undefined' ? 'https://example.invalid/' : location.href);
  /** What a link would carry: the choices, no pasted data, no secret option. */
  function sharedNow(): SharedConfig {
    return {
      ...(state.sample ? { sample: state.sample } : {}),
      ...(state.format !== 'auto' ? { format: state.format } : {}),
      ...(state.grammar !== 'auto' ? { grammar: state.grammar } : {}),
      backend: state.backend,
      ...(state.view !== 'auto' ? { view: state.view } : {}),
      exportFormat: state.exportFormat,
      exportGrammar: state.exportGrammar,
    };
  }
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  function drawShare(): void {
    let link;
    try {
      link = shareLink(sharedNow(), here());
    } catch (e) {
      return fill(shareBox, heading('h-share', '8. Share this setup'), h('p', { class: 'note' }, `No link for this setup: ${message(e)}`));
    }
    const typed = Object.keys(state.backendOptions).length > 0;
    const box = h('input', { type: 'text', readonly: true, id: 'share-link', 'aria-label': 'Share link', value: link.url, onfocus: (e: Event) => (e.target as HTMLInputElement).select() });
    const copy = h('button', { type: 'button', class: 'primary', 'data-copy-link': '' }, 'Copy link');
    copy.addEventListener('click', pending(copy, async () => {
      await navigator.clipboard.writeText(link.url);
      status.textContent = 'Link copied.';
      copy.textContent = 'Copied'; // on the button pressed (the feedback principle), then back
      clearTimeout(copiedTimer); // a second press restarts it
      copiedTimer = setTimeout(() => { copy.textContent = 'Copy link'; }, COPIED_MS);
    }, (e) => { status.textContent = `Not copied: ${message(e)}`; }));
    fill(shareBox,
      heading('h-share', '8. Share this setup'),
      h('p', {}, state.sample ? 'The link carries your choices; the sample data comes from the playground itself.' : 'The link carries your choices, not your data: whoever opens it starts from the first sample and picks the same format, backend and view.'),
      typed ? h('p', { class: 'note' }, 'Backend options you typed (paths, addresses, credentials) are not in the link.') : null,
      link.tier === 'too-long' ? h('p', { class: 'note', role: 'alert' }, 'This setup is too long for a link.') : h('p', { class: 'row share-row' }, copy, box),
    );
  }

  // ---- the loop -----------------------------------------------------------------------------
  let lastBackend = state.backend;
  async function refresh(): Promise<void> {
    const me = ++run;
    if (state.backend !== lastBackend) { lastBackend = state.backend; eventLog.clear(); } // each backend's log is its own
    let fell: string | undefined;
    status.textContent = 'Reading…';
    status.setAttribute('aria-busy', 'true');
    try {
      const read = await readText(state.text, { ...(state.filename ? { filename: state.filename } : {}), ...(state.format !== 'auto' ? { format: state.format } : {}), ...(state.grammar !== 'auto' ? { grammar: state.grammar } : {}) });
      if (me !== run) return;
      drawRead(read);
      drawBackend();
      current?.destroy();
      current = undefined;
      fill(liveBox, );
      if (!read.ok || !read.format || !read.grammar) {
        fill(liveBox, h('p', { class: 'live-note', 'data-live-note': '' }, 'Nothing to show yet. Fix the data in step 1 (the problems are listed in step 2).'));
        for (const b of [viewBox, exportBox, codeBox, importBox, shareBox, logBox]) fill(b);
        status.textContent = 'Fix the problems above to continue.';
        return;
      }
      const backendConfig = { name: state.backend, ...(Object.keys(state.backendOptions).length ? { options: state.backendOptions } : {}) };
      const make = (view: string) => polytag({ data: { text: state.text, format: read.format!, grammar: read.grammar!, ...(read.params ? { params: read.params } : {}) }, backend: backendConfig, ...(view !== 'auto' ? { view } : {}) });
      let app: PolytagApp;
      try {
        app = await make(state.view);
      } catch (e) {
        if (state.view === 'auto') throw e;
        // a view this data does not support (kept from another sample, or from a link): back to the default, never stuck
        const was = state.view;
        state.view = 'auto';
        app = await make('auto');
        fell = `The view ${shown(was)} is not available for this data; showing the default.`;
      }
      if (me !== run) return;
      drawViews(app);
      drawCode(app);
      drawShare();
      await drawExport(read);
      const store = await createBackend(catalog, state.backend, state.backendOptions, env); // a bad option form says so here, not in the view
      if (state.backend === 'inMemory') fill(importBox);
      else drawImportPlan(app.collection, await store.load().catch(() => undefined), store);
      current = state.backend === 'inMemory' ? app.mount(liveBox) : await app.open(liveBox, { env });
      drawLog();
      status.textContent = `Read as ${read.format} / ${read.grammar}.${fell ? ` ${fell}` : ''}${hint}`;
    } catch (e) {
      if (me === run) {
        status.textContent = `Problem: ${message(e)}`;
        if (!liveBox.children.length) fill(liveBox, h('p', { class: 'live-note', 'data-live-note': '' }, `The view could not be drawn: ${message(e)}`));
      }
    } finally {
      if (me === run) status.removeAttribute('aria-busy');
    }
  }

  function schedule(ms = debounceMs): void {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { idle = refresh(); }, ms);
  }

  // a link may carry a configuration: apply what this playground can use of it, and say what it could not
  const unused: string[] = [];
  const readLink = (): SharedConfig | null => { try { return readShared(here()); } catch { return null; } };
  try {
    const shared = readShared(here());
    if (shared) {
      const sample = shared.sample === undefined ? undefined : SAMPLES.find((x) => x.id === shared.sample);
      if (shared.sample !== undefined && !sample) unused.push(`sample ${shown(shared.sample)}`);
      if (sample) Object.assign(state, { text: sample.text, filename: sample.filename, sample: sample.id });
      const known = (list: readonly { id: string }[], id: string | undefined, what: string): string | undefined => {
        if (id === undefined || id === 'auto' || list.some((x) => x.id === id)) return id;
        unused.push(`${what} ${shown(id)}`);
        return undefined;
      };
      state.format = known(formats, shared.format, 'format') ?? state.format;
      state.grammar = known(grammars, shared.grammar, 'grammar') ?? state.grammar;
      const exportFormat = shared.exportFormat !== undefined && formats.some((f) => f.id === shared.exportFormat) ? shared.exportFormat : undefined;
      if (shared.exportFormat !== undefined && !exportFormat) unused.push(`export format ${shown(shared.exportFormat)}`);
      state.exportFormat = exportFormat ?? state.exportFormat;
      // an export grammar is checked against what the data can be written in, when it is drawn
      state.exportGrammar = shared.exportGrammar ?? state.exportGrammar;
      state.view = shared.view ?? state.view; // checked against the menu when it is drawn
      if (shared.backend !== undefined && shared.backend !== state.backend) unused.push(`backend ${shown(shared.backend)} (a link never opens stored data: pick it yourself)`);
    }
  } catch (e) {
    unused.push(`the link (${shown(message(e))})`);
  }
  if (options.url === undefined && unused.length === 0 && typeof history !== 'undefined' && readLink()) {
    try { history.replaceState(null, '', `${location.pathname}${location.search}`); } catch { /* a frame that forbids it keeps the link in the address */ }
  }
  drawData();
  idle = refresh().then(() => { if (unused.length) status.textContent = `${status.textContent ?? ''} Not used from the link: ${unused.join('; ')}.`.trim(); });
  return {
    destroy() {
      if (timer) clearTimeout(timer);
      clearTimeout(copiedTimer);
      if (closeUploadOutside) root.ownerDocument.removeEventListener('pointerdown', closeUploadOutside);
      run++;
      current?.destroy();
    },
    ready: async () => {
      await idle;
    },
  };
}
