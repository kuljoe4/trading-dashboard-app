import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_DIR = path.resolve(__dirname, '..');

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'tests') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (/\.(jsx|tsx|js|ts)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

test('zero native <select> elements remain across frontend components and views', () => {
  const dirs = [path.join(SRC_DIR, 'components'), path.join(SRC_DIR, 'views')];
  const offending = [];

  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const file of walkFiles(dir)) {
      const content = fs.readFileSync(file, 'utf8');
      // Strip single-line and block comments so comment mentions don't trigger false positives
      const stripped = content
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      if (/<select[\s>]/i.test(stripped)) {
        offending.push(path.relative(SRC_DIR, file));
      }
    }
  }

  assert.deepEqual(
    offending,
    [],
    `Found unbranded native <select> elements in: ${offending.join(', ')}`,
  );
});

test('BrandedSelect primitive and global branded form styles are properly wired', () => {
  const primitivesSrc = fs.readFileSync(path.join(SRC_DIR, 'components/ui/primitives.jsx'), 'utf8');
  const selectSrc = fs.readFileSync(path.join(SRC_DIR, 'components/ui/BrandedSelect.jsx'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(SRC_DIR, 'index.css'), 'utf8');
  const themeSrc = fs.readFileSync(path.join(SRC_DIR, 'lib/theme.js'), 'utf8');

  assert.match(primitivesSrc, /export\s*\{\s*BrandedSelect\s*\}\s*from\s*['"]\.\/BrandedSelect['"]/);
  assert.match(selectSrc, /modal=\{false\}/);
  assert.match(selectSrc, /EMPTY_VALUE_SENTINEL/);
  assert.match(selectSrc, /data-branded-select="true"/);

  assert.match(cssSrc, /input\[type="checkbox"\]:not\(\.sr-only\)/);
  assert.match(cssSrc, /input\[type="range"\]/);
  assert.match(cssSrc, /:-webkit-autofill/);
  assert.match(themeSrc, /root\.style\.colorScheme\s*=/);
});
