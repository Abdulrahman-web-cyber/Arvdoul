// src/__tests__/platformPolishPassV5.test.js
//
// Twenty polish tasks. The QR rows are behavioural (the parser is now a real
// unit); the rest pin behaviour that must not regress.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from '@jest/globals';
import { createRequire } from 'node:module';

import { parseQRPayload, describeQRRejection, isArvdoulHost } from '../utils/qrPayload.js';
import { formatCompactCount, formatCountUnknown } from '../lib/displayValue.js';
import { formatCount } from '../lib/searchUtils.jsx';

const root = process.cwd();
const read = (p) => readFileSync(join(root, p), 'utf8');
const require = createRequire(import.meta.url);

describe('QR payload: one parser, real behaviour', () => {
  it('accepts every Arvdoul link shape', () => {
    expect(parseQRPayload('https://arvdoul.app/profile/ada')).toMatchObject({ ok: true, target: 'ada', kind: 'route' });
    expect(parseQRPayload('https://arvdoul.app/profile/public/ada')).toMatchObject({ ok: true, target: 'ada' });
    expect(parseQRPayload('https://arvdoul.app/u/ada')).toMatchObject({ ok: true, target: 'ada' });
    expect(parseQRPayload('https://arvdoul.app/passport/ada')).toMatchObject({ ok: true, target: 'ada' });
    expect(parseQRPayload('https://arvdoul.app/explore?uid=ada')).toMatchObject({ ok: true, target: 'ada', kind: 'query' });
    expect(parseQRPayload('arvdoul://user/ada')).toMatchObject({ ok: true, target: 'ada', kind: 'deeplink' });
    expect(parseQRPayload('/profile/ada')).toMatchObject({ ok: true, target: 'ada', kind: 'route' });
    expect(parseQRPayload('ARV-XYZ123')).toMatchObject({ ok: true, target: 'XYZ123', kind: 'code' });
    expect(parseQRPayload('@ada')).toMatchObject({ ok: true, target: 'ada', kind: 'handle' });
  });

  it('refuses a link to another host instead of navigating in-app', () => {
    const result = parseQRPayload('https://attacker.example/profile/victim');
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('foreign_link');
    expect(describeQRRejection('foreign_link')).toMatch(/another site/i);
  });

  it('refuses a payload that is not an Arvdoul code', () => {
    expect(parseQRPayload('WIFI:S:HomeNet;T:WPA;P:secret;;')).toMatchObject({ ok: false, reason: 'not_arvdoul' });
    expect(parseQRPayload('https://arvdoul.app/settings')).toMatchObject({ ok: false, reason: 'no_profile_route' });
    expect(parseQRPayload('   ')).toMatchObject({ ok: false, reason: 'empty' });
  });

  it('flags a bare token as unverified rather than treating it as a handle', () => {
    const result = parseQRPayload('ada2026');
    expect(result).toMatchObject({ ok: true, target: 'ada2026', kind: 'bare', unverified: true });
  });

  it('recognises Arvdoul hosts only', () => {
    expect(isArvdoulHost('arvdoul.app')).toBe(true);
    expect(isArvdoulHost('arvdoul-8057b.web.app')).toBe(true);
    expect(isArvdoulHost('evil-arvdoul.app')).toBe(false);
    expect(isArvdoulHost('notarvdoul.app')).toBe(false);
  });
});

describe('QR scanner', () => {
  const src = () => read('src/components/profile/ProfileQRScannerModal.jsx');

  it('uses the shared parser instead of a private copy', () => {
    expect(src()).toContain("from '../../utils/qrPayload.js'");
    expect(src()).not.toContain('const parseQRContent = useCallback');
  });

  it('keeps scanning after an unusable code instead of freezing', () => {
    const code = src();
    // A rejected payload must surface a hint and fall through to the next frame.
    expect(code).toContain('setScanHint(describeQRRejection(result.reason))');
    expect(code).toMatch(/setScanHint\(describeQRRejection\(result\.reason\)\);\s*\n\s*\}\s*\n\s*\}/);
    expect(code).toContain('animFrameRef.current = requestAnimationFrame(scanFrame);');
  });

  it('renders the rejection hint politely', () => {
    const code = src();
    expect(code).toContain('{scanHint && !scannedResult && !lookupError && (');
    expect(code).toContain('aria-live="polite"');
  });

  it('routes manual entry through the same parser', () => {
    expect(src()).toContain('const result = parseQRPayload(manualInput.trim());');
  });
});

describe('one count-formatting policy', () => {
  it('compacts in a single implementation', () => {
    expect(formatCompactCount(999)).toBe('999');
    expect(formatCompactCount(1200)).toBe('1.2K');
    expect(formatCompactCount(1_250_000)).toBe('1.3M');
    expect(formatCompactCount(null)).toBe('—');
    expect(formatCompactCount(0)).toBe('0');
  });

  it('keeps search delegating instead of re-rounding', () => {
    expect(formatCount(1200)).toBe(formatCompactCount(1200));
    expect(formatCount(undefined)).toBe('—');
    expect(read('src/lib/searchUtils.jsx')).toContain('return formatCompactCount(num);');
  });

  it('does not render an unknown count as a measured zero', () => {
    expect(formatCountUnknown(undefined)).toBe('—');
    expect(formatCountUnknown(0)).toBe('0');
  });
});

describe('player and feed invariants', () => {
  it('plays inline with a poster and an adaptive preload', () => {
    const code = read('src/components/Videos/VideoCard.jsx');
    expect(code).toContain('playsInline');
    expect(code).toContain('poster={thumbnail}');
    expect(code).toContain("preload={isActive ? 'auto' : 'none'}");
  });

  it('shows a real error state when search fails', () => {
    expect(read('src/hooks/useSearch.js')).toContain('setSearchError(');
    expect(read('src/screens/SearchScreen.jsx')).toMatch(/searchError/);
  });

  it('mounts an offline indicator', () => {
    expect(read('src/components/UI/OfflineIndicator.jsx')).toContain('navigator.onLine');
  });

  it('exports editor output from a real blob, never a fabricated success', () => {
    const code = read('src/screens/CreatePost/ImageEditor.jsx');
    expect(code).toContain('canvas.toBlob');
    expect(code).toMatch(/toDataURL\(MIME/);
  });
});

describe('level curve integrity', () => {
  const levelConfig = require('../../src/shared/levelConfig.cjs');

  it('has a strictly increasing XP requirement', () => {
    const levels = levelConfig.LEVELS || [];
    expect(levels.length).toBeGreaterThan(5);
    for (let i = 1; i < levels.length; i += 1) {
      expect(levels[i].level).toBe(levels[i - 1].level + 1);
      expect(levels[i].xpRequired).toBeGreaterThan(levels[i - 1].xpRequired);
    }
  });

  it('resolves a level at the boundary and past the last one', () => {
    const levels = levelConfig.LEVELS;
    const first = levelConfig.getLevelInfo(levels[0].xpRequired);
    expect(first.level).toBe(levels[0].level);
    const huge = levelConfig.getLevelInfo(levels[levels.length - 1].xpRequired * 10);
    expect(huge.level).toBe(levels[levels.length - 1].level);
  });

  it('gates royal standing on every dimension, never level alone', () => {
    const eligibility = levelConfig.getRoyalEligibility({ level: 99 });
    expect(eligibility.eligible).toBe(false);
  });
});
