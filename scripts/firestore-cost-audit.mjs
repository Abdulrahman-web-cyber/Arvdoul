/**
 * firestore-cost-audit.mjs — finds Firestore read hot-spots the line-counting
 * `firebaseCostAnalyzer` cannot see (it only counts unbounded getDocs + onSnapshot).
 *
 * Heuristics (candidates for human verification, not proof):
 *  - a document read (getDoc/getDocs/getCountFromServer/paginated fetch) inside a
 *    loop / forEach / async map / Promise.all (N+1 fan-out)
 *  - a Firestore REST `firestoreRunQuery(...)` whose structuredQuery has no `limit`
 *  - `collectionGroup(` reads
 *
 * Run: node scripts/firestore-cost-audit.mjs [--json]
 * Exit 1 if any candidate is found (so CI can require a review), 0 otherwise.
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const READ = /(?:getDoc|getDocs|getCountFromServer|fetchPage|listEdges|hydrateProfiles|getUserProfile)\s*\(/;
const LOOP = /(?:for\s*\(|for\s+await\s*\(|\.forEach\s*\(|\.map\s*\(\s*async|Promise\.all\s*\()/;
const results = [];

function walk(dir, exts, visit) {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (['node_modules', 'dist', '.git'].includes(e.name)) continue;
      walk(p, exts, visit);
    } else if (exts.some((x) => e.name.endsWith(x))) visit(p);
  }
}

function braceBalance(text) {
  let b = 0;
  for (const ch of text) {
    if (ch === '{') b += 1;
    else if (ch === '}') b -= 1;
  }
  return b;
}

function scanFile(abs) {
  const rel = path.relative(ROOT, abs);
  const lines = fs.readFileSync(abs, 'utf8').split('\n');
  // N+1: read call within a loop block
  for (let i = 0; i < lines.length; i += 1) {
    if (!LOOP.test(lines[i])) continue;
    let depth = braceBalance(lines[i]);
    let body = lines[i];
    let j = i;
    while (j < lines.length - 1 && (depth > 0 || j === i)) {
      j += 1;
      depth += braceBalance(lines[j]);
      body += `\n${lines[j]}`;
      if (j - i > 80) break;
    }
    const m = body.match(READ);
    if (m) results.push({ kind: 'n+1', file: rel, line: i + 1, pattern: m[0].replace(/\s*\($/, '') });
  }
  // REST runQuery without limit
  const src = lines.join('\n');
  let idx = 0;
  while ((idx = src.indexOf('firestoreRunQuery(', idx)) !== -1) {
    const window = src.slice(idx, idx + 900);
    if (!/limit\s*:/.test(window)) {
      const line = src.slice(0, idx).split('\n').length;
      results.push({ kind: 'rest-unbounded', file: rel, line });
    }
    idx += 1;
  }
  if (/collectionGroup\s*\(/.test(src)) {
    results.push({ kind: 'collectionGroup', file: rel, line: src.slice(0, src.indexOf('collectionGroup(')).split('\n').length });
  }
}

walk(path.join(ROOT, 'src'), ['.js', '.jsx'], (p) => {
  if (p.includes('__tests__') || p.includes('.test.')) return;
  scanFile(p);
});
walk(path.join(ROOT, 'supabase/functions'), ['.ts'], scanFile);

results.sort((a, b) => (a.kind + a.file).localeCompare(b.kind + b.file));
const uniq = [];
const seen = new Set();
for (const r of results) {
  const k = `${r.kind}|${r.file}|${r.line}|${r.pattern || ''}`;
  if (!seen.has(k)) { seen.add(k); uniq.push(r); }
}

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(uniq, null, 2));
} else {
  const byKind = uniq.reduce((m, r) => ((m[r.kind] = (m[r.kind] || 0) + 1), m), {});
  console.log('Firestore cost audit candidates:', JSON.stringify(byKind));
  for (const r of uniq) console.log(`  [${r.kind}] ${r.file}:${r.line}${r.pattern ? ` (${r.pattern})` : ''}`);
}
process.exit(uniq.length ? 1 : 0);
