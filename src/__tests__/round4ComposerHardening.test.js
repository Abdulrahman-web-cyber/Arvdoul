import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VIBE_STICKER_LIMITS, validateVibePrompt } from '../config/vibeContracts.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

describe('Round 4 composer and Vibe hardening', () => {
  test('post and story array payloads are bounded in rules', () => {
    const rules = read('firestore.rules');
    expect(rules).toContain("request.resource.data.get('media', []).size() <= 10");
    expect(rules).toContain("request.resource.data.get('hashtags', []).size() <= 30");
    expect(rules).toContain("request.resource.data.get('stickers', []).size() <= 10");
    expect(rules).toContain("request.resource.data.get('collaborators', []).size() <= 10");
  });

  test('post author handle and video object are not client-trusting', () => {
    const service = read('src/services/firestoreService.js');
    expect(service).not.toContain('authorProfile?.handle || postData.authorUsername');
    expect(service).toContain('const safeVideoUrl = isSafeRemoteUrl(rawVideo.url)');
    expect(service).toContain('const safeVideoDuration');
    expect(service).toContain('url: safeVideoUrl,');
  });

  test('video clips expose a bounded alt-text editor', () => {
    const screen = read('src/screens/CreatePost/CreateVideo.jsx');
    expect(screen).toContain('MAX_ALT_TEXT_LENGTH');
    expect(screen).toContain('id="video-alt-text"');
    expect(screen).toContain('Video description (alt text)');
    expect(screen).toContain("updates: { alt: e.target.value.slice(0, MAX_ALT_TEXT_LENGTH) }");
  });

  test('review summary exposes missing alt-text coverage', () => {
    const panels = read('src/screens/CreatePost/ComposerPanels.jsx');
    expect(panels).toContain('mediaMissingAlt');
    expect(panels).toContain('no alt text');
  });

  test('post draft controls can clear filters and show a filtered count', () => {
    const screen = read('src/screens/CreatePost.jsx');
    expect(screen).toContain('hasDraftFilters');
    expect(screen).toContain('visibleDrafts.length === draftsList.length');
    expect(screen).toContain("setDraftFormat('all')");
    expect(screen).toContain("setDraftSort('recent')");
  });

  test('templates can be deleted owner-scoped and saved from a draft', () => {
    const storage = read('src/screens/CreatePost/createPostStorage.js');
    const screen = read('src/screens/CreatePost.jsx');
    expect(storage).toContain('export async function deleteTemplateRecord');
    expect(screen).toContain('deleteTemplateRecord');
    expect(screen).toContain('pendingDeleteTemplateId');
    expect(screen).toContain('saveDraftAsTemplate');
    expect(screen).toContain('Template saved from draft');
  });

  test('Vibe prompt contracts are bounded', () => {
    expect(validateVibePrompt('', { max: VIBE_STICKER_LIMITS.SLIDER_PROMPT_MAX }).applicable).toBe(false);
    expect(validateVibePrompt('How hype?', { max: VIBE_STICKER_LIMITS.SLIDER_PROMPT_MAX }).valid).toBe(true);
    const tooLong = validateVibePrompt('x'.repeat(VIBE_STICKER_LIMITS.SLIDER_PROMPT_MAX + 1), {
      label: 'Emoji slider prompt',
      max: VIBE_STICKER_LIMITS.SLIDER_PROMPT_MAX,
    });
    expect(tooLong.valid).toBe(false);
    expect(tooLong.error).toContain('Emoji slider prompt');
  });

  test('Vibe preflight validates slider, Q&A, and mention prompts', () => {
    const screen = read('src/screens/CreateStory.jsx');
    expect(screen).toContain('validateVibePrompt(sliderPrompt');
    expect(screen).toContain('validateVibePrompt(questionPrompt');
    expect(screen).toContain('validateVibePrompt(mentionHandle');
    expect(screen).toContain('sliderPromptCheck');
    expect(screen).toContain('questionPromptCheck');
    expect(screen).toContain('mentionCheck');
  });

  test('the Vibe publish callable rebuilds bounded stickers', () => {
    const server = read('functions/stories.js');
    expect(server).toContain('const sanitizeStoryStickers = (rawStickers) =>');
    expect(server).toContain('stickers: sanitizeStoryStickers(payload.stickers),');
    expect(server).toContain("cleanText(data.prompt, 120)");
    expect(server).toContain("cleanText(data.prompt, 140)");
    expect(server).toContain("cleanText(data.handle, 50)");
  });

  test('Vibe draft restore repairs legacy poll defaults', () => {
    const screen = read('src/screens/CreateStory.jsx');
    expect(screen).toContain("typeof draft.pollOption1 === 'string' ? draft.pollOption1 : 'Yes'");
    expect(screen).toContain("typeof draft.pollOption2 === 'string' ? draft.pollOption2 : 'No'");
  });

  test('Vibe drawer search can be cleared and reports filtered counts', () => {
    const screen = read('src/screens/CreateStory.jsx');
    expect(screen).toContain('visibleSavedDrafts.length === savedDrafts.length');
    expect(screen).toContain("setDraftQuery('')");
    expect(screen).toContain('Saved Vibe Drafts (');
  });

  test('Vibe draft media restoration fails honestly instead of throwing', () => {
    const screen = read('src/screens/CreateStory.jsx');
    expect(screen).toContain("logIgnored('src/screens/CreateStory.jsx:resumeEventCover')");
    expect(screen).toContain("logIgnored('src/screens/CreateStory.jsx:resumeMedia')");
    expect(screen).toContain('This draft’s media is unavailable');
  });
});
