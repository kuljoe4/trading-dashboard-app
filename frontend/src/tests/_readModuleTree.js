import fs from 'node:fs';
import path from 'node:path';

function collectDirFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectDirFiles(full));
    } else if (/\.(js|jsx|ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out.sort();
}

export function readFileOrModuleTree(filePath) {
  const normalized = filePath.replace(/\\/g, '/');
  const content = fs.readFileSync(filePath, 'utf8');
  if (normalized.endsWith('/components/ConfigModal.jsx')) {
    const subDir = path.join(path.dirname(filePath), 'config');
    return [content, ...collectDirFiles(subDir).map(f => fs.readFileSync(f, 'utf8'))].join('\n');
  }
  if (normalized.endsWith('/views/HistoryView.jsx')) {
    const subDir = path.join(path.dirname(filePath), 'history');
    return [content, ...collectDirFiles(subDir).map(f => fs.readFileSync(f, 'utf8'))].join('\n');
  }
  return content;
}
