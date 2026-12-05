import fs from 'node:fs';
import path from 'node:path';
import { render, screen, fireEvent } from '@testing-library/react';
import MessageBubble from '../components/messaging/MessageBubble.jsx';

const read = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

describe('Messaging & Calling Production Upgrades', () => {
  test('Call state machine, rules, and CallScreen ordering are consistent', () => {
    const callsFn = read('functions/calls.js');
    const callSvc = read('src/services/callService.js');
    const callScreen = read('src/screens/CallScreen.jsx');
    const banner = read('src/components/Shared/IncomingCallBanner.jsx');

    // Call answer order: respondToCall('accept') executes before setAnswer(callId, answer)
    const acceptIdx = callScreen.indexOf("respondToCall(callId, 'accept')");
    const setAnswerIdx = callScreen.indexOf('setAnswer(callId, answer)');
    expect(acceptIdx).toBeGreaterThan(-1);
    expect(setAnswerIdx).toBeGreaterThan(acceptIdx);

    // callService.setAnswer must NOT force status to invalid 'active'
    const setAnswerBody = callSvc.slice(callSvc.indexOf('async setAnswer('), callSvc.indexOf('async setAnswer(') + 320);
    expect(setAnswerBody).not.toContain("status: 'active'");

    // Incoming call notifications route with query params
    expect(callsFn).toContain('?incoming=1&callId=');
    expect(banner).toContain('Incoming video call');
    expect(banner).toContain('Incoming voice call');

    // Stale call cleanup covers terminal states
    expect(callsFn).toContain("'timed_out'");
    expect(callsFn).toContain("'cancelled'");
  });

  test('Firestore rules cover per-user poll votes subcollection under message shards', () => {
    const rules = read('firestore.rules');
    expect(rules).toMatch(/match \/votes\/\{userId\}/);
  });

  test('messagesService keeps 4 onSnapshot listeners and supports polls, disappearing TTL, scheduled messages, live E2EE, and markAllRead', () => {
    const svc = read('src/services/messagesService.js');
    const listenerCount = (svc.match(/onSnapshot\(/g) || []).length;
    expect(listenerCount).toBe(4);

    expect(svc).toContain('async voteMessagePoll(');
    expect(svc).toContain('async closeMessagePoll(');
    expect(svc).toContain('async setConversationDisappearingTimer(');
    expect(svc).toContain('async getScheduledMessages(');
    expect(svc).toContain('async sendScheduledMessageNow(');
    expect(svc).toContain('async markAllConversationsAsRead(');
    expect(svc).toContain('async decryptMessage(');
    expect(svc).toContain('ttlExpiresAt');
  });

  test('ChatScreen & MessagingScreen expose upgraded features cleanly', () => {
    const chat = read('src/screens/ChatScreen.jsx');
    const inbox = read('src/screens/MessagingScreen.jsx');

    expect(chat).toContain('handleVotePoll');
    expect(chat).toContain('handleScheduleMessage');
    expect(chat).toContain('Disappearing messages:');
    expect(chat).toContain('onOpenMediaLightbox');
    expect(chat).toContain("params.get('highlight')");

    expect(inbox).toContain("id: 'calls'");
    expect(inbox).toContain('handleMarkAllRead');
    expect(inbox).toContain('searchMessagesInConversation');
    expect(inbox).toContain('quickDesktopContacts');
  });

  test('MessageBubble renders interactive poll options, votes accurately, and places E2EE lock icon cleanly inside footer', () => {
    const onVotePoll = jest.fn();
    const msg = {
      id: 'm_poll_1',
      senderId: 'u2',
      type: 'poll',
      content: 'Where should we meet?',
      pollQuestion: 'Where should we meet?',
      pollOptions: ['Studio A', 'Downtown Cafe'],
      allowMultiple: false,
      encrypted: true,
      pollResults: {
        options: [
          { index: 0, label: 'Studio A', count: 2, percentage: 67 },
          { index: 1, label: 'Downtown Cafe', count: 1, percentage: 33 },
        ],
        totalVotes: 3,
        myVotes: [0],
      },
      createdAt: new Date(),
    };

    const { container } = render(
      <MessageBubble
        message={msg}
        isOwn={false}
        currentUid="u1"
        senderName="Alice"
        onVotePoll={onVotePoll}
        theme="dark"
      />
    );

    expect(screen.getByText('Where should we meet?')).toBeInTheDocument();
    expect(screen.getByText('Studio A')).toBeInTheDocument();
    expect(screen.getByText('Downtown Cafe')).toBeInTheDocument();
    expect(screen.getByText(/3 voters/i)).toBeInTheDocument();
    expect(screen.getByText(/67%/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Downtown Cafe/i }));
    expect(onVotePoll).toHaveBeenCalledWith('m_poll_1', [1]);

    // Ensure outer encrypted row wrapper does not use the horizontal squishing bug (`flex items-center gap-2`)
    const outerWrapper = container.firstChild;
    expect(outerWrapper.className).not.toContain('flex items-center gap-2');
    expect(screen.getByLabelText('End-to-end encrypted')).toBeInTheDocument();
  });
});
