import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

describe('Supabase call expiry compare-and-set contract', () => {
  test('Firestore REST patch supports update-time preconditions', () => {
    const source = read('supabase/functions/_shared/firebaseAdminRest.ts');
    expect(source).toContain('updateTime?: string');
    expect(source).toContain("qs.set('currentDocument.updateTime', options.updateTime)");
  });

  test('call expiry refuses unconditional writes and uses the exact observed version', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    expect(worker).toContain('const callUpdateTime = String(callDoc.__updateTime || \'\')');
    expect(worker).toContain('refusing an unconditional timeout write');
    expect(worker).toContain('updateTime: callUpdateTime');
  });
});
