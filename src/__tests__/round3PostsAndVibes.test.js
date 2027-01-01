import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VIBE_LIMITS,
  VIBE_STICKER_LIMITS,
  validateVibeCaption,
  validateVibePoll,
  validateVibeQuiz,
  validateVibeLink,
  validateVibeEvent,
  validateVibeLocation,
  validateVibeCountdown,
  validateVibeStickerSet,
} from '../config/vibeContracts.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

describe('Vibe caption and sticker contracts', () => {
  test('captions are bounded for every Vibe mode', () => {
    expect(validateVibeCaption('').valid).toBe(true);
    expect(validateVibeCaption('x'.repeat(VIBE_LIMITS.TEXT_MAX_LENGTH)).valid).toBe(true);
    const tooLong = validateVibeCaption('x'.repeat(VIBE_LIMITS.TEXT_MAX_LENGTH + 1));
    expect(tooLong.valid).toBe(false);
    expect(tooLong.caption).toHaveLength(VIBE_LIMITS.TEXT_MAX_LENGTH);
  });

  test('poll validation rejects partial, duplicate, and oversized options', () => {
    expect(validateVibePoll({ question: '', options: [] }).applicable).toBe(false);
    expect(validateVibePoll({ question: 'Pick', options: [''] }).valid).toBe(false);
    expect(validateVibePoll({ question: 'Pick', options: ['A', 'a'] }).valid).toBe(false);
    expect(validateVibePoll({ question: 'Pick', options: ['A', 'B'] }).valid).toBe(true);
    expect(
      validateVibePoll({
        question: 'Pick',
        options: ['A', 'B', 'C', 'D', 'E'],
      }).poll.options
    ).toHaveLength(4);
    expect(
      validateVibePoll({
        question: 'x'.repeat(VIBE_STICKER_LIMITS.POLL_QUESTION_MAX + 1),
        options: ['A', 'B'],
      }).valid
    ).toBe(false);
  });

  test('quiz validation clamps the correct answer and rejects duplicates', () => {
    expect(validateVibeQuiz({ question: 'Q', options: ['A'] }).valid).toBe(false);
    expect(validateVibeQuiz({ question: 'Q', options: ['A', 'A'] }).valid).toBe(false);
    const valid = validateVibeQuiz({ question: 'Q', options: ['A', 'B'], correctOption: 9 });
    expect(valid.valid).toBe(true);
    expect(valid.quiz.correctOption).toBe(1);
  });

  test('links allow relative internal routes but reject unsafe schemes', () => {
    expect(validateVibeLink('').applicable).toBe(false);
    expect(validateVibeLink('/community/123').valid).toBe(true);
    expect(validateVibeLink('https://example.com').valid).toBe(true);
    expect(validateVibeLink('//evil.example').valid).toBe(false);
    expect(validateVibeLink('javascript:alert(1)').valid).toBe(false);
    expect(validateVibeEvent({ title: 'Launch', ctaUrl: '//evil.example' }).valid).toBe(false);
    expect(validateVibeEvent({ title: 'Launch', ctaUrl: '/sparks' }).valid).toBe(true);
    expect(validateVibeLink(`https://example.com/${'x'.repeat(VIBE_STICKER_LIMITS.LINK_URL_MAX)}`).valid).toBe(false);
  });

  test('location and countdown validation stay bounded', () => {
    expect(validateVibeLocation('Lagos').valid).toBe(true);
    expect(validateVibeLocation('x'.repeat(VIBE_STICKER_LIMITS.LOCATION_MAX + 1)).valid).toBe(false);
    expect(validateVibeCountdown({ seconds: 0, title: '' }).applicable).toBe(false);
    expect(validateVibeCountdown({ seconds: 0, title: 'Drop' }).valid).toBe(false);
    expect(validateVibeCountdown({ seconds: 301, title: 'Drop' }).valid).toBe(true);
    expect(validateVibeCountdown({ seconds: VIBE_STICKER_LIMITS.COUNTDOWN_MAX_SEC + 1 }).valid).toBe(false);
  });

  test('a sticker set reports the first concrete error', () => {
    expect(
      validateVibeStickerSet({
        poll: { question: 'Pick', options: ['A', 'B'] },
        quiz: null,
        link: 'not-a-url',
      })
    ).toMatchObject({ valid: false, error: expect.stringContaining('https://') });
  });
});

describe('Round 3 composer wiring', () => {
  test('Vibe composer validates before upload and bounds every sticker input', () => {
    const source = read('src/screens/CreateStory.jsx');
    expect(source).toContain('validateVibeCaption');
    expect(source).toContain('validateVibePoll');
    expect(source).toContain('validateVibeQuiz');
    expect(source).toContain('validateVibeLink');
    expect(source).toContain('validateVibeLocation');
    expect(source).toContain('validateVibeCountdown');
    expect(source).toContain('maxLength={VIBE_LIMITS.TEXT_MAX_LENGTH}');
    expect(source).toContain('maxLength={VIBE_STICKER_LIMITS.POLL_OPTION_MAX}');
    expect(source).toContain('maxLength={VIBE_STICKER_LIMITS.QUIZ_OPTION_MAX}');
    expect(source).toContain('maxLength={VIBE_STICKER_LIMITS.LINK_URL_MAX}');
  });

  test('Vibe drafts support search, sort, duplicate, and confirmed delete', () => {
    const source = read('src/screens/CreateStory.jsx');
    expect(source).toContain('Search saved Vibe drafts');
    expect(source).toContain('Sort saved Vibe drafts');
    expect(source).toContain('handleDuplicateDraft');
    expect(source).toContain('pendingDeleteDraftId');
    expect(source).toContain('Draft duplicated');
  });

  test('post drafts support search, format filter, sort, duplicate, and confirmed delete', () => {
    const source = read('src/screens/CreatePost.jsx');
    expect(source).toContain('Search saved drafts');
    expect(source).toContain('Filter drafts by format');
    expect(source).toContain('Sort saved drafts');
    expect(source).toContain('duplicateDraft');
    expect(source).toContain('pendingDeleteDraftId');
    expect(source).toContain('Scheduled');
  });

  test('post publish refuses a stale scheduled time before any work starts', () => {
    const source = read('src/screens/CreatePost/postPublishPipeline.js');
    expect(source).toContain('The scheduled time has passed');
    expect(source.indexOf('The scheduled time has passed')).toBeLessThan(
      source.indexOf('createAffiliateLink')
    );
  });

  test('image posts expose a bounded alt-text field', () => {
    const source = read('src/screens/CreatePost/CreateImage.jsx');
    expect(source).toContain('Alt text for selected photo');
    expect(source).toContain('MAX_ALT_TEXT_LENGTH');
    expect(source).toContain('Describe what matters in the photo');
  });

  test('story payload bounds are enforced by the rules too', () => {
    const rules = read('firestore.rules');
    expect(rules).toContain("request.resource.data.get('content', '').size() <= 500");
    expect(rules).toContain("request.resource.data.get('textOverlays', []).size() <= 10");
    expect(rules).toContain("request.resource.data.get('drawingPaths', []).size() <= 120");
    expect(rules).toContain("request.resource.data.get('selectedUserIds', []).size() <= 100");
  });

  test('scheduling offers real future presets', () => {
    const source = read('src/screens/CreatePost/ComposerPanels.jsx');
    expect(source).toContain('In 1 hour');
    expect(source).toContain('Tomorrow 9:00');
    expect(source).toContain('In 1 week');
  });
});
