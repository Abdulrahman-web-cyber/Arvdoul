import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('zero-trust pass: content, prices and reads', () => {
  const rules = read('firestore.rules');
  const readModel = read('src/services/profileReadModel.js');
  const marketplace = read('src/services/marketplaceService.js');

  test('client-writable content documents are size-bounded in the rules', () => {
    expect(rules).toMatch(/get\('content', ''\)\.size\(\) <= 2200/);
    expect(rules).toMatch(/get\('title', ''\)\.size\(\) <= 200/);
    expect(rules).toMatch(/get\('content', ''\)\.size\(\) <= 1000/);
    expect(rules).toMatch(/data\.question\.size\(\) <= 300/);
    expect(rules).toMatch(/data\.options\.size\(\) >= 2/);
    expect(rules).toMatch(/data\.options\.size\(\) <= 10/);
    expect(rules).toMatch(/data\.title\.size\(\) <= 120/);
    expect(rules).toMatch(/data\.audioUrl\.matches\('\^https:\/\/\.\*'\)/);
  });

  test('the identity card has its own bounds', () => {
    expect(rules).toMatch(/get\('bio', ''\)\.size\(\) <= 500/);
    expect(rules).toMatch(/get\('location', ''\)\.size\(\) <= 100/);
    expect(rules).toMatch(/get\('website', ''\)\.size\(\) <= 200/);
    expect(rules).toMatch(/get\('creatorCategory', ''\)\.size\(\) <= 100/);
    expect(rules).toMatch(/get\('inquiriesEmail', ''\)\.size\(\) <= 200/);
    expect(rules).toMatch(/get\('tipMessage', ''\)\.size\(\) <= 300/);
  });

  test('a poll cannot seed or rewrite its own results', () => {
    expect(rules).toMatch(/get\('totalVotes', 0\) == 0/);
  });

  test('a marketplace price in the second currency is derived', () => {
    expect(marketplace).toMatch(/coinsToUsd\(priceCoins\)/);
    expect(marketplace).not.toMatch(/priceUsd:\s*(product|data|input)\./);
  });

  test('a marketplace read failure is not an empty result', () => {
    expect(marketplace).toMatch(/Error fetching marketplace products[\s\S]{0,160}throw err;/);
    expect(marketplace).toMatch(/Error fetching product by id[\s\S]{0,160}throw err;/);
  });

  test('placeholder identity has one definition', () => {
    expect(readModel).toMatch(/export function isPlaceholderName/);
    expect(readModel).toMatch(/export function isPlaceholderHandle/);
    expect(read('src/services/authService.js')).toContain("from './profileReadModel.js'");
    expect(read('src/context/AuthContext.jsx')).toContain('isPlaceholderName');
  });

  test('counts and levels are clamped, never fabricated', () => {
    expect(readModel).toMatch(/return Math\.max\(0, Math\.trunc\(num\)\)/);
    expect(readModel).toMatch(/num > 0\) return Math\.trunc\(num\)/);
    expect(readModel).toMatch(/return null;/);
  });

  test('quiet hours use the 0-23 clock on both sides', () => {
    expect(read('functions/notificationWriter.js')).toMatch(/hourCycle: 'h23'/);
    expect(read('src/services/notificationsService.js')).toMatch(/hourCycle: 'h23'/);
  });

  test('search ranking reads the field the indexer writes', () => {
    expect(read('functions/search.js')).toMatch(/engagementScore/);
    expect(read('src/services/searchService.js')).toMatch(/engagementScore/);
  });
});
