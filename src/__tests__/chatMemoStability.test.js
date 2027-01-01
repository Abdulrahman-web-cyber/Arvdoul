// src/__tests__/chatMemoStability.test.js
//
// MessageBubble is React.memo. Every handler prop passed from ChatScreen must
// keep a stable identity, or each parent update re-renders the entire thread
// (the long-chat low-end jank class).

import { readFileSync } from 'node:fs';
import path from 'node:path';

const read = (rel) => readFileSync(path.resolve(process.cwd(), rel), 'utf8');

describe('chat message memo stability', () => {
  const screen = read('src/screens/ChatScreen.jsx');
  const bubble = read('src/components/messaging/MessageBubble.jsx');

  it('MessageBubble stays memoized', () => {
    expect(bubble).toContain('React.memo');
  });

  it('bubble handlers are stable callbacks, not inline arrows', () => {
    expect(screen).toContain('handleReportRequest');
    expect(screen).toContain('handleMessageInfoRequest');
    expect(screen).toContain('handleOpenMediaLightboxRequest');
    expect(screen).toContain('onReport={handleReportRequest}');
    expect(screen).toContain('onMessageInfo={handleMessageInfoRequest}');
    expect(screen).toContain('onOpenMediaLightbox={handleOpenMediaLightboxRequest}');
    expect(screen).not.toMatch(/onReport=\{\(/);
    expect(screen).not.toMatch(/onMessageInfo=\{\(/);
    expect(screen).not.toMatch(/onOpenMediaLightbox=\{\(/);
  });

  it('delete handler is stable too', () => {
    expect(screen).toContain('onDelete={handleDeleteRequest}');
  });
});
