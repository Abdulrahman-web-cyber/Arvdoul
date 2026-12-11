import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('startup payload discipline', () => {
  test('does not preload every lazy route chunk in the document shell', () => {
    const config = read('vite.config.js');
    expect(config).toMatch(/modulePreload:\s*false/);
    expect(config).toContain("'firebase-core'");
    expect(config).toContain("'firebase-firestore'");
    expect(config).toContain("'firebase-extras'");
    expect(config).toContain("'konva-vendor'");
    expect(config).not.toMatch(/editor-vendor|canvas-vendor|emoji-vendor/);
  });

  test('heavy media and editor libraries load on demand', () => {
    const hls = read('src/hooks/useHlsVideo.js');
    expect(hls).not.toMatch(/^import Hls from 'hls\.js'/m);
    expect(hls).toContain("import('hls.js')");

    const input = read('src/components/messaging/MessageInput.jsx');
    expect(input).toContain("lazy(() => import('emoji-picker-react'))");
  });
});
