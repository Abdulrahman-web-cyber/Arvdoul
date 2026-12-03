import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(process.cwd(), 'src');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      walk(full, out);
    } else if (/\.(js|jsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('no swallowed errors', () => {
  const files = walk(ROOT);

  test('no empty-arrow catch remains in src', () => {
    const offenders = [];
    for (const file of files) {
      const src = fs.readFileSync(file, 'utf8');
      if (/catch\s*\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/.test(src)) {
        offenders.push(path.relative(process.cwd(), file));
      }
    }
    expect(offenders).toEqual([]);
  });

  test('no empty catch block remains in src', () => {
    const offenders = [];
    for (const file of files) {
      const src = fs.readFileSync(file, 'utf8');
      if (/catch\s*\(\s*[A-Za-z_$][\w$]*\s*\)\s*\{\s*\}/.test(src)) {
        offenders.push(path.relative(process.cwd(), file));
      }
    }
    expect(offenders).toEqual([]);
  });

  test('the ignored-failure helper records through the logger', () => {
    const helper = fs.readFileSync(path.join(ROOT, 'utils', 'logIgnored.js'), 'utf8');
    expect(helper).toContain('logger.debug');
    expect(helper).toContain('error?.message');
  });
});
