/**
 * `functions/questions.js#addAnswer` replays a stored answer when the same
 * (uid, post, idempotencyKey) arrives twice, so the client key must survive a
 * retry of one logical submit. It used to be minted inside the submit handler
 * with `Date.now()` + random, which made every retry a fresh key and let a
 * dropped response append a duplicate answer.
 */

import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import QuestionCard from '../screens/PostCard/QuestionCard.jsx';

const tokens = {
  text: '#ffffff',
  textSecondary: '#9ca3af',
  border: '#1f2937',
  cardBg: '#0b1020',
  cardBgAlt: '#111827',
  shadowDirectional: '0 8px 24px -6px rgba(0,0,0,0.4)',
};

const question = { id: 'q-1', text: 'Why is the sky blue?', answers: [], closed: false };
const currentUser = { uid: 'u-1', displayName: 'Tester' };

const renderCard = (onSubmitAnswer) => render(
  <QuestionCard
    question={question}
    postId="post-1"
    currentUser={currentUser}
    tokens={tokens}
    answers={[]}
    onSubmitAnswer={onSubmitAnswer}
    onVote={jest.fn()}
    onMarkBest={jest.fn()}
    onEditAnswer={jest.fn()}
    onDeleteAnswer={jest.fn()}
    onReport={jest.fn()}
  />
);

describe('QuestionCard answer submit idempotency key', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test('reuses the key across a retry and rotates it only after a successful submit', async () => {
    const onSubmitAnswer = jest.fn()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: true });

    renderCard(onSubmitAnswer);

    const box = screen.getByLabelText('Write your answer');
    fireEvent.change(box, { target: { value: 'Rayleigh scattering.' } });

    fireEvent.click(screen.getByLabelText('Post answer'));
    await waitFor(() => expect(onSubmitAnswer).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByLabelText('Post answer')).not.toBeDisabled());

    fireEvent.click(screen.getByLabelText('Post answer'));
    await waitFor(() => expect(onSubmitAnswer).toHaveBeenCalledTimes(2));

    const firstKey = onSubmitAnswer.mock.calls[0][1];
    expect(typeof firstKey).toBe('string');
    expect(firstKey.length).toBeGreaterThan(0);
    expect(onSubmitAnswer.mock.calls[1][1]).toBe(firstKey);

    fireEvent.change(box, { target: { value: 'A different answer.' } });
    fireEvent.click(screen.getByLabelText('Post answer'));
    await waitFor(() => expect(onSubmitAnswer).toHaveBeenCalledTimes(3));

    expect(onSubmitAnswer.mock.calls[2][1]).not.toBe(firstKey);
  });
});
