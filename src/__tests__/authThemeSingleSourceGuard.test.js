import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const AUTH_SCREENS = [
  'src/screens/LoginScreen.jsx',
  'src/screens/SignupStep1Personal.jsx',
  'src/screens/SignupStep2VerifyContact.jsx',
  'src/screens/VerifyEmailScreen.jsx',
  'src/screens/OtpVerification.jsx',
  'src/screens/SetupProfile.jsx',
];

describe('auth/onboarding use one shared theme', () => {
  test('the six auth screens do not re-declare THEMES or the gradient', () => {
    for (const file of AUTH_SCREENS) {
      const src = read(file);
      expect(src).toContain('from "./authTheme.js"');
      expect(src).not.toContain('const THEMES = {');
      expect(src).not.toContain('const GRADIENT = `linear-gradient');
      expect(src).not.toContain('var(--text-1)');
    }
  });

  test('authTheme owns the policy gradient and the union of scoped keys', () => {
    const src = read('src/screens/authTheme.js');
    expect(src).toContain('linear-gradient(125deg');
    expect(src).toContain('52%');
    expect(src).toContain('export const AUTH_THEMES');
    for (const key of ['--sel-bg', '--gender-male', '--gender-female', '--warn', '--success-ring']) {
      expect(src).toContain(`"${key}"`);
    }
  });
});
