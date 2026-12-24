// src/__tests__/createPostDarkThemePolish.test.js
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const listCreatePostModules = () => {
  const dir = path.join(root, 'src/screens/CreatePost');
  const sectionsDir = path.join(dir, 'sections');
  return [
    ...fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.js') || f.endsWith('.jsx'))
      .map((f) => path.join(dir, f)),
    ...fs
      .readdirSync(sectionsDir)
      .filter((f) => f.endsWith('.js') || f.endsWith('.jsx'))
      .map((f) => path.join(sectionsDir, f)),
  ];
};

describe('CreatePost dark-theme surface & contrast refinement', () => {
  test('defines elevated solid midnight-navy surface and well tokens without dark glass blur', () => {
    const constantsSrc = read('src/screens/CreatePost/createPostConstants.js');
    expect(constantsSrc).toContain('export const SURFACE_WELL_CLASS');
    expect(constantsSrc).toContain('dark:bg-arv-surface-inset');
    expect(constantsSrc).toContain('dark:bg-arv-surface-raised');
    expect(constantsSrc).not.toContain('backdrop-blur');
    expect(constantsSrc).not.toMatch(/dark:bg-\[var\(--arv-surface-inset\)\]\//);
    expect(constantsSrc).toContain('dark:[color-scheme:dark]');

    const createPostSrc = read('src/screens/CreatePost.jsx');
    expect(createPostSrc).not.toContain('backdrop-blur');
    expect(createPostSrc).not.toMatch(/dark:bg-\[#[^\]]+\]\//);

    const editorConstSrc = read('src/screens/CreatePost/editorConstants.js');
    expect(editorConstSrc).toContain('brandRgba(0.25)');
    expect(editorConstSrc).toContain("glass: 'var(--arv-surface-inset)'");
    expect(editorConstSrc).not.toContain('rgba(147, 51, 234');
    expect(editorConstSrc).not.toContain('rgba(147,51,234');

    const topBarSrc = read('src/components/Shared/TopAppBar.jsx');
    expect(topBarSrc).toContain('const isSolidDarkComposer = currentMode === "composer" && isDark;');
    expect(topBarSrc).toContain('solid={isDark}');

    const imageEditorSrc = read('src/screens/CreatePost/ImageEditor.jsx');
    expect(imageEditorSrc).toContain("'--field-bg': 'var(--arv-surface-raised)'");
    expect(imageEditorSrc).toContain("'--pop-bg': 'var(--arv-surface-inset)'");
    expect(imageEditorSrc).toContain('.ie-root[data-theme="dark"] .ie-top{-webkit-backdrop-filter:none;backdrop-filter:none}');
    expect(imageEditorSrc).toContain("'--text': 'var(--arv-text-primary)'");
    expect(imageEditorSrc).not.toContain("'--text': 'var(--arv-surface-raised)'");
    expect(imageEditorSrc.match(/'--text': 'var\(--arv-text-primary\)'/g)).toHaveLength(2);
  });

  test('styles dark-theme native select options, TipTap placeholders, and React DatePicker', () => {
    const css = read('src/styles/tailwind.css');
    expect(css).toContain('.dark select option');
    expect(css).toContain('.ProseMirror p.is-editor-empty:first-child::before');
    expect(css).toContain('.dark .react-datepicker');
    expect(css).toContain('.dark .react-datepicker__day--selected');
  });

  test('sub-editors, panels, and Step 3 sections avoid harsh pure-navy recessed wells', () => {
    const modules = listCreatePostModules();
    const offenders = [];

    for (const filePath of modules) {
      const content = fs.readFileSync(filePath, 'utf8');
      if (/bg-\[#03071B\]|dark:bg-\[#03071B\]/.test(content)) {
        offenders.push(path.relative(root, filePath));
      }
    }

    expect(offenders).toEqual([]);
  });

  test('CreateImage preserves ImageIcon alias for browser Image() compatibility', () => {
    const src = read('src/screens/CreatePost/CreateImage.jsx');
    expect(src).toContain('Image as ImageIcon');
    expect(src).toContain('SURFACE_WELL_CLASS');
  });
});
