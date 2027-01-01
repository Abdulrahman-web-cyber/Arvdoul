// src/__tests__/spanCallHardening.test.js
//
// A span tracker from a stale/foreign module instance must not abort a surface.
// Every span outcome call is optional-called, and the inbox safety read
// overlaps the hydration batches instead of blocking them.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const walk = (dir, out = []) => {
  for (const entry of readdirSync(dir)) {
    if (entry === '__tests__' || entry === 'node_modules') continue;
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (/\.(js|jsx)$/.test(entry)) out.push(full);
  }
  return out;
};

describe('span call hardening', () => {
  it('no source file calls span.setOutcome un-guarded', () => {
    const offenders = walk(path.resolve('src'))
      .filter((file) => readFileSync(file, 'utf8').includes('span.setOutcome('));
    expect(offenders).toEqual([]);
  });

  it('the inbox starts the safety read before the hydration batches', () => {
    const src = readFileSync(path.resolve('src/services/messagesService.js'), 'utf8');
    const start = src.indexOf('const blockedPromise = ');
    const batch = src.indexOf('const [blocked, details, presenceMap, lastMessages, unreadByConv]');
    expect(start).toBeGreaterThan(-1);
    expect(batch).toBeGreaterThan(start);
  });
});
