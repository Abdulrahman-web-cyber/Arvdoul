'use strict';

const fs = require('fs');
const path = require('path');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(js|jsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function balancedCalls(text, callee) {
  const sites = [];
  const re = new RegExp(callee.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\(', 'g');
  let m;
  while ((m = re.exec(text))) {
    let depth = 0;
    let j = m.index + m[0].length - 1;
    for (; j < text.length; j++) {
      const c = text[j];
      if (c === '(') depth++;
      else if (c === ')') {
        depth--;
        if (depth === 0) break;
      }
    }
    sites.push({ pos: m.index, call: text.slice(m.index + m[0].length - 1, j + 1) });
  }
  return sites;
}

const LIMIT = /\b\w*[Ll]imit\s*\(/;

function firstArg(call) {
  const inner = call.slice(1, -1);
  let depth = 0;
  let out = '';
  for (const c of inner) {
    if ('([{'.includes(c)) depth++;
    if (')]}'.includes(c)) depth--;
    if (c === ',' && depth === 0) break;
    out += c;
  }
  return out.trim();
}

/**
 * The initializer of `const|let|var <name> = ...`, read to the end of the
 * statement rather than to the end of the line.
 *
 * The previous one-line version stopped at the first newline, so the common
 * multi-line form
 *
 *     const q = query(
 *       collection(db, 'x'),
 *       where(...),
 *       limit(20)
 *     );
 *
 * resolved to `query(` — no `limit(` — and every such read counted as
 * unbounded. The baseline was therefore padded with ~60 bounded queries,
 * which hid real regressions inside the noise.
 */
/**
 * The most recent initializer or assignment of `name` before `beforePos`,
 * read to the end of the statement rather than to the end of the line.
 *
 * Returns `{ expr, pos }` where `pos` is the index the expression starts at, so
 * a self-referential reassignment (`q = query(q, startAfter(cursor))`) can
 * resolve the *previous* `q` instead of looping on itself.
 *
 * Three accuracy bugs lived in the original one-line version: it stopped at the
 * first newline (so a multi-line `query(...)` resolved to `query(` and counted
 * as unbounded), it matched the first declaration in the whole file rather than
 * the one in scope, and it ignored plain reassignment. All three inflated the
 * baseline, which hid real regressions among the false positives.
 */
function declOf(text, name, beforePos = text.length) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    '(?:const|let|var)\\s+' + escaped + '\\s*=\\s*|(?<![.\\w$])' + escaped + '\\s*=\\s*(?!=)',
    'g'
  );
  let match = null;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m.index >= beforePos) break;
    match = m;
  }
  if (!match) return { expr: '', pos: 0, matchIndex: 0 };
  const start = match.index + match[0].length;
  let depth = 0;
  let i = start;
  for (; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') {
      if (depth === 0) break;
      depth -= 1;
    } else if (ch === '\n' && depth === 0) {
      // A statement can continue on the next line without an open bracket:
      // `const q = ref.id === 'posts'\n  ? a\n  : b`. Ending the slice at that
      // newline hid the `limit(...)` in the branches.
      const before = text.slice(start, i).trimEnd();
      const after = text.slice(i + 1).trimStart();
      const continues =
        /[?:=&|+,([{<]$/.test(before) || /^[?:.&|+=]/.test(after);
      if (!continues) break;
    } else if (ch === ';' && depth === 0) break;
  }
  return { expr: text.slice(start, i).trim(), pos: start, matchIndex: match.index };
}

/** A `limit(...)` pushed onto a clause array before `beforePos` bounds it too. */
function arrayHasLimit(text, name, beforePos) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Array initialiser: read the balanced `[...]` so a nested `where('x','in',[..])`
  // does not truncate the slice before the real `limit(...)`.
  const initRe = new RegExp('(?:const|let|var)\\s+' + escaped + '\\s*=\\s*', 'g');
  let m;
  while ((m = initRe.exec(text)) !== null) {
    if (m.index >= beforePos) break;
    const start = m.index + m[0].length;
    if (text[start] !== '[') continue;
    let depth = 0;
    let i = start;
    for (; i < text.length; i += 1) {
      if (text[i] === '[') depth += 1;
      else if (text[i] === ']') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    if (LIMIT.test(text.slice(start, i + 1))) return true;
  }
  // `firestoreLimit(...)` and `this.fs.limit(...)` bound the read too, so match
  // any `*limit(` call rather than only a bare `limit(`.
  const pushRe = new RegExp(escaped + '\\.push\\([^;]*?[A-Za-z_$]*[Ll]imit\\s*\\(', 'g');
  while ((m = pushRe.exec(text)) !== null) {
    if (m.index >= beforePos) break;
    return true;
  }
  return false;
}

/**
 * Does this `getDocs(...)` provably apply a limit?
 *
 * Follows the shapes a cursor page is actually written in:
 *
 *     const base = query(ref, where(...), limit(20));
 *     q = query(base, startAfter(cursor));      // inherits base's limit
 *     conditions.push(limit(pageSize));         // spread clause array
 *
 * Anything unresolvable is reported as unbounded: the guard fails closed, it
 * never assumes a bound it cannot see.
 */
function isBounded(call, text, pos = 0, depth = 0) {
  return exprBounded(firstArg(call), text, pos, depth);
}

/**
 * Is `expr` — a query, a query identifier, or a whole `query(a, ...clauses)`
 * expression — provably bounded?
 *
 * Fails closed: anything it cannot resolve counts as unbounded.
 */
function exprBounded(expr, text, pos, depth) {
  const trimmed = String(expr || '').trim();
  if (!trimmed) return false;
  if (depth > 6) return false;
  if (LIMIT.test(trimmed)) return true;
  if (/\.doc\(|\bdoc\(/.test(trimmed)) return true;

  if (/^[A-Za-z_$][\w$]*$/.test(trimmed)) {
    const { expr: resolved, matchIndex } = declOf(text, trimmed, pos);
    if (!resolved) return false;
    return exprBounded(resolved, text, matchIndex, depth + 1);
  }

  // A clause array spread into the query: a `limit(...)` pushed onto it (or
  // present in its initialiser) bounds the read.
  const spread = /\.\.\.([A-Za-z_$][\w$]*)/.exec(trimmed);
  if (spread && arrayHasLimit(text, spread[1], pos)) return true;

  // `query(base, ...)` inherits the base query's bound.
  const inner = /(?:^|[\s.])(?:firestoreQuery|query)\(\s*([A-Za-z_$][\w$]*)\s*[,)]/.exec(trimmed);
  if (inner) {
    const { expr: resolved, matchIndex } = declOf(text, inner[1], pos);
    if (resolved && exprBounded(resolved, text, matchIndex, depth + 1)) return true;
  }
  return false;
}

function analyze(root) {
  const files = walk(path.join(root, 'src')).filter((f) => !f.includes('__tests__'));
  const unboundedReads = {};
  const listeners = {};
  for (const f of files) {
    const rel = path.relative(root, f).split(path.sep).join('/');
    const text = fs.readFileSync(f, 'utf8');
    let unbounded = 0;
    for (const { call, pos } of balancedCalls(text, 'getDocs')) {
      if (!isBounded(call, text, pos)) unbounded++;
    }
    if (unbounded) unboundedReads[rel] = unbounded;
    const l = balancedCalls(text, 'onSnapshot').length;
    if (l) listeners[rel] = l;
  }
  return { unboundedReads, listeners };
}

/**
 * Measure one in-memory source string. The guard's negative control uses it to
 * prove the analyzer can still tell a bounded read from an unbounded one — an
 * empty baseline is only trustworthy while that stays true.
 */
function analyzeSource(text) {
  const source = String(text || '');
  let unbounded = 0;
  for (const { call, pos } of balancedCalls(source, 'getDocs')) {
    if (!isBounded(call, source, pos)) unbounded++;
  }
  return { unboundedReads: unbounded, listeners: balancedCalls(source, 'onSnapshot').length };
}

module.exports = { analyze, analyzeSource };
