import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const INVENTORY_FILE = path.join(root, 'docs/frontend/frontend-component-inventory.json');
const ROOTS = ['src/screens', 'src/components', 'src/layouts'];

function liveFiles() {
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = path.join(dir, entry.name).replace(/\\/g, '/');
      if (entry.isDirectory()) walk(rel);
      else if (entry.name.endsWith('.jsx') || entry.name.endsWith('.js')) found.push(rel);
    }
  };
  for (const dir of ROOTS) walk(dir);
  return found;
}

describe('frontend component inventory coverage', () => {
  it('lists every screen, layout, component and overlay file', () => {
    const inventory = JSON.parse(fs.readFileSync(INVENTORY_FILE, 'utf8'));
    const listed = inventory.items.map((item) => item.file);
    expect(inventory.total).toBe(inventory.items.length);
    expect(new Set(listed).size).toBe(listed.length);
    expect(new Set(listed)).toEqual(new Set(liveFiles()));
  });

  it('keeps every inventory entry in a valid state', () => {
    const inventory = JSON.parse(fs.readFileSync(INVENTORY_FILE, 'utf8'));
    const allowedKinds = new Set(['screen', 'component', 'layout', 'overlay']);
    const allowedStatus = new Set([
      'not-assessed', 'assessed', 'designed', 'in-implementation', 'implemented',
      'functionally-verified', 'visually-verified', 'complete',
    ]);
    for (const item of inventory.items) {
      expect(allowedKinds.has(item.kind)).toBe(true);
      expect(allowedStatus.has(item.status)).toBe(true);
    }
  });
});
