/**
 * Callable routing ratchet.
 *
 * A `FUNCTIONS.*` key the UI calls but `SUPABASE_EDGE_ROUTES` does not map is
 * sent to Firebase Cloud Functions. The current CI deploy path does not deploy
 * those functions, so a new unmigrated callable is a silently dead feature.
 * The baseline may only shrink: migrate the callable or remove the surface.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const baseline = JSON.parse(fs.readFileSync(path.join(root, 'scripts/callableRoutingBaseline.json'), 'utf8'));
const callable = fs.readFileSync(path.join(root, 'src/services/callableService.js'), 'utf8');
const edge = fs.readFileSync(path.join(root, 'src/services/supabaseEdgeClient.js'), 'utf8');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(js|jsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const functionMap = {};
for (const match of callable.matchAll(/^\s*([A-Z0-9_]+):\s*'([^']+)'/gm)) functionMap[match[1]] = match[2];
const edgeNames = new Set([...edge.matchAll(/^\s*([A-Za-z0-9_]+):\s*\{\s*fn:/gm)].map((m) => m[1]));
const used = new Set();
for (const file of walk(path.join(root, 'src'))) {
  const src = fs.readFileSync(file, 'utf8');
  for (const match of src.matchAll(/FUNCTIONS\.([A-Z0-9_]+)/g)) used.add(match[1]);
}
const missing = [...used].filter((key) => functionMap[key] && !edgeNames.has(functionMap[key])).sort();

describe('callable routing coverage', () => {
  test('no new UI-called callable is missing an Edge route', () => {
    const allowed = new Set(baseline.keys);
    expect(missing.filter((key) => !allowed.has(key))).toEqual([]);
  });

  test('the baseline does not over-claim', () => {
    const current = new Set(missing);
    expect(baseline.keys.filter((key) => !current.has(key))).toEqual([]);
  });
});
