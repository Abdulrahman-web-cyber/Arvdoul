/**
 * Create Post performance + publish-integrity guard.
 *
 * The composer used to import every editor chunk as soon as the launcher
 * mounted, and every icon through a namespace import (which defeats tree
 * shaking). Step 3 also fetched analytics/payout data before its section was
 * ever opened. These are source-level invariants because the regressions are
 * invisible to a render test and only show up as a slow first paint / extra
 * Firestore reads.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('Create Post lazy loading', () => {
  test('route intent warms only the composer shell, never every editor', () => {
    const src = read('src/utils/routePrefetcher.js');
    expect(src).not.toContain('CREATE_POST_EDITOR_LOADERS');
    expect(src).not.toMatch(/prefetchCreatePostAll[\s\S]{0,200}Promise\.allSettled/);
    expect(src).toMatch(/create-post[\s\S]{0,180}load:\s*\(\)\s*=>\s*prefetchCreatePost\(\)/);
  });

  test('opening the launcher does not trigger an all-editor prefetch', () => {
    const src = read('src/screens/CreatePost.jsx');
    expect(src).not.toMatch(/prefetchCreatePostAll\s*\(/);
    expect(src).not.toMatch(/preloadEditor\('text'\)/);
    expect(src).not.toMatch(/preloadEditor\('image'\)/);
  });

  test('composer modules import icons by name so unused icons are tree-shaken', () => {
    const dir = path.join(root, 'src/screens/CreatePost');
    const files = [
      path.join(root, 'src/screens/CreatePost.jsx'),
      ...fs.readdirSync(dir)
        .filter((f) => f.endsWith('.jsx') && f !== 'ImageEditor.jsx')
        .map((f) => path.join(dir, f)),
      ...fs.readdirSync(path.join(dir, 'sections'))
        .filter((f) => f.endsWith('.jsx'))
        .map((f) => path.join(dir, 'sections', f)),
    ];
    const offenders = files.filter((file) =>
      /import \* as Icons from 'lucide-react'/.test(fs.readFileSync(file, 'utf8'))
    );
    expect(offenders.map((f) => path.relative(root, f))).toEqual([]);
  });

  test('a named icon import never shadows a browser constructor', () => {
    const dir = path.join(root, 'src/screens/CreatePost');
    const files = [
      path.join(root, 'src/screens/CreatePost.jsx'),
      ...fs.readdirSync(dir).filter((f) => f.endsWith('.jsx')).map((f) => path.join(dir, f)),
      ...fs.readdirSync(path.join(dir, 'sections'))
        .filter((f) => f.endsWith('.jsx'))
        .map((f) => path.join(dir, 'sections', f)),
    ];
    const collisions = [];
    for (const file of files) {
      const src = fs.readFileSync(file, 'utf8');
      const iconImport = src.match(/import \{([^}]*)\} from 'lucide-react'/);
      if (!iconImport) continue;
      const names = iconImport[1]
        .split(',')
        .map((entry) => entry.trim().split(/\s+as\s+/).pop().trim())
        .filter(Boolean);
      for (const name of names) {
        // `new Image()` is the DOM constructor; importing the lucide `Image`
        // icon made it "not a constructor" at runtime.
        if (new RegExp(`new ${name}\\s*\\(`).test(src)) {
          collisions.push(`${path.relative(root, file)}: ${name}`);
        }
      }
    }
    expect(collisions).toEqual([]);
  });

  test('analytics and payout reads wait until their Step 3 section is visible', () => {
    for (const rel of [
      'src/screens/CreatePost/sections/ComposerAnalyticsSection.jsx',
      'src/screens/CreatePost/sections/CreatorProgramsSection.jsx',
    ]) {
      const src = read(rel);
      expect(src).toContain('useInViewport');
      expect(src).toMatch(/if \(!user\?\.uid \|\| !sectionVisible\) return undefined;/);
      expect(src).toContain('ref={sectionRef}');
    }
  });
});
