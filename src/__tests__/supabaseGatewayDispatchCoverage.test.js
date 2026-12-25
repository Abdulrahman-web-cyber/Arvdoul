/**
 * Supabase gateway dispatch contract.
 *
 * A client route is only valid when its target gateway contains a dispatch
 * branch for the exact RPC action. This prevents route registration from
 * masking an unimplemented handler or silently returning 404 in production.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const edgeSource = fs.readFileSync(path.join(root, 'src/services/supabaseEdgeClient.js'), 'utf8');

const gatewayFiles = {
  'social-gateway': 'supabase/functions/social-gateway/index.ts',
  'community-events-gateway': 'supabase/functions/community-events-gateway/index.ts',
  'notify-gateway': 'supabase/functions/notify-gateway/index.ts',
  'commerce-gateway': 'supabase/functions/commerce-gateway/index.ts',
};
const gatewaySources = Object.fromEntries(
  Object.entries(gatewayFiles).map(([name, relativePath]) => [
    name,
    fs.readFileSync(path.join(root, relativePath), 'utf8'),
  ]),
);

const routeEntries = [...edgeSource.matchAll(
  /^\\s*([A-Za-z0-9_]+):\\s*\\{\\s*fn:\\s*'([^']+)',\\s*path:\\s*'\\/rpc\\/([^']+)'/gm,
)].map((match) => ({ clientName: match[1], gateway: match[2], action: match[3] }));

const REPORT_ACTIONS = new Set([
  'reportPost', 'reportComment', 'reportUser', 'reportVideo', 'reportStory',
  'reportVibeReply', 'reportMessage', 'reportGroup', 'reportCommunity',
  'reportChannel', 'reportCall',
]);

function hasDispatch(source, action) {
  const escaped = action.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&');
  const direct = new RegExp(`(?:rpc|rpcAction)\\s*===\\s*['"]${escaped}['"]|case\\s+['"]${escaped}['"]`);
  if (direct.test(source)) return true;
  if (REPORT_ACTIONS.has(action)) {
    return new RegExp(`\\b${escaped}\\s*:`).test(source) && source.includes('handleReportContent');
  }
  return false;
}

describe('Supabase gateway dispatch coverage', () => {
  test('every registered Edge route reaches a real gateway dispatch branch', () => {
    const missing = routeEntries.filter(({ gateway, action }) => (
      !gatewaySources[gateway] || !hasDispatch(gatewaySources[gateway], action)
    ));
    expect(missing).toEqual([]);
  });

  test('every route points to a known deployed gateway', () => {
    const unknown = routeEntries.filter(({ gateway }) => !gatewayFiles[gateway]);
    expect(unknown).toEqual([]);
  });

  test('route registry has no duplicate client callable names', () => {
    const names = routeEntries.map(({ clientName }) => clientName);
    expect(new Set(names).size).toBe(names.length);
  });
});
