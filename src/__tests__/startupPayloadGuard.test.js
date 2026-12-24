import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('startup payload discipline', () => {
  test('preloads the shell dependency graph without route-only heavy vendors', () => {
    const config = read('vite.config.js');
    expect(config).toMatch(/modulePreload:\s*\{/);
    // The resolver is the guard that keeps a lazy route's renderer out of the
    // first paint; Vite otherwise emits a preload for every dependency of every
    // dynamic import.
    expect(config).toMatch(/resolveDependencies/);
    expect(config).toMatch(/konva-vendor/);
    expect(config).toMatch(/ImageEditor/);
    expect(config).toContain("'firebase-core'");
    expect(config).toContain("'firebase-firestore'");
    expect(config).toContain("'firebase-extras'");
    expect(config).not.toMatch(/editor-vendor|canvas-vendor|emoji-vendor/);
  });

  test('heavy media and editor libraries load on demand', () => {
    const hls = read('src/hooks/useHlsVideo.js');
    expect(hls).not.toMatch(/^import Hls from 'hls\.js'/m);
    expect(hls).toContain("import('hls.js')");

    // The chat emoji UI is the in-house drawer (no `emoji-picker-react`
    // bundle); the heavy dependency must not come back to the startup path.
    const input = read('src/components/messaging/MessageInput.jsx');
    expect(input).toContain("import EmojiDrawer from './EmojiDrawer'");
    expect(input).not.toContain('emoji-picker-react');
  });
});
