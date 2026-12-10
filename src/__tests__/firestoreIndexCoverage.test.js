// Guards that every composite Firestore query in src has a declared index.
//
// Firestore only reveals a missing index at runtime, as a FAILED_PRECONDITION
// error in production. This statically extracts `query(...)` calls that need a
// composite index, then checks `firestore.indexes.json` covers them. A composite
// is needed for `where` + `orderBy` on different fields AND for two equality
// `where`s on different fields (equality-only multis are not auto-indexed).
//
// The collection is resolved through one local hop (`const ref = collection(db,
// 'spaces'); query(ref, ...)`) — without that, `spacesService`'s two live-lounge
// queries and `userService`'s pending-verification check were skipped entirely and
// stayed unindexed, so both silently failed at runtime.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.jsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** Returns the substring of a call argument list starting at `openParen`. */
function sliceCall(source, openParen) {
  let depth = 0;
  for (let i = openParen; i < source.length; i += 1) {
    if (source[i] === '(') depth += 1;
    else if (source[i] === ')') {
      depth -= 1;
      if (depth === 0) return source.slice(openParen, i + 1);
    }
  }
  return '';
}

function collectionVars(source) {
  const vars = new Map();
  const re = /(?:const|let|var)\s+(\w+)\s*=\s*collection\(\s*[^,]+,\s*['"]([A-Za-z_]+)['"]/g;
  let match;
  while ((match = re.exec(source))) vars.set(match[1], match[2]);
  return vars;
}

/**
 * Constraint arrays (`const constraints = [where(...), orderBy(...)]`) are
 * spread into `query(ref, ...constraints)`, so the query body alone has no
 * where/orderBy text. Resolve the array literal by balanced brackets; without
 * this the guard silently missed the Sparks Following query and it shipped
 * without an index.
 */
function arrayLiterals(source) {
  const arrays = new Map();
  const re = /(?:const|let|var)\s+(\w+)\s*=\s*\[/g;
  let match;
  while ((match = re.exec(source))) {
    const open = re.lastIndex - 1;
    let depth = 0;
    let end = -1;
    for (let i = open; i < source.length; i += 1) {
      if (source[i] === '[') depth += 1;
      else if (source[i] === ']') {
        depth -= 1;
        if (depth === 0) { end = i; break; }
      }
    }
    if (end > open) arrays.set(match[1], source.slice(open + 1, end));
  }
  return arrays;
}

function extractQueries(source) {
  const found = [];
  const vars = collectionVars(source);
  const arrays = arrayLiterals(source);
  const re = /query\(/g;
  let match;
  while ((match = re.exec(source))) {
    const body = sliceCall(source, match.index + match[0].length - 1);
    if (!body) continue;

    const inline = body.match(/collection\(\s*[^,]+,\s*['"]([A-Za-z_]+)['"]/);
    const viaVar = inline ? null : body.match(/^\(\s*(\w+)/);
    const collection = inline ? inline[1] : (viaVar ? vars.get(viaVar[1]) : undefined);
    if (!collection) continue;

    // Resolve spread constraint arrays so `query(ref, ...constraints)` is
    // measured with the fields its array actually applies.
    const expandedBody = body + [...body.matchAll(/\.\.\.(\w+)/g)]
      .map(([, name]) => arrays.get(name) || '')
      .join('\n');

    const wheres = [...expandedBody.matchAll(/where\(\s*['"]([A-Za-z_][\w.]*)['"]\s*,/g)].map(m => m[1]);
    const orders = [...expandedBody.matchAll(/orderBy\(\s*['"]([A-Za-z_][\w.]*)['"]/g)].map(m => m[1]);
    // orderBy('__name__') is implicit in every single-field index, so it never
    // requires a composite index of its own.
    const effectiveOrders = orders.filter(o => o !== '__name__');

    const distinctWheres = new Set(wheres);
    const needsComposite = distinctWheres.size >= 2
      || (distinctWheres.size >= 1 && effectiveOrders.some(o => !distinctWheres.has(o)))
      || new Set(effectiveOrders).size >= 2;
    if (!needsComposite) continue;

    found.push({ collection, fields: new Set([...wheres, ...effectiveOrders]) });
  }
  return found;
}

describe('Firestore index coverage', () => {
  const indexes = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'firestore.indexes.json'), 'utf8')
  ).indexes;

  const declared = new Map();
  for (const index of indexes) {
    const names = index.fields.map(f => f.fieldPath);
    if (!declared.has(index.collectionGroup)) declared.set(index.collectionGroup, []);
    declared.get(index.collectionGroup).push(new Set(names));
  }

  test('every composite query has a declared composite index', () => {
    const missing = [];

    const roots = [path.join(ROOT, 'src'), path.join(ROOT, 'functions')];
    for (const file of roots.flatMap(root => walk(root))) {
      const source = fs.readFileSync(file, 'utf8');
      for (const { collection, fields } of extractQueries(source)) {
        const candidates = declared.get(collection) || [];
        const covered = candidates.some(
          index => fields.size <= index.size && [...fields].every(f => index.has(f))
        );
        if (!covered) {
          missing.push(
            `${path.relative(ROOT, file)} -> ${collection} [${[...fields].sort().join(', ')}]`
          );
        }
      }
    }

    expect([...new Set(missing)].sort()).toEqual([]);
  });

  test('index definitions are well formed', () => {
    for (const index of indexes) {
      expect(index.collectionGroup).toBeTruthy();
      expect(Array.isArray(index.fields)).toBe(true);
      expect(index.fields.length).toBeGreaterThan(0);
      for (const field of index.fields) {
        expect(field.fieldPath).toBeTruthy();
        // A field is either ordered or an array config, never both.
        expect(Boolean(field.order) !== Boolean(field.arrayConfig)).toBe(true);
      }
    }
  });
});