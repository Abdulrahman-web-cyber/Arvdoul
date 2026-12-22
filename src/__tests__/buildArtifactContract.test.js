import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateBuildArtifact } from '../../scripts/validate-build-artifact.mjs';

function fixture({ html, assets = true, sw = true, manifest = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arvdoul-dist-'));
  fs.writeFileSync(path.join(dir, 'index.html'), html ?? '<script type="module" src="/assets/app-abc123.js"></script>');
  if (assets) {
    fs.mkdirSync(path.join(dir, 'assets'));
    fs.writeFileSync(path.join(dir, 'assets/app-abc123.js'), 'console.log(1)');
  }
  if (sw) fs.writeFileSync(path.join(dir, 'sw.js'), '');
  if (manifest) fs.writeFileSync(path.join(dir, 'manifest.json'), '{}');
  return dir;
}

describe('production build artifact contract', () => {
  it('accepts a hashed bundle with service worker and manifest', () => {
    expect(validateBuildArtifact(fixture())).toEqual([]);
  });

  it('rejects unresolved environment placeholders and missing PWA assets', () => {
    const errors = validateBuildArtifact(fixture({ html: '<script src="/assets/app.js">VITE_SUPABASE_URL</script>', assets: false, sw: false, manifest: false }));
    expect(errors).toContain('index.html contains an unresolved VITE_* placeholder');
    expect(errors).toContain('no JavaScript bundles under dist/assets');
    expect(errors).toContain('missing dist/sw.js');
    expect(errors).toContain('missing dist/manifest.json');
  });
});
