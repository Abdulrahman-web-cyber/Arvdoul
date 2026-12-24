/**
 * A <button> without a type defaults to submit. Inside a form that turns an
 * unrelated control (visibility toggle, clear, close, menu item) into a second
 * submit target, which silently fires the form's onSubmit. This guard requires
 * every JSX button to declare its intent.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parse } from '@babel/parser';

const ROOT = path.resolve(process.cwd(), 'src');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue;
      walk(full, out);
    } else if (entry.name.endsWith('.jsx')) {
      out.push(full);
    }
  }
  return out;
}

function visit(node, onNode, stack = []) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) visit(child, onNode, stack);
    return;
  }
  if (typeof node.type !== 'string') return;
  onNode(node, stack);
  if (node.type === 'JSXElement') {
    const next = [...stack, node];
    visit(node.openingElement, onNode, next);
    visit(node.children, onNode, next);
    visit(node.closingElement, onNode, next);
    return;
  }
  for (const key of Object.keys(node)) {
    if (['loc', 'start', 'end', 'leadingComments', 'trailingComments', 'innerComments'].includes(key)) continue;
    visit(node[key], onNode, stack);
  }
}

describe('every JSX button declares its type', () => {
  test('no <button> relies on the implicit submit default', () => {
    const offenders = [];
    for (const file of walk(ROOT)) {
      const source = fs.readFileSync(file, 'utf8');
      const ast = parse(source, { sourceType: 'module', plugins: ['jsx'] });
      visit(ast.program, (node, stack) => {
        if (node.type !== 'JSXOpeningElement') return;
        if (node.name?.type !== 'JSXIdentifier' || node.name.name !== 'button') return;
        const typeAttr = node.attributes.find(
          (attr) => attr.type === 'JSXAttribute' && attr.name?.name === 'type'
        );
        if (!typeAttr) {
          const insideForm = stack.some((el) => el.openingElement?.name?.name === 'form');
          offenders.push(`${path.relative(process.cwd(), file)}:${node.loc.start.line}${insideForm ? ' (form)' : ''}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
