/**
 * Zero-glow guard.
 *
 * Arvdoul's liquid material may reflect light, but it must never emit it. This
 * pins the explicit glow patterns that previously shipped: branded `0 0` halo
 * shadows, `drop-shadow()` colored halos, `shadow-arvdoul-glow`, and `--*-glow`
 * custom properties. Neutral depth shadows and black text legibility shadows
 * remain allowed.
 *
 * @jest-environment node
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = path.join(root, 'src');

function collect(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collect(full, out);
    else if (/\.(jsx?|css)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const files = collect(SRC).map((file) => ({
  file: path.relative(root, file),
  text: fs.readFileSync(file, 'utf8'),
}));

const forbidden = [
  { name: 'Tailwind glow shadow', re: /shadow-arvdoul-glow/ },
  { name: 'token glow shadow', re: /--arv-shadow-glow|tokens\.shadow\.glow|shadow:\s*\{[\s\S]*?glow:/ },
  { name: 'glow custom property', re: /--[a-z0-9-]*glow\s*:/i },
];

describe('zero-glow visual contract', () => {
  test.each(forbidden)('$name never returns', ({ re }) => {
    const offenders = files.filter(({ text }) => re.test(text)).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  test('box shadows do not use colored brand light', () => {
    const offenders = [];
    for (const { file, text } of files) {
      for (const line of text.split('\n')) {
        if (!/box-shadow|boxShadow/i.test(line)) continue;
        if (/brandRgba|rgba\(\s*(?:139\s*,\s*30\s*,\s*243|68\s*,\s*49\s*,\s*247|5\s*,\s*91\s*,\s*251)/.test(line)) {
          offenders.push(`${file}: ${line.trim().slice(0, 140)}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  test('drop shadows use neutral darkness only', () => {
    const offenders = [];
    for (const { file, text } of files) {
      for (const match of text.matchAll(/drop-shadow(?:-\[[^\]]*\]|\([^)]*\))/g)) {
        const value = match[0];
        if (/drop-shadow\(\s*0(?:px)?\s+0(?:px)?/.test(value) && /rgba?\(\s*(?!0\s*,\s*0\s*,\s*0)/.test(value)) offenders.push(`${file}: ${value}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
