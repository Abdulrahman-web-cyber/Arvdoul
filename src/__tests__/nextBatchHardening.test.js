import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('calls: one live document per attempt and honest terminal states', () => {
  const client = read('src/services/callService.js');
  const server = read('functions/calls.js');

  test('the server allocates a fresh call id and reuses only a live ring', () => {
    expect(server).toMatch(/db\.collection\('calls'\)\.doc\(\)/);
    expect(server).toContain('sameAttempt');
    expect(server).toMatch(/where\('participants', 'array-contains', uid\)/);
    expect(server).not.toMatch(/call_\$\{\[\.\.\.participants\]\.sort\(\)\.join\('_'\)\}/);
    expect(client).not.toContain('deriveCallId');
  });

  test('an expired accept commits timed_out instead of rolling back', () => {
    const block = server.slice(server.indexOf("if (action === 'accept' && call.expiresAt"));
    expect(block.slice(0, 600)).toMatch(/return \{ call, nextStatus: 'timed_out', expired: true \}/);
    expect(block.slice(0, 600)).not.toMatch(/throw httpError\('deadline-exceeded'/);
  });

  test('connected is a legal ringing transition and the sweeper skips connected calls', () => {
    expect(server).toMatch(/ringing: new Set\(\[[^\]]*'connected'/);
    expect(server).toMatch(/if \(current\.connectedAt\) return null;/);
  });

  test('group call controls are hidden until group signalling exists', () => {
    const chat = read('src/screens/ChatScreen.jsx');
    expect(chat).toMatch(/otherParticipants\.length === 1/);
    expect(chat).not.toMatch(/otherParticipants\.length > 0 && \(/);
  });
});

describe('paid event waitlist promotion settles the ticket', () => {
  const events = read('functions/events.js');
  const block = events.slice(events.indexOf('async function promoteNextWaitlisted'));

  test('a paid tier is charged through the shared settlement path', () => {
    expect(block).toContain('resolveEventTierPricing');
    expect(block).toContain('settlePurchasedGift');
    expect(block).toContain('requiresPayment && !paidEventsEnabled');
    expect(block).toContain('paymentStatus');
  });

  test('promotion skips a disabled, unknown or sold-out tier', () => {
    expect(block).toContain('for (const [candidateUid, attendee] of candidates)');
    expect(block).toMatch(/requiresPayment && !paidEventsEnabled\) continue/);
    expect(block).toMatch(/soldCount \|\| 0\) >= Number\(pricing\.matchedTier\.quantity\)/);
    expect(block).toContain('if (!selected) return null;');
  });

  test('registration cannot turn an unknown tier into a free seat', () => {
    expect(events).toContain("throw httpError('invalid-argument', 'Select a valid ticket tier for this event.')");
    expect(events).toMatch(/event\?\.tickets\?\.isFree !== true[\s\S]{0,120}matchedTierIndex < 0/);
  });

  test('discovery derives upcoming/live from the date window', () => {
    const service = read('src/services/eventService.js');
    const screen = read('src/screens/Event/EventDiscoveryScreen.jsx');
    expect(service).toContain('notPast');
    expect(service).toContain('pastOnly');
    expect(service).toContain('liveOnly');
    expect(screen).toMatch(/options\.notPast = true/);
    expect(screen).toMatch(/options\.liveOnly = true/);
    expect(screen).toMatch(/filter === 'past'/);
  });
});

describe('lists page instead of truncating', () => {
  test('community feed returns a cursor and the screen loads more', () => {
    const service = read('src/services/communityService.js');
    const screen = read('src/screens/Community/CommunityDetailScreen.jsx');
    expect(service).toContain('async getCommunityPostsPage');
    expect(service).toMatch(/startAfter\(cursorSnap\)/);
    expect(service).toMatch(/hasMore: (?:snapshot\.docs|docs)\.length === pageSize/);
    expect(screen).toContain('loadMorePosts');
    expect(screen).toContain('postsHasMore');
    expect(screen).toContain('showAllMembers');
  });

  test('marketplace catalog pages and reflects sold-out stock', () => {
    const service = read('src/services/marketplaceService.js');
    const screen = read('src/screens/Marketplace/MarketplaceScreen.jsx');
    expect(service).toContain('async getProductsPage');
    expect(service).toMatch(/startAfter\(cursorSnap\)/);
    expect(screen).toContain('loadMoreProducts');
    expect(screen).toMatch(/Sold out/);
    expect(screen).toMatch(/setProducts\(\(prev\) => prev\.map/);
  });
});

describe('read receipts never suppress the local unread watermark', () => {
  test('lastRead advances even when receipts are disabled', () => {
    const src = read('src/services/messagesService.js');
    const start = src.indexOf('async markConversationAsRead(');
    const block = src.slice(start, start + 9000);
    expect(block).toContain('lastRead.${userId}');
    expect(block).not.toContain('receiptsDisabled');
  });
});

describe('exports and live audio do not fabricate state', () => {
  test('audio export persists the master before download', () => {
    const screen = read('src/screens/AudioEditor/AudioEditorScreen.jsx');
    expect(screen).toContain('uploadExportedAudio');
    expect(screen).not.toMatch(/URL\.createObjectURL\(wavBlob\)/);
  });

  test('video export is paced to wall-clock frame timestamps', () => {
    const modal = read('src/screens/VideoEditor/components/ExportModal.jsx');
    expect(modal).toContain('exportStartMs = performance.now()');
    expect(modal).toMatch(/remainingMs = exportStartMs \+ \(frame \+ 1\) \* step \* 1000/);
  });

  test('spaces keep the local mic out of remote playback and drop the fake recording toggle', () => {
    const spaces = read('src/screens/Spaces/SpacesScreen.jsx');
    const service = read('src/services/spacesService.js');
    expect(spaces).not.toMatch(/remoteAudioRef\.current\.srcObject = stream/);
    expect(spaces).not.toContain('isRecordingEnabled');
    expect(spaces).not.toContain('Auto-Record Space');
    expect(service).not.toContain('isRecording');
    expect(service).not.toContain('isVerified: false');
    expect(spaces).toMatch(/activeSpace\.host\.isVerified === true/);
  });

  test('captions refuse a transcript without timestamps', () => {
    const editor = read('src/screens/VideoEditor/VideoEditorScreen.jsx');
    expect(editor).toContain('Transcription returned no timestamps');
    expect(editor).not.toContain("split(/(?<=[.!?])\\s+/)");
  });
});
