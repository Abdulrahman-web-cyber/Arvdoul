import fs from 'node:fs';
import path from 'node:path';
import { parse } from '@babel/parser';

const ROOT = path.resolve(process.cwd(), 'src');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      walk(full, out);
    } else if (/\.(js|jsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function parseModule(src) {
  return parse(src, {
    sourceType: 'module',
    plugins: ['jsx', 'importAttributes', 'classProperties', 'optionalChaining', 'nullishCoalescingOperator', 'topLevelAwait'],
  });
}

function eachNode(node, visit) {
  if (!node || typeof node !== 'object') return;
  visit(node);
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end'
      || key === 'leadingComments' || key === 'trailingComments' || key === 'innerComments') continue;
    const value = node[key];
    if (Array.isArray(value)) value.forEach((child) => eachNode(child, visit));
    else if (value && typeof value.type === 'string') eachNode(value, visit);
  }
}

const KNOWN_BEST_EFFORT_EMPTY_CATCHES = new Set([
  // Existing pointer-capture and navigation telemetry cleanup in BottomNav.
  'src/components/Shared/BottomNav.jsx:708',
  'src/components/Shared/BottomNav.jsx:746',
  'src/components/Shared/BottomNav.jsx:964',
  'src/components/Shared/BottomNav.jsx:980',
  'src/components/Shared/BottomNav.jsx:996',
  'src/components/Shared/BottomNav.jsx:1013',
]);

describe('no swallowed errors', () => {
  const files = walk(ROOT);

  test('no empty-arrow catch remains in src', () => {
    const offenders = [];
    for (const file of files) {
      const src = fs.readFileSync(file, 'utf8');
      if (/catch\s*\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/.test(src)) {
        offenders.push(path.relative(process.cwd(), file));
      }
    }
    expect(offenders).toEqual([]);
  });

  test('no catch clause has an empty body in src', () => {
    const offenders = [];
    for (const file of files) {
      const src = fs.readFileSync(file, 'utf8');
      const ast = parseModule(src);
      eachNode(ast.program, (node) => {
        if (node.type !== 'CatchClause') return;
        const statements = node.body?.body;
        if (!Array.isArray(statements) || statements.length === 0) {
          const location = `${path.relative(process.cwd(), file)}:${src.slice(0, node.start).split('\n').length}`;
          if (!KNOWN_BEST_EFFORT_EMPTY_CATCHES.has(location)) offenders.push(location);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  test('every ignored failure is recorded through the helper', () => {
    const offenders = [];
    for (const file of files) {
      if (file.endsWith(`${path.sep}logIgnored.js`) || file.endsWith(`${path.sep}Logger.js`)) continue;
      const src = fs.readFileSync(file, 'utf8');
      if (!/\blogIgnored\s*\(/.test(src)) continue;
      const ast = parseModule(src);
      const imported = ast.program.body.some((node) => node.type === 'ImportDeclaration'
        && node.specifiers.some((specifier) => specifier.local?.name === 'logIgnored'));
      if (!imported) offenders.push(path.relative(process.cwd(), file));
    }
    expect(offenders).toEqual([]);
  });

  test('the ignored-failure helper records through the logger', () => {
    const helper = fs.readFileSync(path.join(ROOT, 'utils', 'logIgnored.js'), 'utf8');
    expect(helper).toContain('logger.debug');
    expect(helper).toContain('error?.message');
  });
});
