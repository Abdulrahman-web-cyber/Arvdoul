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
  test('defines elevated midnight glass and well tokens with dark color-scheme selects', () => {
    const constantsSrc = read('src/screens/CreatePost/createPostConstants.js');
    expect(constantsSrc).toContain('export const SURFACE_WELL_CLASS');
    expect(constantsSrc).toContain('dark:bg-[#0A1332]/84');
    expect(constantsSrc).toContain('dark:bg-[#0E193F]/88');
    expect(constantsSrc).toContain('dark:[color-scheme:dark]');

    const editorConstSrc = read('src/screens/CreatePost/editorConstants.js');
    expect(editorConstSrc).toContain('brandRgba(0.25)');
    expect(editorConstSrc).not.toContain('rgba(147, 51, 234');
    expect(editorConstSrc).not.toContain('rgba(147,51,234');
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
