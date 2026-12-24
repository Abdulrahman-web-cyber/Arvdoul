/**
 * A `arv-glass-*` class owns its fill, border, shadow and blur. Adding a raw
 * background or border in the same className expression silently overrides the
 * token: the surface renders opaque plastic while the source still looks
 * "migrated". This guard parses the className fragment around every token use.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TOKEN = /arv-glass-[a-f]\b/;
const RAW_SURFACE = /\bbg-(?:white|black|slate|gray|zinc|neutral|stone|indigo|purple|rose|amber|sky|emerald|red|blue)(?:\/|\b)|\bbg-\[(?:#|var\(|color-mix)/;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.jsx')) out.push(full);
  }
  return out;
}

function scan(source) {
  const lines = source.split('\n');
  const violations = [];
  lines.forEach((line, index) => {
    if (!TOKEN.test(line) || line.trim().startsWith('//') || line.trim().startsWith('*')) return;
    let start = index;
    let end = index;
    const inlineClass = /className=(?:\{`|"|'|`)/.test(line);
    const cnStart = /className=\{cn\(/.test(line) || /className=\{cn\(/.test(lines[index - 1] || '');
    if (!inlineClass && !cnStart) return;
    if (!inlineClass) {
      // `cn('token …', conditional && 'bg-…')` spans the token line and its
      // conditional branches, ending at the closing `)}`.
      for (let j = index + 1; j < Math.min(lines.length, index + 12); j += 1) {
        end = j;
        if (lines[j].includes(')}')) break;
      }
    }
    const fragment = lines.slice(start, end + 1).join('\n');
    if (RAW_SURFACE.test(fragment)) {
      violations.push(`${path.relative(root, scan.file)}:${index + 1}: raw background overrides ${fragment.match(TOKEN)[0]}`);
    }
  });
  return violations;
}

describe('Liquid glass tokens are not overridden by raw surfaces', () => {
  test('the scanner catches a synthetic override (negative control)', () => {
    scan.file = 'synthetic.jsx';
    const source = `
      <div className={cn(
        'arv-glass-c rounded-2xl',
        isDark ? 'bg-white/[0.03]' : 'bg-white'
      )}>
    `;
    expect(scan(source)).toHaveLength(1);
  });

  test('every src JSX surface leaves fill, border and shadow to the token', () => {
    const violations = [];
    for (const file of walk(path.join(root, 'src'))) {
      scan.file = file;
      violations.push(...scan(fs.readFileSync(file, 'utf8')));
    }
    expect(violations).toEqual([]);
  });
});
