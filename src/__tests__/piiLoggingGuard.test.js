/**
 * A raw email/phone passed as a log argument bypasses the structured logger's
 * key-based redaction: `logger.warn('sent to', email)` writes the address to
 * the console and the remote sink verbatim. Auth paths used to do exactly that.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PII_LOG = /logger\.\w+\([^;\n]*,\s*(?:[A-Za-z_$][\w$]*\.)?(?:email|phone|phoneNumber|userEmail)\s*\)/;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(js|jsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe('PII never reaches a log argument', () => {
  test('the detector recognises the regression', () => {
    expect("logger.warn('sent to', email);").toMatch(PII_LOG);
    expect("logger.warn('sent to', user.email);").toMatch(PII_LOG);
    expect("logger.warn('sent', { email });").not.toMatch(PII_LOG);
  });

  test('no src module logs a raw email or phone identifier', () => {
    const offenders = walk(root)
      .filter((file) => PII_LOG.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(root, file));
    expect(offenders).toEqual([]);
  });
});
