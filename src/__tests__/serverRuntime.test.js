import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));

describe('self-hosted server runtime', () => {
  it('does not run TypeScript without a supported Node type-stripping runtime', () => {
    expect(pkg.scripts.start).toContain('--experimental-strip-types');
    expect(pkg.scripts.start).toContain('server.ts');
    expect(pkg.engines.node).not.toBe('>=22.0.0');
  });

  it('keeps firebase-admin available in a production install', () => {
    expect(pkg.dependencies['firebase-admin']).toBeTruthy();
    expect(pkg.devDependencies['firebase-admin']).toBeUndefined();
  });
});
