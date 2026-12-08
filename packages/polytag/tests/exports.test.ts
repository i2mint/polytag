/**
 * The published shape: every subpath in package.json `exports` resolves, by package
 * name, from the BUILT files, under both `import` and `require`, and every file the
 * exports map points at exists. Runs after `build` (turbo: test dependsOn build).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const pkgDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));

/** The named runtime exports of each subpath. */
const EXPECTED: Record<string, string[]> = {
  '.': [
    'CONTAINS', 'DEFAULT_MAX_BYTES', 'FORMAT_DEFAULTS', 'applyImport', 'applySeedImport', 'assess', 'capabilitiesOf', 'collectionPortOf', 'compareOrder',
    'compatibility', 'contentHash', 'createGrammarRegistry', 'defaultEdgeId', 'defaultGrammars',
    'defaultIsMembership', 'defineGrammar', 'delimited', 'delimitedParams', 'detect', 'diffSpaces',
    'edgeHash', 'edgeIdMinter', 'edgeRows', 'edgeRowsParams', 'emptySpace', 'exceedsBytes', 'exportChoices',
    'featuresOf', 'findCycles', 'formatDiagnostic', 'formattingLosses', 'fromCollectionSeed', 'grammarCodec',
    'isCompatible', 'limitValues', 'lossReport', 'membersMap', 'membersMapParams', 'nested', 'nestedParams',
    'noDetection', 'nodeHash', 'nodeLink', 'nodeLinkParams', 'oneHot', 'oneHotParams', 'planImport', 'planSeedImport', 'polytag',
    'positionalOrders', 'previewOf', 'readText', 'reduce', 'roundTrip', 'sameValue', 'scopeSpace',
    'sidecars', 'sidecarsParams', 'snapshotOf', 'stableStringify', 'suggestProfile', 'tagPaths', 'tagPathsParams', 'tagsArray', 'tagsArrayParams',
    'textCodec', 'toCollectionSeed', 'writeText',
  ],
  './formats': [
    'DEFAULT_MAX_LINE_LENGTH', 'FormatError', 'createFormatRegistry', 'csv', 'defaultFormats',
    'detectFormat', 'extensionOf', 'findPaths', 'hashComments', 'ioAffordances', 'isFormatError',
    'isPlainObject', 'isTable', 'json', 'jsonc', 'locate', 'slashComments', 'stripValues', 'toml',
    'tomlComments', 'tryDecode', 'tsv', 'yaml', 'yamlComments',
  ],
  './tagged': ['mountTagged', 'tagged', 'taggedPort'],
  './vanilla': ['groupsNavigator'],
  './backends': ['BackendConflictError', 'BackendRefusedError', 'createBackend', 'createBackendCatalog', 'defaultBackends', 'defaultContentBackends', 'listBackends'],
  './providers': ['contentFromProviderDescriptor', 'documentStoreOver', 'fromProviderDescriptor', 'optionFieldsOf'],
  './views': [
    'DEFAULT_INTERACTION', 'DEFAULT_VIEWS', 'FamilyRefSchema', 'FieldsConfigSchema', 'GAP_MESSAGES',
    'InspectorConfigSchema', 'InteractionConfigSchema', 'LAYOUT_COMMANDS', 'LayoutConfigSchema', 'MAX_SAVED_VIEW_DEPTH', 'NavigatorConfigSchema',
    'NavigatorSurfaceSchema', 'SavedViewRecordSchema', 'SavedViewSchema', 'ShellSchema', 'TriageSourceSchema', 'VIEW_ENVELOPE', 'VIEW_LINK_KEY',
    'ViewConfigSchema', 'availableViews', 'boardOf', 'createViewMenu', 'createViewModel', 'datetimeAttr', 'defaultViewMenu', 'formatTime', 'inlineSavedViews', 'isDirty',
    'lanesOf', 'namesSavedView', 'parseSavedView', 'parseTime', 'parseViewConfig', 'releaseLayout', 'renderLayout', 'renderShell', 'renderTimeline', 'resolveTriageSource', 'timelineModel', 'undatedText', 'viewFromLink', 'viewToLink', 'yearsOf',
  ],
};

/** Names exported by `specifier`, loaded in a fresh Node process via package self-reference. */
function exportedNames(specifier: string, mode: 'import' | 'require'): string[] {
  const script =
    mode === 'import'
      ? `import(${JSON.stringify(specifier)}).then(m => console.log(JSON.stringify(Object.keys(m))))`
      : `console.log(JSON.stringify(Object.keys(require(${JSON.stringify(specifier)}))))`;
  const out = execFileSync(process.execPath, ['-e', script], { cwd: pkgDir, encoding: 'utf8' });
  return JSON.parse(out.trim());
}

function filesIn(target: unknown): string[] {
  if (typeof target === 'string') return [target];
  if (target && typeof target === 'object') return Object.values(target).flatMap(filesIn);
  return [];
}

describe('package exports', () => {
  const subpaths = Object.keys(pkg.exports).filter((k) => k !== './package.json');

  it('lists exactly the expected subpaths', () => {
    expect(subpaths.sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(subpaths)('every file %s points at exists', (subpath) => {
    for (const file of filesIn(pkg.exports[subpath])) {
      expect(existsSync(join(pkgDir, file)), `${subpath} -> ${file}`).toBe(true);
    }
  });

  it.each(subpaths)('%s resolves under import and require', (subpath) => {
    const specifier = subpath === '.' ? pkg.name : `${pkg.name}/${subpath.slice(2)}`;
    for (const mode of ['import', 'require'] as const) {
      expect(exportedNames(specifier, mode).sort()).toEqual([...EXPECTED[subpath]!].sort());
    }
  });
});

describe('the root entry stays free of the optional peers', () => {
  it('no built root file (or its shared chunks) imports @zodal/groups-collection or @zodal/store', () => {
    const dist = join(pkgDir, 'dist');
    // the entries that exist to reach the optional peers: polytag/tagged (groups-collection), polytag/providers (store), polytag/vanilla (groups-ui-vanilla)
    const files = readdirSync(dist).filter((f) => /\.(js|cjs|d\.ts|d\.cts)$/.test(f) && !f.startsWith('tagged.') && !f.startsWith('providers.') && !f.startsWith('vanilla.'));
    const importing = files.filter((f) => /(from|import|require\()\s*\(?['"]@zodal\/(groups-collection|store|groups-ui|groups-ui-vanilla)['"]/.test(readFileSync(join(dist, f), 'utf8')));
    expect(importing).toEqual([]);
  });
});
