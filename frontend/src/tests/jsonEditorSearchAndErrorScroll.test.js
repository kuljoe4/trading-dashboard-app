import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  findTextMatches,
  findJsonKeyValueRange,
  extractErrorLocations,
  formatJsonText,
  buildHighlightSegments,
  getLineRangeAtOffset,
  getLineRangeByNumber,
} from '../utils/jsonEditorSearch.js';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_ROOT = path.resolve(TEST_DIR, '..');
const frontendPath = (...parts) => path.join(FRONTEND_ROOT, ...parts);

const SAMPLE_CONFIG = JSON.stringify(
  {
    strategy_label: '14 50 ema 5m',
    sl_distance_pct: 2.7,
    signal_params: {
      ema_fast: 14,
      ema_slow: 50,
      er_min_threshold: -0.5,
    },
    slippage_warning_threshold: 10,
    strategy_variants: [
      { strategy_label: 'Variant A', sl_distance_pct: 1.5 },
      { strategy_label: 'Variant B', sl_distance_pct: 99 },
    ],
  },
  null,
  2
);

test('findTextMatches finds case-insensitive matches with accurate line and column numbers', () => {
  const matches = findTextMatches(SAMPLE_CONFIG, 'SL_DISTANCE_PCT');
  assert.equal(matches.length, 3);
  assert.equal(matches[0].line, 3);
  assert.ok(matches[1].line > matches[0].line);
  assert.ok(matches[2].line > matches[1].line);

  for (const m of matches) {
    assert.equal(SAMPLE_CONFIG.slice(m.start, m.end).toLowerCase(), 'sl_distance_pct');
    const lineInfo = getLineRangeByNumber(SAMPLE_CONFIG, m.line);
    assert.equal(m.start - lineInfo.lineStart + 1, m.column);
  }
});

test('findJsonKeyValueRange resolves config.* prefix, nested keys, and indexed array variants to exact value bounds', () => {
  const slip = findJsonKeyValueRange(SAMPLE_CONFIG, 'config.slippage_warning_threshold');
  assert.ok(slip, 'Should locate slippage_warning_threshold with config. prefix');
  assert.equal(slip.leafKey, 'slippage_warning_threshold');
  assert.equal(SAMPLE_CONFIG.slice(slip.valueStart, slip.valueEnd), '10');
  const slipLine = SAMPLE_CONFIG.slice(slip.lineStart, slip.lineEnd);
  assert.match(slipLine, /"slippage_warning_threshold": 10/);

  const nested = findJsonKeyValueRange(SAMPLE_CONFIG, 'signal_params.er_min_threshold');
  assert.ok(nested, 'Should locate nested signal_params.er_min_threshold');
  assert.equal(SAMPLE_CONFIG.slice(nested.valueStart, nested.valueEnd), '-0.5');

  const variantField = findJsonKeyValueRange(SAMPLE_CONFIG, 'strategy_variants.1.sl_distance_pct');
  assert.ok(variantField, 'Should locate 2nd variant sl_distance_pct');
  assert.equal(SAMPLE_CONFIG.slice(variantField.valueStart, variantField.valueEnd), '99');
});

test('extractErrorLocations locates single and multi-field NestJS validation errors to exact lines and values', () => {
  const single = extractErrorLocations(
    SAMPLE_CONFIG,
    'config.slippage_warning_threshold must not be greater than 1'
  );
  assert.equal(single.length, 1);
  assert.equal(single[0].kind, 'validation');
  assert.equal(single[0].label, 'slippage_warning_threshold');
  assert.equal(SAMPLE_CONFIG.slice(single[0].start, single[0].end), '10');

  const multi = extractErrorLocations(
    SAMPLE_CONFIG,
    'Bad Request Exception: config.slippage_warning_threshold must not be greater than 1; signal_params.er_min_threshold must not be less than 0; strategy_variants.1.sl_distance_pct must not be greater than 25'
  );
  assert.equal(multi.length, 3);
  assert.deepEqual(
    multi.map((m) => m.label),
    ['slippage_warning_threshold', 'er_min_threshold', 'sl_distance_pct']
  );
  assert.equal(SAMPLE_CONFIG.slice(multi[0].start, multi[0].end), '10');
  assert.equal(SAMPLE_CONFIG.slice(multi[1].start, multi[1].end), '-0.5');
  assert.equal(SAMPLE_CONFIG.slice(multi[2].start, multi[2].end), '99');
});

test('extractErrorLocations locates JSON syntax errors by line/column, position, and unexpected EOF', () => {
  const broken = '{\n  "a": 1,\n  "b": tru\n}';

  const byLineCol = extractErrorLocations(broken, 'Unexpected token at line 3 column 8');
  assert.equal(byLineCol.length, 1);
  assert.equal(byLineCol[0].kind, 'syntax');
  assert.equal(byLineCol[0].line, 3);

  const posOfTru = broken.indexOf('tru');
  const byPos = extractErrorLocations(broken, `Unexpected token t in JSON at position ${posOfTru}`);
  assert.equal(byPos.length, 1);
  assert.equal(byPos[0].kind, 'syntax');
  assert.equal(byPos[0].line, getLineRangeAtOffset(broken, posOfTru).line);

  const byEof = extractErrorLocations('{\n  "a": 1', 'Unexpected end of JSON input');
  assert.equal(byEof.length, 1);
  assert.equal(byEof[0].kind, 'syntax');
  assert.equal(byEof[0].line, 2);
});

test('buildHighlightSegments preserves exact text fidelity and both active scroll targets on overlap', () => {
  const searchMatches = findTextMatches(SAMPLE_CONFIG, 'slippage_warning_threshold');
  const errorLocations = extractErrorLocations(
    SAMPLE_CONFIG,
    'config.slippage_warning_threshold must not be greater than 1'
  );

  const segments = buildHighlightSegments(SAMPLE_CONFIG, {
    searchMatches,
    activeSearchIndex: 0,
    errorLocations,
    activeErrorIndex: 0,
  });

  const reconstructed = segments.map((s) => s.text).join('');
  assert.equal(reconstructed, SAMPLE_CONFIG, 'Reconstructed highlight text must match source verbatim');
  assert.ok(segments.some((s) => s.isActiveSearch), 'Must mark active search target');
  assert.ok(segments.some((s) => s.isActiveError), 'Must mark active error target');
});

test('formatJsonText formats minified JSON and rejects invalid JSON safely', () => {
  const minified = '{"a":1,"b":{"c":2}}';
  const ok = formatJsonText(minified);
  assert.equal(ok.ok, true);
  assert.equal(ok.formatted, '{\n  "a": 1,\n  "b": {\n    "c": 2\n  }\n}');

  const bad = formatJsonText('{"a": }');
  assert.equal(bad.ok, false);
  assert.equal(bad.formatted, '{"a": }');
});

test('ConfigModal Safe Import Studio wires SearchableJsonEditor with search, error-line scroll, and format preservation', () => {
  const configModalSrc = fs.readFileSync(
    frontendPath('components/ConfigModal.jsx'),
    'utf8'
  );
  const editorSrc = fs.readFileSync(
    frontendPath('components/SearchableJsonEditor.jsx'),
    'utf8'
  );

  assert.ok(configModalSrc.includes('import { SearchableJsonEditor }'), 'ConfigModal must import SearchableJsonEditor');
  assert.ok(configModalSrc.includes('<SearchableJsonEditor'), 'ConfigModal must render SearchableJsonEditor in Safe Import Studio');
  assert.ok(configModalSrc.includes('onFormat={(formatted) => setPasteValue(formatted)}'), 'Format must preserve active backend validation error');
  assert.ok(editorSrc.includes('data-active-error'), 'SearchableJsonEditor must mark active error scroll target');
  assert.ok(editorSrc.includes('data-active-search'), 'SearchableJsonEditor must mark active search scroll target');
  assert.ok(editorSrc.includes('json-editor-error-jump-'), 'SearchableJsonEditor must render clickable error jump buttons');
});
