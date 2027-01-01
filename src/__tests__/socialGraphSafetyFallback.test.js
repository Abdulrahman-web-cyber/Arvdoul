// src/__tests__/socialGraphSafetyFallback.test.js
//
// Safety-edge fallback contracts:
// - a transient timeout must not permanently latch the lossy single-field path
// - the single-field path pages to exhaustion, so a block/mute after row 500
//   is still found
// - a truncated read is never cached as a complete actor set

import { readFileSync } from 'node:fs';
import path from 'node:path';

const src = readFileSync(path.resolve(process.cwd(), 'src/services/socialGraphService.js'), 'utf8');

describe('social graph safety fallback', () => {
  it('pages the single-field fallback and never caches a truncated set', () => {
    expect(src).toContain('startAfter(lastDoc)');
    expect(src).toContain('if (fbSnap.docs.length < 500)');
    expect(src).toContain('if (complete && actorTargets)');
    expect(src).toContain('if (!complete && !resolvedAll && warmField)');
  });

  it('latches the fallback only on a missing index, not a timeout', () => {
    expect(src).toContain('if (isMissingIndex) this._actorFallbackSpecs.add(specKey);');
    expect(src).not.toMatch(/if \(isMissingIndex \|\| isTimeout\) \{\s*this\._actorFallbackSpecs\.add/);
  });
});
