// src/__tests__/part2Enhancements.test.jsx
import React from 'react';
import { describe, test, expect, jest, beforeEach } from '@jest/globals';
import { render, screen, fireEvent } from '@testing-library/react';
import EmojiDrawer from '../components/messaging/EmojiDrawer.jsx';

describe('EmojiDrawer (Arvdoul DNA instant emoji drawer)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('renders immediately with recent emojis and inserts on click', () => {
    const onSelect = jest.fn();
    render(
      <EmojiDrawer
        isDark
        recentEmojis={['💜', '🔥', '😂']}
        keepOpen
        onToggleKeepOpen={jest.fn()}
        onSelect={onSelect}
        onBackspace={jest.fn()}
        onClose={jest.fn()}
      />
    );
    const purpleHeartButtons = screen.getAllByRole('button', { name: 'Insert 💜' });
    expect(purpleHeartButtons.length).toBeGreaterThanOrEqual(1);
    fireEvent.click(purpleHeartButtons[0]);
    expect(onSelect).toHaveBeenCalledWith('💜');
  });

  test('filters emojis by keyword search and shows empty state for unmatched queries', () => {
    render(
      <EmojiDrawer
        isDark={false}
        recentEmojis={[]}
        keepOpen={false}
        onToggleKeepOpen={jest.fn()}
        onSelect={jest.fn()}
        onBackspace={jest.fn()}
        onClose={jest.fn()}
      />
    );
    const search = screen.getByRole('textbox', { name: /search emojis/i });
    fireEvent.change(search, { target: { value: 'pizza' } });
    expect(screen.getByRole('button', { name: 'Insert 🍕' })).toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'zzzznotanemoji' } });
    expect(screen.getByText(/no emojis match/i)).toBeInTheDocument();
  });

  test('wires Keep open, Backspace, and Close controls', () => {
    const onToggleKeepOpen = jest.fn();
    const onBackspace = jest.fn();
    const onClose = jest.fn();
    render(
      <EmojiDrawer
        isDark
        recentEmojis={[]}
        keepOpen
        onToggleKeepOpen={onToggleKeepOpen}
        onSelect={jest.fn()}
        onBackspace={onBackspace}
        onClose={onClose}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /keep open/i }));
    fireEvent.click(screen.getByRole('button', { name: /delete last character/i }));
    fireEvent.click(screen.getByRole('button', { name: /close emoji drawer/i }));
    expect(onToggleKeepOpen).toHaveBeenCalledTimes(1);
    expect(onBackspace).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('videoStore unmuted default & non-persisted mute', () => {
  test('defaults to unmuted and supports setIsMuted / toggleMute', async () => {
    const { useVideoStore } = await import('../store/videoStore.js');
    const state = useVideoStore.getState();
    expect(state.isMuted).toBe(false);
    state.setIsMuted(true);
    expect(useVideoStore.getState().isMuted).toBe(true);
    state.toggleMute();
    expect(useVideoStore.getState().isMuted).toBe(false);

    // Ensure isMuted is never persisted in localStorage
    const raw = window.localStorage.getItem('arvdoul-video-store');
    if (raw) {
      const parsed = JSON.parse(raw);
      expect(parsed?.state?.isMuted).toBeUndefined();
    }
  });
});

describe('callService.recordCallLogMessage fallback', () => {
  test('writes a rule-compliant missed call message and stays idempotent', async () => {
    const { getCallService, CALL_STATUS } = await import('../services/callService.js');
    const svc = getCallService();
    const setDoc = jest.fn(async () => {});
    const updateDoc = jest.fn(async () => {});
    const getDoc = jest
      .fn()
      // First call: message doc does not exist yet
      .mockResolvedValueOnce({ exists: () => false })
      // Second call (idempotency check): already exists
      .mockResolvedValueOnce({ exists: () => true });

    svc._firestore = jest.fn(async () => ({}));
    svc._fs = jest.fn(async () => ({
      doc: (_db, ...segments) => segments.join('/'),
      getDoc,
      setDoc,
      updateDoc,
      serverTimestamp: () => 'SERVER_TS',
    }));

    const ok1 = await svc.recordCallLogMessage(
      'call_abc',
      {
        conversationId: 'conv_1',
        callType: 'video',
        callerId: 'u_caller',
        calleeIds: ['u_callee'],
      },
      CALL_STATUS.MISSED,
      { actorUid: 'u_caller' }
    );
    expect(ok1).toBe(true);
    expect(setDoc).toHaveBeenCalledTimes(1);
    const [ref, payload] = setDoc.mock.calls[0];
    expect(ref).toBe('conversations/conv_1/messages/call_call_abc');
    expect(payload.senderId).toBe('u_caller');
    expect(payload.type).toBe('call');
    expect(payload.content).toBe('Missed video call');
    expect(payload.readBy).toEqual(['u_caller']);
    expect(payload.deliveredTo).toEqual([]);
    expect(payload.deletedFor).toEqual([]);
    expect(payload.isDeleted).toBe(false);
    expect(payload.isEdited).toBe(false);
    expect(updateDoc).toHaveBeenCalledTimes(1);

    const ok2 = await svc.recordCallLogMessage(
      'call_abc',
      {
        conversationId: 'conv_1',
        callType: 'video',
        callerId: 'u_caller',
        calleeIds: ['u_callee'],
      },
      CALL_STATUS.MISSED,
      { actorUid: 'u_caller' }
    );
    expect(ok2).toBe(true);
    expect(setDoc).toHaveBeenCalledTimes(1);
  });
});
