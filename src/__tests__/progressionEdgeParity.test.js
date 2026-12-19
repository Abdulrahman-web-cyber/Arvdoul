// src/__tests__/progressionEdgeParity.test.js
//
// Guards exact parity between the canonical single source of truth
// (src/shared/levelConfig.cjs & src/utils/CountersManager.js) and the
// Supabase Edge server-authoritative progression & analytics engine
// (supabase/functions/_shared/progressionHandlers.ts).

import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { SUPABASE_EDGE_ROUTES } from '../services/supabaseEdgeClient.js';

const require = createRequire(import.meta.url);
const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const levelConfig = require('../shared/levelConfig.cjs');

const PROGRESSION_RPCS = [
  'awardExperience',
  'recordActiveDay',
  'evaluateAchievements',
  'claimTitle',
  'setActiveTitle',
  'applyForCreator',
  'trackProfileView',
];

function parseObjectBlock(source, marker, fromValue = false) {
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`Marker not found: ${marker}`);
  const searchFrom = fromValue ? source.indexOf('Object.freeze(', start) : start;
  if (searchFrom === -1) throw new Error(`Object.freeze not found after: ${marker}`);
  const openBrace = source.indexOf('{', searchFrom);
  let depth = 0;
  for (let i = openBrace; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(openBrace, i + 1);
    }
  }
  throw new Error(`Unclosed block for marker: ${marker}`);
}

describe('Progression & analytics Supabase Edge parity', () => {
  const progressionSrc = read('supabase/functions/_shared/progressionHandlers.ts');
  const socialGatewaySrc = read('supabase/functions/social-gateway/index.ts');
  const interactiveSrc = read('supabase/functions/_shared/interactiveHandlers.ts');
  const countersSrc = read('src/utils/CountersManager.js');

  test('all 7 progression and analytics RPCs are routed in both client and social-gateway', () => {
    for (const rpc of PROGRESSION_RPCS) {
      expect(SUPABASE_EDGE_ROUTES[rpc]).toEqual({
        fn: 'social-gateway',
        path: `/rpc/${rpc}`,
      });
      expect(socialGatewaySrc).toContain(`if (rpc === '${rpc}')`);
    }
  });

  test('XP_RULES in progressionHandlers.ts exactly match src/shared/levelConfig.cjs', () => {
    const block = parseObjectBlock(progressionSrc, 'export const XP_RULES', true);
    const edgeRules = {};
    const entryRe = /([a-z_]+)\s*:\s*\{\s*xp\s*:\s*(\d+)\s*,\s*dailyCap\s*:\s*(\d+)\s*\}/g;
    let m;
    while ((m = entryRe.exec(block)) !== null) {
      edgeRules[m[1]] = { xp: Number(m[2]), dailyCap: Number(m[3]) };
    }

    const canonicalKeys = Object.keys(levelConfig.XP_RULES).sort();
    expect(Object.keys(edgeRules).sort()).toEqual(canonicalKeys);
    for (const key of canonicalKeys) {
      expect(edgeRules[key]).toEqual(levelConfig.XP_RULES[key]);
    }
  });

  test('LEVEL_GATES.creatorProfile and ROYAL_ELIGIBILITY match src/shared/levelConfig.cjs', () => {
    const gatesBlock = parseObjectBlock(progressionSrc, 'export const LEVEL_GATES');
    const creatorGateMatch = gatesBlock.match(/creatorProfile\s*:\s*(\d+)/);
    expect(creatorGateMatch).not.toBeNull();
    expect(Number(creatorGateMatch[1])).toBe(levelConfig.LEVEL_GATES.creatorProfile);

    const royalBlock = parseObjectBlock(progressionSrc, 'export const ROYAL_ELIGIBILITY', true);
    for (const titleKey of ['duke', 'king']) {
      const subBlock = parseObjectBlock(royalBlock, `${titleKey}:`);
      const canonical = levelConfig.ROYAL_ELIGIBILITY[titleKey];
      for (const [field, expected] of Object.entries(canonical)) {
        if (typeof expected === 'number') {
          const numMatch = subBlock.match(new RegExp(`${field}\\s*:\\s*(\\d+)`));
          expect(numMatch).not.toBeNull();
          expect(Number(numMatch[1])).toBe(expected);
        } else {
          expect(subBlock).toMatch(new RegExp(`${field}\\s*:\\s*${expected}`));
        }
      }
    }
  });

  test('hashString matches src/utils/CountersManager.js for counter_shards parity', () => {
    const clientMatch = countersSrc.match(/function hashString\(str\)\s*\{[\s\S]*?\n\}/);
    const edgeMatch = progressionSrc.match(/export function hashString\(str: string\): string\s*\{[\s\S]*?\n\}/);
    expect(clientMatch).not.toBeNull();
    expect(edgeMatch).not.toBeNull();

    // Compile both functions safely in-process and compare outputs across sample doc paths.
    const clientHash = new Function(`${clientMatch[0]}; return hashString;`)();
    const edgeBody = edgeMatch[0]
      .replace('export function hashString(str: string): string', 'function hashString(str)');
    const edgeHash = new Function(`${edgeBody}; return hashString;`)();

    const samples = [
      'profile_analytics/user_abc123',
      'users/uid_0000000000000000001',
      'posts/post-xyz-99',
      'empty',
      '',
    ];
    for (const s of samples) {
      expect(edgeHash(s)).toBe(clientHash(s));
    }
  });

  test('activeTitle is persisted as an object { id, name, icon, domain } per AGENTS.md invariant', () => {
    const idx = progressionSrc.indexOf('export async function handleSetActiveTitle');
    expect(idx).toBeGreaterThan(-1);
    const fnSlice = progressionSrc.slice(idx, idx + 2200);
    expect(fnSlice).toMatch(/const activeTitle\s*=\s*\{\s*id\s*:\s*titleId,/);
    expect(fnSlice).toContain('name:');
    expect(fnSlice).toContain('icon:');
    expect(fnSlice).toContain('domain:');
  });

  test('interactiveHandlers awards server-authoritative XP for civic votes and Q&A', () => {
    expect(interactiveSrc).toContain("import { awardXpSafeInternal } from './progressionHandlers.ts';");
    expect(interactiveSrc).toContain("awardXpSafeInternal(supabase, caller.uid, 'civic_vote_cast'");
    expect(interactiveSrc).toContain("awardXpSafeInternal(supabase, caller.uid, 'answer_created'");
    expect(interactiveSrc).toContain("awardXpSafeInternal(supabase, outcome.acceptedUserId, 'answer_accepted'");
  });

  test('PassportScreen & LevelRoadmapScreen preserve honest non-coin and non-government copy', () => {
    const roadmap = read('src/screens/Profile/LevelRoadmapScreen.jsx');
    const passport = read('src/screens/Citizenship/PassportScreen.jsx');
    const passportSvc = read('src/services/passportService.js');

    expect(roadmap).not.toMatch(/Claim level-up coin rewards/i);
    expect(roadmap).toContain('Explore unlocked features, titles &amp; civic privileges');
    expect(passport).toContain('arvdoul:xp_updated');
    expect(passport).toContain('arvdoul:level_up');
    expect(passportSvc).toContain('Registered Member');
    expect(passportSvc).toContain('ARV-REG-01');
  });
});
