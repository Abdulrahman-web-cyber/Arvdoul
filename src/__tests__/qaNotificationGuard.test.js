/**
 * Q&A notifications (Phase A3).
 *
 * Answering and accepting an answer used to change the post with no inbox row,
 * no push and no unread badge. Both paths must go through the canonical server
 * notification writer (preferences/DND/blocking) and enqueue a push.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const source = readFileSync(path.join(__dirname, '../../functions/questions.js'), 'utf8');

describe('Q&A notification producers', () => {
  it('notifies the question author when an answer is added', () => {
    expect(source).toMatch(/writeNotification\(result\.authorId,\s*\{[\s\S]*?type:\s*'answer'/);
    expect(source).toMatch(/metadata:\s*\{\s*postId,\s*answerId:\s*result\.answerId\s*\}/);
    expect(source).toMatch(/actionUrl:\s*`\/post\/\$\{postId\}`/);
  });

  it('notifies the answer author when the answer is accepted', () => {
    expect(source).toMatch(/writeNotification\(acceptedUserId,\s*\{[\s\S]*?type:\s*'answer_accepted'/);
    expect(source).toMatch(/metadata:\s*\{\s*postId,\s*answerId\s*\}/);
  });

  it('enqueues a push for both events', () => {
    expect(source).toMatch(/enqueuePush\(result\.authorId,\s*\{/);
    expect(source).toMatch(/enqueuePush\(acceptedUserId,\s*\{/);
  });

  it('never notifies the actor about their own action', () => {
    expect(source).toContain('result.authorId !== uid');
    expect(source).toContain('acceptedUserId !== uid');
  });
});

describe('Q&A preference wiring', () => {
  it('answers and replies honour the "Mentions & replies" toggle', () => {
    const writer = readFileSync(path.join(__dirname, '../../functions/notificationWriter.js'), 'utf8');
    for (const type of ['comment', 'post_comment', 'reply', 'answer', 'answer_accepted']) {
      expect(writer).toMatch(new RegExp(`${type}: 'mentions'`));
    }
  });
});

describe('Q&A vote integrity', () => {
  it('rejects a self-vote but still allows withdrawing one', () => {
    expect(source).toMatch(/if \(newVote && answers\[index\]\.userId === uid\)/);
    expect(source).toContain("You cannot vote on your own answer");
  });

  it('gates every answer read/write on the parent post visibility', () => {
    expect(source).toContain('postAccess.assertVisible(t, postData, uid)');
    expect(source).toContain('loadQuestionAnswers(postId, t, uid)');
    expect(source).toContain('skipVisibility: true');
  });
});
