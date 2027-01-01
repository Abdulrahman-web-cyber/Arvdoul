/**
 * firestore-cost-surface.mjs — inventory of Firestore operations per source file,
 * beyond the "unbounded getDocs" guard. "Zero unbounded reads" does NOT mean
 * "cheap": a bounded query can still be run per render / per user / per listener.
 *
 * Reports, per file: getDoc, getDocs, getCountFromServer, onSnapshot counts and
 * classifies listeners as doc (ok) / bounded collection / collection-candidate
 * (first arg is a collection/query without a resolvable limit). Candidates are
 * for human review, not proof of a defect.
 *
 * Run: node scripts/firestore-cost-surface.mjs [--json]
 */
import fs from 'node:fs';
import path from 'node:path';

function firstArg(s, from) {
  let i = from; let depth = 1; let arg = '';
  for (; i < s.length; i += 1) {
    const c = s[i];
    if ('([{'.includes(c)) depth += 1;
    else if (')]}'.includes(c)) depth -= 1;
    if (depth === 0) break;
    if (c === ',' && depth === 1) break;
    arg += c;
  }
  return arg.trim();
}
function resolve(s, name, idx) {
  const re = new RegExp(`(?:const|let|var)\\s+${name}\\s*(?::[^=;]+)?=`, 'g');
  let last = null; let m;
  while ((m = re.exec(s))) { if (m.index < idx) last = m; else break; }
  if (!last) return '';
  const semi = s.indexOf(';', last.index);
  const stop = semi === -1 ? last.index + 300 : Math.min(semi + 1, last.index + 300);
  return s.slice(last.index, stop);
}

function scan(src) {
  const count = (re) => (src.match(re) || []).length;
  const listeners = { doc: 0, boundedCollection: 0, collectionCandidate: 0, unknown: 0 };
  const candidates = [];
  const re = /onSnapshot\s*\(/g; let m;
  while ((m = re.exec(src))) {
    const arg = firstArg(src, m.index + m[0].length);
    let text = arg;
    if (/^[A-Za-z_$][\w$]*$/.test(arg)) text += ` ${resolve(src, arg, m.index)}`;
    let kind;
    if (/\bdoc\s*\(/.test(text) && !/\bcollection\s*\(/.test(text)) kind = 'doc';
    else if (/\bcollection\s*\(/.test(text)) kind = /\blimit\s*\(/.test(text) ? 'boundedCollection' : 'collectionCandidate';
    else if (/\blimit\s*\(/.test(text)) kind = 'boundedCollection';
    else kind = 'unknown';
    listeners[kind] += 1;
    if (kind !== 'doc' && kind !== 'boundedCollection') candidates.push(`${arg.slice(0, 45).replace(/\n/g, ' ')} [${kind}]`);
  }
  return {
    getDoc: count(/\bgetDoc\s*\(/g),
    getDocs: count(/\bgetDocs\s*\(/g),
    getCount: count(/getCountFromServer\s*\(/g),
    onSnapshot: count(/\bonSnapshot\s*\(/g),
    listeners,
    candidates,
  };
}

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== '__tests__') walk(p, out); }
    else if (/\.(js|jsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

const files = walk(path.join(process.cwd(), 'src'), []);
const rows = [];
for (const abs of files) {
  const rel = path.relative(process.cwd(), abs);
  const stats = scan(fs.readFileSync(abs, 'utf8'));
  if (stats.getDoc || stats.getDocs || stats.onSnapshot || stats.getCount) rows.push({ file: rel, ...stats });
}

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(rows, null, 2));
} else {
  const tot = (k) => rows.reduce((s, r) => s + r[k], 0);
  console.log(`files with reads/listeners: ${rows.length}`);
  console.log(`getDoc=${tot('getDoc')} getDocs=${tot('getDocs')} getCount=${tot('getCount')} onSnapshot=${tot('onSnapshot')}`);
  const listeners = rows.reduce((a, r) => ({
    doc: a.doc + r.listeners.doc,
    boundedCollection: a.boundedCollection + r.listeners.boundedCollection,
    collectionCandidate: a.collectionCandidate + r.listeners.collectionCandidate,
    unknown: a.unknown + r.listeners.unknown,
  }), { doc: 0, boundedCollection: 0, collectionCandidate: 0, unknown: 0 });
  console.log('listeners:', JSON.stringify(listeners));
  const top = [...rows].sort((a, b) => (b.getDoc + b.getDocs) - (a.getDoc + a.getDocs)).slice(0, 10);
  console.log('\nTop read-heavy files (getDoc+getDocs):');
  for (const r of top) console.log(`  ${r.file}: ${r.getDoc}+${r.getDocs} reads, ${r.onSnapshot} listeners`);
  const cands = rows.filter((r) => r.candidates.length);
  if (cands.length) {
    console.log('\nListener collection-candidates (verify each):');
    for (const r of cands) console.log(`  ${r.file}: ${r.candidates.join(' | ')}`);
  }
}
process.exit(0);
