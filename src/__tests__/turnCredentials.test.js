import { describe, expect, it } from '@jest/globals';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { buildTurnCredentials, DEFAULT_TTL_MS } = require('../../functions/turnCredentials.js');

describe('short-lived TURN credentials (N1066)', () => {
  it('mints a coturn REST credential bound to the user and an expiry', () => {
    const now = 1_700_000_000_000;
    const turn = buildTurnCredentials({ urls: 'turn:relay.example:3478', secret: 's3cret', uid: 'alice', now });
    expect(turn).not.toBeNull();
    expect(turn.username).toBe(`${Math.floor((now + DEFAULT_TTL_MS) / 1000)}:alice`);
    expect(turn.credential).toBe(crypto.createHmac('sha1', 's3cret').update(turn.username).digest('base64'));
    expect(turn.expiresAt).toBeGreaterThan(now);
  });

  it('returns null instead of a static credential when unconfigured', () => {
    expect(buildTurnCredentials({ urls: '', secret: 's3cret', uid: 'alice' })).toBeNull();
    expect(buildTurnCredentials({ urls: 'turn:relay', secret: '', uid: 'alice' })).toBeNull();
    expect(buildTurnCredentials({ urls: 'turn:relay', secret: 's3cret', uid: '' })).toBeNull();
  });

  it('never reads a TURN credential from the public client bundle', () => {
    const client = fs.readFileSync('src/services/callService.js', 'utf8');
    expect(client).not.toContain('VITE_TURN_');
    const server = fs.readFileSync('functions/calls.js', 'utf8');
    expect(server).toContain('TURN_STATIC_AUTH_SECRET');
    expect(server).not.toContain('TURN_USERNAME');
    const edge = fs.readFileSync('supabase/functions/social-gateway/index.ts', 'utf8');
    expect(edge).toContain('TURN_STATIC_AUTH_SECRET');
    expect(edge).toContain('buildTurnCredentials');
    expect(edge).not.toContain('TURN_USERNAME');
    expect(edge).not.toContain('TURN_CREDENTIAL');
  });
});
