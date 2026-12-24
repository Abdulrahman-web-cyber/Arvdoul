/**
 * Shared dialog/sheet accessibility contract.
 *
 * The app has a design-system Dialog plus several hand-rolled sheets. They all
 * need the same behavior: one Escape close, a focus trap, scroll lock, focus
 * restoration and topmost-only handling for nested sheets.
 */

import { useState } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import { useDialogA11y } from '../hooks/useDialogA11y.js';

const root = path.resolve(process.cwd());

function TestDialog({ open, onClose, label = 'Test dialog' }) {
  const { dialogRef, handleKeyDown } = useDialogA11y({ open, onClose });
  if (!open) return null;
  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-label={label}
      aria-modal="true"
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      <button type="button">First</button>
      <button type="button">Second</button>
    </div>
  );
}

function NestedDialogHarness() {
  const [outerOpen, setOuterOpen] = useState(true);
  const [innerOpen, setInnerOpen] = useState(true);
  return (
    <>
      <TestDialog open={outerOpen} onClose={() => setOuterOpen(false)} label="Outer" />
      <TestDialog open={innerOpen} onClose={() => setInnerOpen(false)} label="Inner" />
    </>
  );
}

describe('useDialogA11y', () => {
  afterEach(() => {
    document.body.style.overflow = '';
  });

  test('calls onClose once when Escape bubbles from inside the dialog', () => {
    const onClose = jest.fn();
    render(<TestDialog open onClose={onClose} />);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('moves initial focus into the dialog', async () => {
    render(<TestDialog open onClose={() => {}} />);
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'First' }));
    });
  });

  test('traps Tab and Shift+Tab within the dialog', () => {
    render(<TestDialog open onClose={() => {}} />);
    const dialog = screen.getByRole('dialog');
    const [first, second] = screen.getAllByRole('button');

    first.focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(second);

    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(second);
  });

  test('locks body scroll while open and restores the previous value on close', async () => {
    document.body.style.overflow = 'scroll';
    const { rerender } = render(<TestDialog open onClose={() => {}} />);
    expect(document.body.style.overflow).toBe('hidden');
    rerender(<TestDialog open={false} onClose={() => {}} />);
    await waitFor(() => expect(document.body.style.overflow).toBe('scroll'));
  });

  test('restores focus to the trigger on close', async () => {
    const trigger = document.createElement('button');
    trigger.textContent = 'Open';
    document.body.appendChild(trigger);
    trigger.focus();

    const { rerender } = render(<TestDialog open onClose={() => {}} />);
    rerender(<TestDialog open={false} onClose={() => {}} />);
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    trigger.remove();
  });

  test('only the topmost nested dialog handles Escape', () => {
    render(<NestedDialogHarness />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Inner' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Outer' })).toBeInTheDocument();
  });
});

describe('modal wiring guard', () => {
  const migrated = [
    'src/components/UI/Dialog.jsx',
    'src/components/search/SearchFilters.jsx',
    'src/components/vibes/studio/VibeAudienceModal.jsx',
    'src/components/vibes/VibeArchiveModal.jsx',
    'src/components/profile/ProfileOptionsMenu.jsx',
    'src/components/profile/ProfileTipModal.jsx',
    'src/components/profile/ProfileVerificationModal.jsx',
    'src/components/profile/AvatarUploadModal.jsx',
    'src/components/profile/ProfileLocationModal.jsx',
    'src/components/profile/ProfileQRCodeModal.jsx',
    'src/components/profile/ProfileQRScannerModal.jsx',
    'src/components/profile/ProfilePerspectiveModal.jsx',
    'src/components/profile/ProfileSystemRoadmapModal.jsx',
    'src/components/vibes/studio/VibePreviewAndPublishModals.jsx',
    'src/components/live/LiveStudioControlsModal.jsx',
    'src/components/Consent/ConsentBanner.jsx',
    'src/components/messaging/MessageBubble.jsx',
    'src/components/messaging/EmojiDrawer.jsx',
    'src/screens/Achievements/AchievementsScreen.jsx',
    'src/screens/AudioEditor/AudioEditorScreen.jsx',
    'src/screens/ChatScreen.jsx',
    'src/screens/Citizenship/PassportScreen.jsx',
    'src/screens/CoinsScreen.jsx',
    'src/screens/CollectionsScreen.jsx',
    'src/screens/CreatePost/ComposerPanels.jsx',
    'src/screens/CreatePost/CreateImage.jsx',
    'src/screens/CreateStory.jsx',
    'src/screens/LiveScreen.jsx',
    'src/screens/MessagingScreen.jsx',
    'src/screens/PostOptionsDrawer.jsx',
    'src/screens/Profile/HighlightsScreen.jsx',
    'src/screens/Profile/ProfileMyScreen.jsx',
    'src/screens/Spaces/SpacesScreen.jsx',
    'src/screens/StoriesScreen.jsx',
    'src/screens/ThumbnailDesigner/ThumbnailDesignerScreen.jsx',
    'src/screens/Titles/TitlesScreen.jsx',
    'src/screens/VideoEditor/components/ExportModal.jsx',
    'src/screens/VideoEditor/components/MediaDrawer.jsx',
    'src/screens/VideoEditor/components/RecordVoiceModal.jsx',
  ];

  test.each(migrated)('%s composes the semantic overlay surfaces from tokens', (file) => {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    expect(source).toMatch(/arv-(?:glass-[a-f]|media-overlay|surface-(?:card|overlay|inset))|var\(--arv-/);
  });

  test('Dialog scrim and panel resolve their colour and shadow from tokens', () => {
    const dialog = fs.readFileSync(path.join(root, 'src/components/UI/Dialog.jsx'), 'utf8');
    expect(dialog).toContain('arv-media-overlay');
    expect(dialog).toContain('arv-glass-f');
    expect(dialog).toContain('shadow-dialog');
    const tailwind = fs.readFileSync(path.join(root, 'tailwind.config.js'), 'utf8');
    expect(tailwind).toMatch(/dialog:\s*shadow\.dialog/);
  });

  // These screens keep a global keydown listener for shortcuts (j/k, arrows,
  // camera keys), so only the pure surfaces can be asserted to have no
  // listener at all. The shortcut screens are covered by the hook assertion
  // above and by their behaviour tests.
  const pureDialogs = migrated.filter((file) => ![
    'src/screens/AudioEditor/AudioEditorScreen.jsx',
    'src/screens/ChatScreen.jsx',
    'src/screens/CreatePost/CreateImage.jsx',
    'src/screens/CreateStory.jsx',
    'src/screens/MessagingScreen.jsx',
    'src/components/messaging/MessageBubble.jsx',
    'src/screens/StoriesScreen.jsx',
    'src/screens/ThumbnailDesigner/ThumbnailDesignerScreen.jsx',
  ].includes(file));

  // Manual equivalents that already implement the same contract:
  // ImageEditor nests focus-trap-react dialogs inside a full-screen editor,
  // ImageCard owns an inert-background trap, IntroScreen hosts an onboarding
  // sheet with its own selected-tab focus and trigger fallback.
  const manualEquivalents = {
    'src/screens/CreatePost/ImageEditor.jsx': /FocusTrap/,
    'src/screens/PostCard/ImageCard.jsx': /inertBackground/,
    'src/screens/IntroScreen.jsx': /role="tab"\]\[aria-selected/,
  };

  test.each(migrated)('%s uses the shared dialog a11y hook', (file) => {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    expect(source).toContain('useDialogA11y');
    expect(source).toMatch(/role="dialog"/);
    expect(source).toMatch(/onKeyDown=\{[^}]*handleKeyDown/);
  });

  test.each(pureDialogs)('%s does not keep its own scroll lock or Escape listener', (file) => {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    expect(source).not.toMatch(/document\.body\.style\.overflow\s*=\s*['"]hidden['"]/);
    expect(source).not.toMatch(/addEventListener\(\s*['"]keydown['"]/);
  });

  test('PostCard sheets keep their local dialog contract', () => {
    const source = fs.readFileSync(path.join(root, 'src/screens/PostCard.jsx'), 'utf8');
    expect(source).toContain('function useDialogA11y');
    expect(source).toContain('addEventListener(\'keydown\', onKey, true)');
    expect(source).toMatch(/tabIndex=\{-1\} role="dialog" aria-modal="true"/);
  });

  test('every aria-modal surface uses the shared hook or a documented equivalent', () => {
    const files = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== '__tests__') walk(full);
        } else if (entry.name.endsWith('.jsx')) {
          files.push(path.relative(root, full));
        }
      }
    };
    walk(path.join(root, 'src'));

    const offenders = files.filter((file) => {
      const source = fs.readFileSync(path.join(root, file), 'utf8');
      if (!/aria-modal(=|=\{)/.test(source)) return false;
      if (source.includes('useDialogA11y')) return false;
      const equivalent = manualEquivalents[file];
      return !(equivalent && equivalent.test(source));
    });

    expect(offenders).toEqual([]);
  });
});
