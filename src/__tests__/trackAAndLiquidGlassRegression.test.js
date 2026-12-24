/**
 * Regression & Verification Suite:
 * - Track A: Share/Copy-Link deduplication, Profile/Social Graph counts & caching,
 *   Connections mutual pagination & Stories Rings, Notifications reliability & Rings,
 *   and Stories/Vibes query + moderation + seen hydration.
 * - Track B: Liquid Glass Material A–F tokens, CSS fallback tiers, and zero-glow sweep.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, '../..');

const read = (relPath) => fs.readFileSync(path.join(root, relPath), 'utf8');

function walkFiles(dir, exts = ['.js', '.jsx', '.ts', '.tsx']) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '__tests__' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

describe('Track A1 — Share & Copy-Link Deduplication', () => {
  test('firestore.rules grants owner read (get, list) on deterministic shares/{shareId}', () => {
    const rules = read('firestore.rules');
    expect(rules).toMatch(/match\s+\/shares\/\{shareId\}[\s\S]*?allow\s+get:[\s\S]*?shareId\.matches\(/);
    expect(rules).toMatch(/match\s+\/shares\/\{shareId\}[\s\S]*?allow\s+list:\s*if\s+isSignedIn\(\)\s*&&\s*\(resource\.data\.userId\s*==\s*uid\(\)/);
  });

  test('firestoreService.sharePost deduplicates repeat shares/copies per (userId, postId)', () => {
    const src = read('src/services/firestoreService.js');
    expect(src).toMatch(/doc\(collection\(this\.firestore,\s*['"]shares['"]\),\s*`\$\{userId\}_\$\{postId\}`\)/);
    expect(src).toContain('alreadyShared');
    expect(src).toContain('counted:');
  });

  test('share callers check res.counted before bumping UI share counters', () => {
    for (const rel of [
      'src/screens/PostCard.jsx',
      'src/screens/PostOptionsDrawer.jsx',
      'src/screens/PostDetails.jsx',
      'src/components/profile/ProfileFeedGrid.jsx',
    ]) {
      const src = read(rel);
      expect(src).toMatch(/sharePost(\?\.)?\(/);
      expect(src).toMatch(/counted/);
    }
  });
});

describe('Track A2 — Profile & Social Graph Counts + Caching', () => {
  test('socialGraphService exports listMutualConnections with cursor pagination', () => {
    const src = read('src/services/socialGraphService.js');
    expect(src).toMatch(/listMutualConnections\s*\(/);
    expect(src).toContain('nextCursor');
    expect(src).toContain('hasMore');
  });

  test('ProfilePublicScreen & ProfileMyScreen resolve live likes without coercing unknown to 0', () => {
    const pub = read('src/screens/Profile/ProfilePublicScreen.jsx');
    const my = read('src/screens/Profile/ProfileMyScreen.jsx');
    expect(pub).toContain('resolvedLiveLikes');
    expect(pub).toContain('likesReceived: resolvedLikes');
    expect(my).toMatch(/likesCount|likesReceived/);
  });
});

describe('Track A3 & A4 — Connections & Notifications + Stories Ring Wiring', () => {
  test('ConnectionsScreen hydrates vibeRingMap cleanly and renders ProfileAvatar without nested buttons', () => {
    const src = read('src/screens/Profile/ConnectionsScreen.jsx');
    expect(src).toContain('getUserVibeRingStates');
    expect(src).toContain('vibeRingMap');
    expect(src).toMatch(/hasStory=\{Boolean\((ring|vibeRingMap\.get\([^)]+\))\?\.hasStory\)\}/);
    expect(src).toMatch(/hasUnseen=\{Boolean\((ring|vibeRingMap\.get\([^)]+\))\?\.hasUnseen\)\}/);
    expect(src).not.toMatch(/Number\(summaryCount\)/);
  });

  test('NotificationsScreen surfaces errors, supports Earlier toggle, and wires vibeRingMap rings', () => {
    const src = read('src/screens/NotificationsScreen.jsx');
    const svc = read('src/services/notificationsService.js');
    const rl = read('src/utils/RateLimiter.js');
    expect(src).toContain('getUserVibeRingStates');
    expect(src).toContain('vibeRingMap');
    expect(src).toContain('Earlier');
    expect(svc).toMatch(/invalidate:\s*\(/);
    expect(svc).toMatch(/deleteDoc|unreadCount/);
    expect(rl).toContain('this.prefix');
  });
});

describe('Track A5 — Stories / Vibes Query, Moderation, Seen Hydration & Composite Index', () => {
  test('firestore.indexes.json includes composite index on stories(userId ASC, isDeleted ASC, createdAt DESC)', () => {
    const idx = JSON.parse(read('firestore.indexes.json'));
    const hasStoriesIdx = idx.indexes.some(
      (i) =>
        i.collectionGroup === 'stories' &&
        i.fields?.[0]?.fieldPath === 'userId' &&
        i.fields?.[1]?.fieldPath === 'isDeleted' &&
        i.fields?.[2]?.fieldPath === 'createdAt'
    );
    expect(hasStoriesIdx).toBe(true);
  });

  test('storyService exposes getUserVibeRingStates and profileStore passes viewerId to loadStories', () => {
    const storySrc = read('src/services/storyService.js');
    const storeSrc = read('src/store/profileStore.js');
    const fnSrc = read('functions/stories.js');
    expect(storySrc).toMatch(/getUserVibeRingStates\s*\(/);
    expect(storeSrc).toMatch(/getUserStories\([\s\S]*viewerId/);
    expect(fnSrc).not.toMatch(/where\(['"]moderationStatus['"],\s*['"]==['"],\s*['"]approved['"]\)/);
  });
});

describe('Track B — Liquid Glass Material A–F Tokens & Zero-Glow Sweep', () => {
  test('tokens.js, tokens.json, tokens.css, and tailwind.css define Material A–F + adaptive fallbacks', () => {
    const js = read('src/design-system/tokens.js');
    const json = JSON.parse(read('src/design-system/tokens.json'));
    const css = read('src/design-system/tokens.css');
    const tw = read('src/styles/tailwind.css');

    for (const lvl of ['A', 'B', 'C', 'D', 'E', 'F']) {
      expect(json.materials).toHaveProperty(lvl);
      expect(js).toContain(`${lvl}:`);
      const lower = lvl.toLowerCase();
      expect(css).toContain(`--arv-material-${lower}-bg`);
      expect(tw).toContain(`.arv-glass-${lower}`);
    }
    expect(tw).toContain('[data-material-tier="frosted"]');
    expect(tw).toContain('[data-material-tier="solid"]');
  });

  test('glass tiers carry the liquid specular sheen, inner depth and heavy blur on elevated materials', () => {
    const css = read('src/design-system/tokens.css');
    const tw = read('src/styles/tailwind.css');
    const js = read('src/design-system/tokens.js');
    const json = JSON.parse(read('src/design-system/tokens.json'));

    expect(js).toContain('sheen:');
    expect(js).toContain('undershineDark:');
    expect(json.glass.sheen).toBe('rgba(255, 255, 255, 0.18)');
    expect(json.glass.undershineDark).toBe('rgba(0, 0, 19, 0.28)');
    expect(css).toContain('--arv-glass-sheen');
    expect(css).toContain('--arv-glass-sheen-soft');
    expect(css).toContain('--arv-glass-undershine');
    expect(tw).toMatch(/linear-gradient\(135deg, var\(--arv-glass-sheen\)/);
    expect(tw).toMatch(/\.arv-glass-f \{[\s\S]*?var\(--arv-glass-blur-heavy\)/);
    expect(tw).toMatch(/\.arv-glass-d \{[\s\S]*?var\(--arv-glass-blur-heavy\)/);
    expect(tw).toMatch(/inset 0 -1px 0 var\(--arv-glass-undershine\)/);
  });

  test('no production UI file contains neon glow shadow blurs', () => {
    const srcFiles = walkFiles(path.join(root, 'src'));
    const banned = /shadow-\[0_0_|drop-shadow-\[0_0_|shadow-arvdoul-glow|shadow-purple-|shadow-violet-|shadow-indigo-/;
    const hits = [];
    for (const file of srcFiles) {
      const content = fs.readFileSync(file, 'utf8');
      if (banned.test(content)) {
        hits.push(path.relative(root, file));
      }
    }
    expect(hits).toEqual([]);
  });
});
