import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';

const script = fs.readFileSync('scripts/scan-secrets.mjs', 'utf8');

describe('CI secret scan', () => {
  it('checks tracked env files and live provider key patterns', () => {
    expect(script).toContain("git', ['ls-files']");
    expect(script).toContain('sk_live_');
    expect(script).toContain('PRIVATE KEY');
    expect(script).toContain('SUPABASE_SERVICE_ROLE_KEY');
    expect(script).toContain('process.exit(1)');
  });
});
