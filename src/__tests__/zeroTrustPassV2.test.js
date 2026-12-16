// src/__tests__/zeroTrustPassV2.test.js
//
// Regression pins for the zero-trust pass (F001-F0xx in
// docs/audits/ZERO_TRUST_PASS_V2.md). Each test locks a defect that was fixed:
// a money value that rendered "$NaN", a placeholder identity that leaked onto a
// public profile, an unbounded document a client could write past the rules,
// and a poll that could seed its own results.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import levelConfig from '../shared/levelConfig.cjs';
import {
  isPlaceholderName,
  isPlaceholderHandle,
  pickDisplayName,
  pickHandle,
  resolveCount,
  resolveLevelValue,
} from '../services/profileReadModel.js';

const ROOT = path.resolve(process.cwd());

const read = (relative) => readFileSync(path.join(ROOT, relative), 'utf8');

describe('money display never fabricates a value', () => {
  const { formatCoinsAsUsd, coinsToUsd, COINS_PER_DOLLAR } = levelConfig;

  it('renders a real balance at the canonical rate', () => {
    expect(COINS_PER_DOLLAR).toBe(200);
    expect(formatCoinsAsUsd(1000)).toBe('$5.00');
    expect(formatCoinsAsUsd(1)).toBe('$0.01');
    expect(formatCoinsAsUsd(0)).toBe('$0.00');
  });

  it('renders a placeholder instead of "$NaN" / "$Infinity"', () => {
    expect(formatCoinsAsUsd(NaN)).toBe('—');
    expect(formatCoinsAsUsd(Infinity)).toBe('—');
    expect(formatCoinsAsUsd(-Infinity)).toBe('—');
    expect(formatCoinsAsUsd('abc')).toBe('—');
    expect(formatCoinsAsUsd('')).toBe('—');
    expect(formatCoinsAsUsd(null)).toBe('—');
    expect(formatCoinsAsUsd(undefined)).toBe('—');
  });

  it('keeps a negative sign outside the currency symbol', () => {
    expect(formatCoinsAsUsd(-100)).toBe('-$0.50');
    expect(coinsToUsd(-100)).toBe(-0.5);
  });
});

describe('payout commission display matches the canonical fee', () => {
  const { getCreatorCapabilities, GIFT_PLATFORM_FEE_RATE } = levelConfig;

  it('falls back to the platform fee, never a second literal', () => {
    // An unknown tier must not advertise 15% while every tier charges 20%.
    expect(GIFT_PLATFORM_FEE_RATE).toBe(0.2);
    const caps = getCreatorCapabilities({ isCreator: false, level: 1, followerCount: 0 });
    expect(caps.payoutCommissionRate).toBe(GIFT_PLATFORM_FEE_RATE);
  });
});

describe('placeholder identities never render as a name', () => {
  it('rejects every placeholder the writers mint', () => {
    for (const placeholder of ['User', 'user', 'Creator', 'Mobile', 'User 1234', 'user 42', '12345']) {
      expect(isPlaceholderName(placeholder)).toBe(true);
      expect(isPlaceholderHandle(placeholder)).toBe(true);
    }
  });

  it('keeps a real name that merely starts with a placeholder word', () => {
    expect(isPlaceholderName('Mobile Legends')).toBe(false);
    expect(isPlaceholderName('Real Name')).toBe(false);
    expect(pickDisplayName(['User 1234'], { fallback: 'Creator' })).toBe('Creator');
    expect(pickHandle(['Mobile'])).toBeNull();
  });
});

describe('counts and levels are non-negative and finite', () => {
  it('clamps a negative or non-finite count instead of rendering it', () => {
    expect(resolveCount(-5)).toBe(0);
    expect(resolveCount(Infinity)).toBe(0);
    expect(resolveCount(NaN)).toBe(0);
    expect(resolveCount('7')).toBe(7);
    expect(resolveCount(3.9)).toBe(3);
    expect(resolveCount(undefined, 12)).toBe(12);
  });

  it('never reports a fractional or infinite level', () => {
    expect(resolveLevelValue(Infinity)).toBeNull();
    expect(resolveLevelValue(NaN)).toBeNull();
    expect(resolveLevelValue(3.9)).toBe(3);
    expect(resolveLevelValue(-2)).toBeNull();
  });
});

describe('Firestore rules bound the documents a client can write', () => {
  const rules = read('firestore.rules');

  it('pins a poll create to zero votes and bounded content', () => {
    // The top-level collection is indented four spaces; the same path also
    // exists as a Vibe subcollection six levels deep.
    const start = rules.indexOf('\n    match /polls/{pollId}');
    expect(start).toBeGreaterThan(-1);
    const block = rules.slice(start);
    const create = block.slice(0, block.indexOf('allow update, delete'));
    expect(create).toMatch(/request\.resource\.data\.get\('totalVotes', 0\) == 0/);
    expect(create).toMatch(/question\.size\(\) <= 300/);
    expect(create).toMatch(/options\.size\(\) <= 10/);
  });

  it('bounds post content and title on create and update', () => {
    const block = rules.slice(rules.indexOf('match /posts/{postId}'));
    const head = block.slice(0, block.indexOf('match /viewers/'));
    expect(head).toMatch(/request\.resource\.data\.get\('content', ''\)\.size\(\) <= 2200/);
    expect(head).toMatch(/request\.resource\.data\.get\('title', ''\)\.size\(\) <= 200/);
  });

  it('bounds comment bodies on both comment surfaces', () => {
    const occurrences = rules.match(/request\.resource\.data\.get\('content', ''\)\.size\(\) <= 1000/g) || [];
    expect(occurrences.length).toBeGreaterThanOrEqual(2);
  });

  it('bounds the profile identity card fields', () => {
    const block = rules.slice(rules.indexOf('match /profile_info/details'));
    expect(block).toMatch(/get\('bio', ''\)\.size\(\) <= 500/);
    expect(block).toMatch(/get\('website', ''\)\.size\(\) <= 200/);
  });
});

describe('poll creation validates before it reaches the network', () => {
  it('rejects an empty question, too few options and oversized input', async () => {
    const { pollService } = await import('../services/pollService.js');
    const creator = { uid: 'u1' };

    await expect(pollService.createPoll({ question: '', options: ['a', 'b'], creator }))
      .rejects.toThrow(/question/i);
    await expect(pollService.createPoll({ question: 'Q?', options: ['only-one'], creator }))
      .rejects.toThrow(/between 2 and 10 options/i);
    await expect(pollService.createPoll({ question: 'Q?', options: ['a', 'b'], creator: null }))
      .rejects.toThrow(/sign in/i);
    await expect(pollService.createPoll({
      question: 'Q?',
      options: Array.from({ length: 11 }, (_, i) => `o${i}`),
      creator,
    })).rejects.toThrow(/between 2 and 10 options/i);
    await expect(pollService.createPoll({
      question: 'Q?',
      options: ['a'.repeat(121), 'b'],
      creator,
    })).rejects.toThrow(/120 characters/i);
  });
});

describe('marketplace listings derive their USD price', () => {
  const source = read('src/services/marketplaceService.js');

  it('never accepts a client-supplied priceUsd', () => {
    expect(source).not.toMatch(/priceUsd:\s*productData\.priceUsd/);
    expect(source).toMatch(/priceUsd: Number\(coinsToUsd\(priceCoins\)\.toFixed\(2\)\)/);
  });

  it('rethrows a listing read failure instead of showing an empty catalogue', () => {
    expect(source).not.toMatch(/return \{ items: \[\], hasMore: false, nextCursor: null \}/);
  });
});

describe('search ranking reads fields the index actually writes', () => {
  const client = read('src/services/searchService.js');
  const server = read('functions/search.js');

  it('does not rank on a share count no index record carries', () => {
    expect(server).not.toMatch(/shareCount,/);
    expect(client).not.toMatch(/hit\.shareCount/);
    expect(client).toMatch(/hit\.engagementScore/);
  });
});

describe('quiet hours are computed in a 0-23 hour cycle', () => {
  it('uses hourCycle h23 rather than hour12:false', () => {
    const source = read('src/services/notificationsService.js');
    expect(source).toMatch(/hourCycle: 'h23'/);
    expect(source).not.toMatch(/hour12: false, timeZone/);
  });
});
