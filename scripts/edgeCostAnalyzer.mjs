/**
 * edgeCostAnalyzer.mjs — measures Firestore REST read boundedness in the
 * Supabase Edge functions (`supabase/functions/**`). The client analyzer only
 * sees `src/**` SDK calls; server-side `firestoreRunQuery` is a separate,
 * unbounded-by-default read path and had no guard.
 *
 * Fails closed: a `firestoreRunQuery` whose query object has no `limit` (and
 * cannot be proven bounded) is reported as unbounded.
 *
 * Exported `analyzeSource(text)` so the guard can keep a negative control.
 */
import fs from 'node:fs';
import path from 'node:path';

function balancedObjectAfter(text, fromIndex) {
  const start = text.indexOf('{', fromIndex);
  if (start === -1) return '';
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return text.slice(start);
}

function declarationFor(text, name, beforeIndex) {
  // Find the last `const|let|var name =` before the call and take its object literal.
  // Allow a TypeScript type annotation between the name and `=`.
  const re = new RegExp(`(?:const|let|var)\\s+${name}\\s*(?::\\s*[^=;]+)?=`, 'g');
  let last = null;
  let m;
  while ((m = re.exec(text))) {
    if (m.index < beforeIndex) last = m;
    else break;
  }
  if (!last) return '';
  return balancedObjectAfter(text, last.index);
}

/** Count unbounded firestoreRunQuery calls in a source string. */
export function analyzeSource(text) {
  const unbounded = [];
  const callRe = /firestoreRunQuery\s*\(/g;
  let m;
  while ((m = callRe.exec(text))) {
    if (/function\s+$/.test(text.slice(Math.max(0, m.index - 20), m.index))) continue; // definition, not a call
    // second argument
    let i = m.index + m[0].length;
    let depth = 1;
    let argStart = i;
    let commaSeen = false;
    let arg = '';
    for (; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === '(' || ch === '[' || ch === '{') depth += 1;
      else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
      if (depth === 0) break;
      if (ch === ',' && depth === 1) {
        if (!commaSeen) { commaSeen = true; argStart = i + 1; continue; }
        break; // end of the structuredQuery argument (third arg follows)
      }
      if (commaSeen) arg += ch;
    }
    const argText = arg.trim();
    let objectText = '';
    if (argText.startsWith('{')) objectText = argText;
    else if (/^[A-Za-z_$][\w$]*$/.test(argText)) {
      objectText = declarationFor(text, argText, m.index) + '\n' + text.slice(m.index, m.index + 1200);
      // account for incremental `q.limit = ...` assignments
      const limRe = new RegExp(`${argText}\\s*\\.\\s*limit\\s*=`, 'g');
      if (limRe.test(text)) objectText += '\nlimit';
    }
    for (const sp of objectText.matchAll(/\.\.\.\s*([A-Za-z_$][\w$]*)/g)) {
      objectText += '\n' + declarationFor(text, sp[1], m.index);
    }
    const bounded = /\blimit\s*:/.test(objectText) || /\blimit\s*=/.test(objectText) || /\blimit\b\s*[,}]/.test(objectText);
    if (!bounded) {
      const line = text.slice(0, m.index).split('\n').length;
      unbounded.push({ line, arg: argText.slice(0, 60) });
    }
  }
  return { unbounded };
}

function walk(dir, visit) {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, visit);
    else if (e.name.endsWith('.ts')) visit(p);
  }
}

export function analyze(root) {
  const byFile = {};
  walk(path.join(root, 'supabase/functions'), (abs) => {
    const rel = path.relative(root, abs);
    const { unbounded } = analyzeSource(fs.readFileSync(abs, 'utf8'));
    if (unbounded.length) byFile[rel] = unbounded.length;
  });
  return { unboundedReads: byFile };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = analyze(process.cwd());
  const total = Object.values(result.unboundedReads).reduce((s, n) => s + n, 0);
  console.log('Edge Firestore unbounded runQuery:', total, JSON.stringify(result.unboundedReads));
  process.exit(total ? 1 : 0);
}
