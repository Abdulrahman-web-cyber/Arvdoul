import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const FUNCTIONS_DIR = path.join(root, 'functions');
const LINE_OF = (src, index) => src.slice(0, index).split('\n').length;

describe('App Check callable coverage', () => {
  it('every Cloud Function callable opts into callableOptions()', () => {
    const files = fs.readdirSync(FUNCTIONS_DIR).filter((name) => name.endsWith('.js'));
    const bare = [];
    const missingImport = [];
    let total = 0;

    for (const file of files) {
      if (file === 'callableOptions.js') continue;
      const src = fs.readFileSync(path.join(FUNCTIONS_DIR, file), 'utf8');
      const occurrences = [...src.matchAll(/\bonCall\(/g)];
      if (!occurrences.length) continue;
      if (!src.includes("require('./callableOptions')")) missingImport.push(file);

      for (const match of occurrences) {
        total += 1;
        const args = src.slice(match.index + 'onCall('.length).trimStart();
        if (!args.startsWith('callableOptions(')) {
          bare.push(`${file}:${LINE_OF(src, match.index)}`);
        }
      }
    }

    expect(total).toBeGreaterThan(220);
    expect(missingImport).toEqual([]);
    expect(bare).toEqual([]);
  });

  it('the shared options builder enforces App Check only when the deployment opts in', () => {
    const src = fs.readFileSync(path.join(FUNCTIONS_DIR, 'callableOptions.js'), 'utf8');
    expect(src).toContain('ENFORCE_APP_CHECK');
    expect(src).toContain('enforceAppCheck: true');
  });
});
