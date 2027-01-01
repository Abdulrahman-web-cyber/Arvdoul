// src/__tests__/vibeBackgroundPublish.test.js
//
// Publishing a Vibe must not hold the user hostage. The HUD offers "Continue in
// background"; the publish promise keeps running, and a result that arrives
// after the composer unmounted only notifies (it must never navigate a screen
// the user already left to /stories).

import { readFileSync } from 'node:fs';
import path from 'node:path';

const read = (rel) => readFileSync(path.resolve(process.cwd(), rel), 'utf8');

describe('Vibe background publishing', () => {
  const screen = read('src/screens/CreateStory.jsx');
  const overlay = read('src/components/vibes/studio/VibePreviewAndPublishModals.jsx');

  it('the HUD offers a non-destructive continue-in-background action', () => {
    expect(overlay).toContain('Continue in background');
    expect(overlay).toMatch(/onMinimize\s*&&/);
    expect(screen).toMatch(/onMinimize=\{handleMinimizeUpload\}/);
  });

  it('minimizing hides the HUD without aborting the upload', () => {
    const fn = screen.slice(screen.indexOf('const handleMinimizeUpload'), screen.indexOf('const handleCancelUpload'));
    expect(fn).toContain('setUploadState(VIBE_UPLOAD_STATES.IDLE)');
    expect(fn).not.toContain('abort(');
  });

  it('post-unmount completion notifies instead of navigating the abandoned screen', () => {
    expect(screen).toContain('isMountedRef');
    expect(screen).toMatch(/if \(isMountedRef\.current\) \{[\s\S]{0,200}navigate\('\/stories'/);
    expect(screen).toMatch(/else if \(!wasCancelled\) \{[\s\S]{0,120}toast\.error/);
  });
});
